"""Trace declared field constraints to their sources without executing project code."""
import ast
from collections import defaultdict
import hashlib
import json
import math
from pathlib import PurePosixPath
import re
import sys

from expectations import _sources, _TEST
from fixture_plan import _safe
from rule_php import php_rules


def _name(expr):
    if isinstance(expr, ast.Name):
        return expr.id
    if isinstance(expr, ast.Attribute):
        return _name(expr.value) + "." + expr.attr
    return ""


def _leaf(expr):
    return _name(expr).split(".")[-1]


def _is_field(call):
    return _leaf(call.func).endswith(("Field", "ForeignKey", "OneToOneField"))


def _assignments(node):
    for item in node.body:
        if isinstance(item, ast.Assign) and len(item.targets) == 1 and isinstance(item.targets[0], ast.Name):
            yield item.targets[0].id, item.value
        if (isinstance(item, ast.Assign) and len(item.targets) == 1 and
                isinstance(item.targets[0], (ast.List, ast.Tuple)) and
                isinstance(item.value, (ast.List, ast.Tuple)) and
                len(item.value.elts) == len(item.targets[0].elts)):
            for target, value in zip(item.targets[0].elts, item.value.elts):
                if isinstance(target, ast.Name):
                    yield target.id, value
        if isinstance(item, ast.AnnAssign) and isinstance(item.target, ast.Name) and item.value:
            yield item.target.id, item.value


def _module(file):
    p = PurePosixPath(file).with_suffix("")
    return ".".join(p.parts[:-1] if p.name == "__init__" else p.parts)


def _parse_python(file, source):
    tree = ast.parse(source)
    info = {"constants": dict(_assignments(tree)), "imports": {}, "owners": [], "classes": {}}
    for item in tree.body:
        if isinstance(item, ast.ImportFrom):
            prefix = _module(file).split(".")
            if file.endswith("/__init__.py"):
                prefix.append("__init__")
            base = prefix[:-item.level] if item.level else []
            module = ".".join(base + ([item.module] if item.module else []))
            for name in item.names:
                info["imports"][name.asname or name.name] = (module, name.name)
        if isinstance(item, ast.Import):
            for name in item.names:
                info["imports"][name.asname or name.name.split(".")[0]] = (name.name, "")
        if isinstance(item, ast.ClassDef):
            info["classes"][item.name] = item
            if any(isinstance(value, ast.Call) and _is_field(value)
                   for _, value in _assignments(item)):
                info["owners"].append(item)
    return info


def _import_target(index, file, symbol):
    parts = symbol.split(".")
    if parts[0] not in index[file]["imports"]:
        return file, symbol
    module, original = index[file]["imports"][parts[0]]
    if original:
        parts[0] = original
    else:
        parts = parts[1:]
    matches = [k for k in index if _module(k) == module or _module(k).endswith("." + module)]
    if len(matches) > 1:
        matches = [k for k in matches if _module(k).split(".")[0] == _module(file).split(".")[0]]
    if len(matches) != 1:
        return None, ""
    return matches[0], ".".join(parts)


def _value(index, file, expr, proof, depth=0, budget=None):
    if budget is None:
        budget = [512]
    budget[0] -= 1
    if depth > 7 or budget[0] < 0:
        return None
    if isinstance(expr, ast.Constant) and type(expr.value) in (int, str, bool, float):
        if type(expr.value) is float and not math.isfinite(expr.value):
            return None
        return expr.value
    if isinstance(expr, ast.UnaryOp) and isinstance(expr.op, ast.USub):
        v = _value(index, file, expr.operand, proof, depth+1, budget)
        return -v if type(v) in (int, float) else None
    if isinstance(expr, (ast.List, ast.Tuple)) and len(expr.elts) <= 128:
        return [_value(index, file, x, proof, depth+1, budget) for x in expr.elts]
    if isinstance(expr, ast.Dict) and len(expr.keys) <= 128:
        return [_value(index, file, x, proof, depth+1, budget) for x in expr.keys]
    name = _name(expr)
    if not name:
        return None
    origin, key = _import_target(index, file, name)
    if not origin:
        return None
    item = index[origin]
    if key in item["constants"]:
        target = item["constants"][key]
        proof.add((origin, target.lineno))
        return _value(index, origin, target, proof, depth+1, budget)
    owner = item["classes"].get(key.split(".")[0])
    if owner and key.endswith(".choices") and any(_leaf(x) in ("TextChoices", "IntegerChoices") for x in owner.bases):
        proof.add((origin, owner.lineno))
        return [_value(index, origin, x, proof, depth+1, budget)
                for field, x in _assignments(owner) if not field.startswith("_")]
    return None


def _choices(values):
    if type(values) is not list or not values or len(values) > 128:
        return None
    result = []
    for entry in values:
        v = entry[0] if type(entry) is list and entry else entry
        if type(v) not in (int, str) or not str(v) or len(str(v)) > 96:
            return None
        result.append(str(v))
    return result


def _action(name):
    if re.search(r"(?:Create|Store|Add)(?=[A-Z_]|$)", name):
        return "create"
    if re.search(r"(?:Update|Edit|Patch)(?=[A-Z_]|$)", name):
        return "update"
    return "both"


def _choice_refs(index, file, expr, proof, owner):
    name = _name(expr)
    local = dict(_assignments(owner))
    if name in local and isinstance(local[name], (ast.List, ast.Tuple)):
        choices = local[name]
        proof.add((file, choices.lineno))
        result = []
        for row in choices.elts:
            if not isinstance(row, (ast.List, ast.Tuple)) or not row.elts or len(result) >= 128:
                return None
            key = row.elts[0]
            if _name(key) in local:
                key = local[_name(key)]
                proof.add((file, key.lineno))
            result.append(_value(index, file, key, proof))
        return result
    if name.endswith(".CHOICES"):
        src, key = _import_target(index, file, name.split(".")[0])
        cls = index[src]["classes"].get(key) if src else None
        if cls and "CHOICES" in dict(_assignments(cls)):
            return _choice_refs(index, src, ast.Name(id="CHOICES"), proof, cls)
    if name.endswith(".choices"):
        nested = next((n for n in owner.body if isinstance(n, ast.ClassDef) and
                       n.name == name.split(".")[0]), None)
        if nested and any(_leaf(x) in ("TextChoices", "IntegerChoices") for x in nested.bases):
            values = [v for k, v in _assignments(nested) if not k.startswith("_")]
            if not values or len(values) > 128:
                return None
            proof.add((file, values[0].lineno))
            return [_value(index, file, v, proof) for v in values]
    if not name:
        return _value(index, file, expr, proof)
    src, key = _import_target(index, file, name)
    if not src:
        return None
    if key not in index[src]["classes"] and "*" in index[file]["imports"]:
        module = index[file]["imports"]["*"][0]
        potential = [k for k, data in index.items() if key in data["classes"]
                     and (_module(k) == module or _module(k).endswith("." + module))]
        if len(potential) == 1:
            src = potential[0]
    cls = index[src]["classes"].get(key)
    if cls and any(_leaf(x) == "ChoiceSet" for x in cls.bases):
        attrs = dict(_assignments(cls))
        choices = attrs.get("CHOICES")
        if isinstance(choices, (ast.List, ast.Tuple)):
            proof.add((src, choices.lineno))
            values = []
            for row in choices.elts:
                if not isinstance(row, (ast.Tuple, ast.List)) or not row.elts:
                    return None
                item = row.elts[0]
                values.append(_value(index, src, attrs.get(_name(item), item), proof))
                if len(values) > 128:
                    return None
            return values
    return _value(index, file, expr, proof)


def _python(index, file, gap):
    info = index[file]
    for owner in info["owners"]:
        bases = [_name(b) for b in owner.bases]
        form = any(x.endswith(("Form", "FormMixin")) for x in bases)
        model = any(x.endswith("Model") for x in bases)
        for field, call in _assignments(owner):
            if not (isinstance(call, ast.Call) and _is_field(call)):
                continue
            # Ordinary contact field declarations can expose bounds and flags only.
            # Do not enable new database reads, example values or option lists.
            contact = field in ("email", "phone", "mobile")
            if not (_safe(field) or contact):
                continue
            target = _name(call.func)
            origin = info["imports"].get(target.split(".")[0], ("", ""))[0]
            is_form = form or target.startswith("forms.") or origin.startswith("django.forms")
            custom = set()
            src, symbol = _import_target(index, file, target)
            if src and src != file and symbol in index[src]["classes"]:
                remote = index[src]["classes"][symbol]
                if any(_leaf(base).endswith("Field") for base in remote.bases):
                    custom.add((src, remote.lineno))
            if not (model or is_form or target.startswith("models.") or origin.startswith("django.db.models")
                    or custom and any(m.startswith("django.db") for m, _ in info["imports"].values())):
                continue
            if _leaf(call.func) in ("AutoField", "BigAutoField", "SmallAutoField", "GeneratedField"):
                continue
            kwargs = {k.arg: k.value for k in call.keywords}
            action = _action(owner.name) if is_form else "both"

            def row(rule, value, proof):
                return dict(line=call.lineno, owner=owner.name, field=field, action=action, rule=rule,
                            value=value, references=sorted(proof | custom), layer="form" if is_form else "model")

            def lookup(key, default, evidence):
                return _value(index, file, kwargs[key], evidence) if key in kwargs else default

            if custom:
                gap(file, call.lineno, "custom-field")
            if "populate_from" in kwargs and not contact:
                proof = set()
                source = lookup("populate_from", None, proof)
                if _safe(source):
                    yield row("populate_from", source, proof)
                else:
                    gap(file, call.lineno, "dynamic-source")
            for kw, rule in (("max_length", "max_length"), ("min_length", "min_length"),
                             ("max_value", "max"), ("min_value", "min"),
                             ("unique", "unique"), ("null", "nullable"), ("choices", "choices")):
                if kw not in kwargs or contact and kw == "choices":
                    continue
                proof = set()
                if rule == "choices":
                    v = _choices(_choice_refs(index, file, kwargs[kw], proof, owner))
                else:
                    v = lookup(kw, None, proof)
                if v is None:
                    gap(file, call.lineno, "dynamic-option")
                elif rule in ("unique", "nullable"):
                    if v is True:
                        yield row(rule, True, proof)
                elif rule == "choices" or type(v) in (int, float):
                    yield row(rule, v, proof)
            evidence = set()
            flag = lookup("required" if is_form else "blank", is_form, evidence)
            if None in kwargs or flag is None:
                gap(file, call.lineno, "dynamic-presence")
            if (None not in kwargs and flag is is_form and lookup("editable", True, evidence) is True and
                    all(lookup(k, False, evidence) is False for k in ("primary_key", "auto_now", "auto_now_add"))):
                yield row("required", True, evidence)
            validators = kwargs.get("validators")
            if validators is None:
                continue
            definitions = set()
            src = file
            if _name(validators):
                src, key = _import_target(index, file, _name(validators))
                validators = index[src]["constants"].get(key) if src else None
                if validators:
                    definitions.add((src, validators.lineno))
            if not isinstance(validators, (ast.Tuple, ast.List)):
                gap(file, call.lineno, "dynamic-validators")
                continue
            for check in validators.elts:
                if not isinstance(check, ast.Call):
                    gap(file, call.lineno, "custom-validator")
                    continue
                rule = {"MinValueValidator": "min", "MaxValueValidator": "max",
                        "MinLengthValidator": "min_length", "MaxLengthValidator": "max_length"}.get(_leaf(check.func))
                if not rule:
                    gap(file, call.lineno, "custom-validator")
                    continue
                proof = definitions.copy()
                arg = check.args[0] if check.args else next((k.value for k in check.keywords if k.arg == "limit_value"), None)
                value = _value(index, src, arg, proof)
                if type(value) in (int, float):
                    yield row(rule, value, proof)
                else:
                    gap(file, call.lineno, "dynamic-limit")



def _signals(source):
    lines = source.splitlines()
    test = ""
    for i, line in enumerate(lines):
        if re.search(r"\b(?:function|def)\s+test", line):
            test = line[:240].lower()
        if "assertJsonValidationErrorFor" in line and not line.lstrip().startswith(("//", "*")):
            hit = re.search(r"assertJsonValidationErrorFor\(['\"](\w+)['\"]\)", line)
            context = "\n".join(lines[max(0, i-12):i]).split(";")[-1]
            if hit and _safe(hit[1]) and "assertUnprocessable" in context:
                method = re.search(r"\b(post|put|patch)Json\(", context)
                if method:
                    action = "store" if method[1] == "post" else "update"
                    yield hit[1], i+1, "required", True, action
            continue
        if not re.search(r"assert(?:Raises|FormError|Invalid|SessionHasErrors|JsonValidationErrors|DatabaseHas|Contains|Equal|In)|pytest\.raises\(", line):
            continue
        if line.lstrip().startswith(("#", "//", "*")):
            continue
        for offset, near in enumerate(lines[i:i+13]):
            if offset and ("function test" in near or "def test" in near or "]);" in near):
                break
            if near.lstrip().startswith(("#", "//", "*")):
                continue
            for field in re.findall(r"['\"]([a-zA-Z_]\w{0,63})['\"]", near):
                if not _safe(field):
                    continue
                if "assertDatabaseHas" in line:
                    if "=> null" in near:
                        yield field, i+offset+1, "nullable", True, test
                elif "ValidationErrors" in line or "assertSessionHasErrors" in line:
                    marker = near.lower()
                    if near == line and "ValidationErrors" in line:
                        context = "\n".join(lines[max(0, i-6):i] + [line.split("assert")[0]])
                        escaped = re.escape(field)
                        if re.search(r"unset\s*\(\s*\$\w+\[['\"]" + escaped + r"['\"]\]\)", context):
                            yield field, i+1, "required", True, test
                        elif re.search(r"['\"]" + escaped + r"['\"]\s*=>\s*['\"][^'\"]+['\"]", context):
                            yield field, i+1, "choices", None, test
                    for name, signal in (("max", "greater than"), ("min", "less than"),
                                         ("max_length", "longer than"), ("min_length", "at least")):
                        hit = re.search(signal + r" (\d{1,20})", marker)
                        if hit:
                            yield field, i+offset+1, name, int(hit[1]), test
                    if "required" in marker:
                        yield field, i+offset+1, "required", True, test
                    if "already been taken" in marker:
                        yield field, i+offset+1, "unique", True, test


def _proof(files, file, line):
    return {"file": file, "line": line, "sha256": files[file]}


def _matches(row, signal):
    file, _, title = signal
    token = re.sub(r"Create|Store|Edit|Update|Patch|Request|Model|Form", "", row["owner"]).lower()
    if not token or token not in PurePosixPath(file).stem.lower():
        return False
    if row["file"].split("/")[0] != file.split("/")[0] and "/" in row["file"] and "/" in file:
        if row["file"].split("/")[0] not in ("app", "src"):
            return False
    if row["action"] == "both":
        return True
    verbs = ("store", "create", "add") if row["action"] == "create" else ("update", "edit", "patch")
    return any(re.search(r"\b" + v + r"\b", title.replace("_", " ")) for v in verbs)


class RuleIndex:
    """Recheck every source digest. Relink on any change, including deletions."""
    def __init__(self):
        self._cache = {}
        self._last = None

    def scan(self, root):
        from rule_php import parse
        python, php, signals, files, cache = {}, {}, defaultdict(list), {}, {}
        scanned = {"files": 0, "entries": 0, "bytes": 0, "links": 0}
        gaps, notes, rules = set(), [], []
        reused = size = 0

        def gap(file, line, reason):
            if len(notes) < 128:
                notes.append({"file": file, "line": line, "reason": reason})
            else:
                gaps.add("gap-limit")

        for file, digest, source, ext in _sources(root, scanned, gaps, rules=True):
            files[file] = digest
            test = bool(_TEST.search(file))
            if ext == ".php" and not test and "enum " not in source and "const " not in source and (
                    "function" not in source or ("class" not in source and "trait" not in source)
                    or "[" not in source and "rules" not in source and "Request" not in source):
                continue
            key = (file, digest)
            try:
                if key in self._cache:
                    obj = self._cache[key]
                    reused += 1
                elif test:
                    obj = list(_signals(source))
                else:
                    obj = _parse_python(file, source) if ext == ".py" else parse(source)
                if len(cache) < 512 and size + len(source) <= 4 * 1024 * 1024:
                    cache[key] = obj
                    size += len(source)
                if test:
                    for field, line, kind, value, title in obj:
                        signals[(field, kind, value)].append((file, line, title))
                else:
                    (python if ext == ".py" else php)[file] = obj
            except (RecursionError, SyntaxError, ValueError, IndexError, OverflowError):
                gap(file, 1, "parse")
        self._cache = cache
        stamp = (files, scanned, notes.copy(), sorted(gaps))
        if self._last and self._last[0] == stamp:
            return dict(json.loads(self._last[1]), reused=reused)
        for file in sorted(list(python) + list(php)):
            rows = _python(python, file, gap) if file in python else php_rules(php, file, _action, gap)
            for row in rows:
                if len(rules) >= 8000:
                    gaps.add("rule-limit")
                    break
                row.update(_proof(files, file, row["line"]))
                row["evidence"] = [_proof(files, ref, line) for ref, line in row.pop("references")]
                if "consumers" in row:
                    row["consumers"] = [_proof(files, f, n) for f, n in row["consumers"]]
                key = (row["field"], row["rule"], row["value"])
                refs = signals.get(key[:2] + (None,), []) if type(row["value"]) is list else signals.get(key, [])
                row["test_candidates"] = [_proof(files, f, n) for f, n, t in refs[:128]
                                          if _matches(row, (f, n, t))][:6]
                rules.append(row)
        owners = defaultdict(list)
        for i, row in enumerate(rules):
            owners[(row["file"], row["owner"], row["action"], row["field"], row["rule"])].append(i)
        conflicts = [ids for ids in owners.values() if len({str(rules[i]["value"]) for i in ids}) > 1]
        result = {"revision": hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest(),
                  "rules": rules, "conflicts": conflicts, "scanned": scanned, "reused": reused,
                  "gaps": notes, "reached": sorted(gaps), "decision": "review",
                  "scope": "Declared validation only. Review conditions and test candidates separately."}
        self._last = None
        if len(rules) <= 4000:
            encoded = json.dumps(result, allow_nan=False)
            if len(encoded) <= 4 * 1024 * 1024:
                self._last = (tuple(json.loads(json.dumps(stamp))), encoded)
        return result


def extract(root):
    return RuleIndex().scan(root)


def challenges(report):
    """Generate review-only cases, never submit or infer acceptance of the whole form."""
    blocked = {i for group in report["conflicts"] for i in group}
    for i, item in enumerate(report["rules"]):
        if i in blocked:
            continue
        rule, limit = item["rule"], item["value"]
        if rule in ("max", "min", "max_length", "min_length") and type(limit) is int:
            step = -1 if rule.startswith("min") else 1
            unit = "length" if rule.endswith("_length") else "number"
            for n in (limit, limit + step):
                if unit == "number" or n >= 0:
                    yield dict(source=i, probe=unit, value=n, violates=n != limit)
        elif rule in ("unique", "nullable", "required", "choices"):
            probe = {"unique": "duplicate", "nullable": "null", "required": "empty",
                     "choices": "outside-set"}[rule]
            yield dict(source=i, probe=probe, violates=rule != "nullable")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("Usage: python -B business_rules.py ROOT")
    report = extract(sys.argv[1])
    report["challenges"] = list(challenges(report))
    print(json.dumps(report, allow_nan=False))
