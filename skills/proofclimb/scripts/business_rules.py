"""Trace declared field constraints to their sources without executing project code."""
import ast
from collections import defaultdict
from decimal import Decimal
import hashlib
import json
import math
from pathlib import PurePosixPath
import re
import sys

from expectations import _sources, _TEST
from fixture_plan import _safe
from rule_php import PHPIndex, php_rules
from rule_witness import php_signals, python_signals, same_subject


def _name(expr):
    parts = []
    while isinstance(expr, ast.Attribute):
        if len(parts) >= 64:
            return ""
        parts.append(expr.attr)
        expr = expr.value
    return ".".join([expr.id, *reversed(parts)]) if isinstance(expr, ast.Name) else ""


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
    return file.rsplit(".", 1)[0].removesuffix("/__init__").replace("/", ".")


class _Modules(dict):
    """Build suffix matches once per snapshot, retaining ambiguous modules."""
    def __init__(self):
        super().__init__()
        self.paths = defaultdict(list)

    def __setitem__(self, path, obj):
        super().__setitem__(path, obj)
        parts = _module(path).split(".")
        for i in range(len(parts)):
            self.paths[".".join(parts[i:])].append(path)


def _writes(body):
    """Track local writes including conditional assignments, excluding inner scopes."""
    stack = list(body)
    while stack:
        item = stack.pop()
        if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            yield item.name, False
        elif isinstance(item, (ast.Assign, ast.AnnAssign, ast.AugAssign, ast.Delete)):
            targets = item.targets if isinstance(item, (ast.Assign, ast.Delete)) else [item.target]
            for target in targets:
                if isinstance(target, (ast.Attribute, ast.Subscript)):
                    yield _name(target.value).split(".")[0], True
                else:
                    for part in ast.walk(target):
                        if isinstance(part, ast.Name):
                            yield part.id, isinstance(item, (ast.Delete, ast.AugAssign))
        elif isinstance(item, ast.Expr):
            if isinstance(item.value, ast.Call) and isinstance(item.value.func, ast.Attribute):
                yield _name(item.value.func.value).split(".")[0], True
        else:
            stack.extend(n for n in ast.iter_child_nodes(item) if isinstance(n, (ast.stmt, ast.ExceptHandler)))


def _parse_python(file, source):
    tree = ast.parse(source)
    info = {"constants": dict(_assignments(tree)), "imports": {}, "owners": [], "classes": {}}
    info["lines"] = {}
    info["stars"] = []
    info["rebound"] = set()
    seen = set()
    for name, changed in _writes(tree.body):
        if changed or name in seen:
            info["rebound"].add(name)
        seen.add(name)
    info["helpers"] = {n.name: n for n in tree.body if isinstance(n, ast.FunctionDef)}
    for item in tree.body:
        if isinstance(item, ast.ImportFrom):
            prefix = _module(file).split(".")
            if file.endswith("/__init__.py"):
                prefix.append("__init__")
            base = prefix[:-item.level] if item.level else []
            module = ".".join(base + ([item.module] if item.module else []))
            for name in item.names:
                if name.name == "*":
                    info["stars"].append((module, item.lineno))
                info["imports"][name.asname or name.name] = (module, name.name)
                info["lines"][name.asname or name.name] = item.lineno
        if isinstance(item, ast.Import):
            for name in item.names:
                info["imports"][name.asname or name.name.split(".")[0]] = (name.name, "")
                info["lines"][name.asname or name.name.split(".")[0]] = item.lineno
        if isinstance(item, ast.ClassDef):
            info["classes"][item.name] = item
            if item.bases or any(isinstance(value, ast.Call) and _is_field(value)
                                 for _, value in _assignments(item)):
                info["owners"].append(item)
    info["bindings"] = set().union(info["constants"], info["imports"], info["helpers"], info["classes"])
    return info


def _exported_class(index, package, symbol, proof):
    """Follow one explicit __all__ export only when every sibling is known."""
    exports = index[package]["stars"]
    if not exports or len(exports) > 24 or symbol in index[package]["bindings"]:
        return None
    matches = []
    for module, line in exports:
        paths = index.paths.get(module, ())
        if len(paths) != 1:
            return None
        src = paths[0]
        data = index[src]
        names = data["constants"].get("__all__")
        if ("__all__" in data["rebound"] or not isinstance(names, (ast.List, ast.Tuple))
                or len(names.elts) > 256 or not all(isinstance(n, ast.Constant)
                                                   and type(n.value) is str for n in names.elts)):
            return None
        if any(n.value == symbol for n in names.elts):
            if symbol not in data["classes"] or symbol in data["rebound"] or symbol in data["imports"]:
                return None
            matches.append((src, line, names.lineno))
    if len(matches) == 1:
        src, line, declared = matches[0]
        proof.update(((package, line), (src, declared)))
        return src
    return None


def _import_target(index, file, symbol, proof=None, depth=0):
    if depth >= 8:
        return None, ""
    parts = symbol.split(".")
    if parts[0] not in index[file]["imports"]:
        return file, symbol
    module, original = index[file]["imports"][parts[0]]
    if original:
        parts[0] = original
    else:
        parts = parts[1:]
    # "from . import options" can bind a sibling module. A package
    # attribute or a second possible module would make this ambiguous.
    if original and len(parts) > 1:
        siblings = index.paths.get(module + "." + original, ())
        if siblings:
            siblings = [k for k in siblings if _module(k).split(".")[0] == _module(file).split(".")[0]] or siblings
            packages = index.paths.get(module, ())
            if len(siblings) != 1 or any(original in index[k]["bindings"] or "*" in index[k]["imports"]
                                          for k in packages):
                return None, ""
            if proof is not None:
                proof.add((file, index[file]["lines"][symbol.split(".")[0]]))
            module, parts = _module(siblings[0]), parts[1:]
    matches = index.paths.get(module, ())
    if len(matches) > 1:
        matches = [k for k in matches if _module(k).split(".")[0] == _module(file).split(".")[0]]
    if len(matches) != 1:
        return None, ""
    target, name = matches[0], ".".join(parts)
    if proof is not None and parts and parts[0] in index[target]["imports"]:
        proof.add((target, index[target]["lines"][parts[0]]))
        return _import_target(index, target, name, proof, depth + 1)
    if proof is not None and len(parts) == 2 and parts[1].isupper() and target.endswith("/__init__.py"):
        target = _exported_class(index, target, parts[0], proof) or target
    return target, name


def _enum_values(index, file, owner, proof, depth, budget):
    """Django stores the value, not the translated label or an enum.nonmember."""
    if not any(_leaf(base) in ("TextChoices", "IntegerChoices") for base in owner.bases):
        return None
    proof.add((file, owner.lineno))
    result = []
    info = index[file]
    for field, item in _assignments(owner):
        if field.startswith("_"):
            continue
        if isinstance(item, ast.Call):
            func = _name(item.func).split(".")
            module, symbol = info["imports"].get(func[0], ("", ""))
            if module == "enum" and ([symbol] + func[1:] if symbol else func[1:]) == ["nonmember"]:
                continue
        if isinstance(item, ast.Tuple) and len(item.elts) == 2:
            item = item.elts[0]
        value = _value(index, file, item, proof, depth + 1, budget)
        if len(result) >= 128 or type(value) not in (str, int) or value in result:
            return None
        proof.add((file, item.lineno))
        result.append(value)
    return result or None


def _width(expr, receiver):
    """Recognize the exact expression max(len(v) for v in receiver.values)."""
    if not (isinstance(expr, ast.Call) and _name(expr.func) == "max" and
            len(expr.args) == 1 and not expr.keywords):
        return False
    gen = expr.args[0]
    if not isinstance(gen, (ast.GeneratorExp, ast.ListComp)) or len(gen.generators) != 1:
        return False
    loop = gen.generators[0]
    return (not loop.ifs and not loop.is_async and isinstance(loop.target, ast.Name)
            and loop.target.id != "len" and _name(loop.iter) == receiver + ".values"
            and isinstance(gen.elt, ast.Call) and _name(gen.elt.func) == "len"
            and len(gen.elt.args) == 1 and not gen.elt.keywords
            and _name(gen.elt.args[0]) == loop.target.id)


def _computed(index, file, expr, proof, depth, budget):
    # Resolve pure zero-argument calls only. No evaluation, imports or object creation.
    path = _name(expr.func).split(".")
    module, original = index[file]["imports"].get(path[0], ("", ""))
    if module == "decimal" and ([original] + path[1:] if original else path[1:]) == ["Decimal"]:
        if len(expr.args) != 1 or expr.keywords or not isinstance(expr.args[0], ast.Constant):
            return None
        value = expr.args[0].value
        if type(value) not in (str, int) or not re.fullmatch(r"[+-]?\d{1,20}(?:\.\d{1,20})?", str(value)):
            return None
        decimal = Decimal(value)
        proof.add((file, expr.lineno))
        if decimal == int(decimal):
            return int(decimal)
        return float(decimal) if Decimal(str(float(decimal))) == decimal else None
    if expr.args or expr.keywords:
        return None
    src, key = _import_target(index, file, _name(expr.func), proof)
    if not src or not key:
        return None
    info = index[src]
    parts = key.split(".")
    if len(parts) == 1:
        function = info["helpers"].get(key)
        if not function or function.decorator_list:
            return None
        cls = None
    elif len(parts) == 2:
        cls = info["classes"].get(parts[0])
        if not cls:
            return None
        candidates = [m for m in cls.body if isinstance(m, ast.FunctionDef) and m.name == parts[1]]
        if len(candidates) != 1 or [_name(d) for d in candidates[0].decorator_list] != ["classmethod"]:
            return None
        function = candidates[0]
    else:
        return None
    args = function.args
    if (args.vararg or args.kwarg or args.kwonlyargs or args.defaults or args.posonlyargs
            or len(args.args) != int(cls is not None)):
        return None
    body = function.body[1:] if ast.get_docstring(function, clean=False) is not None else function.body
    if len(body) != 1 or not isinstance(body[0], ast.Return):
        return None
    result = body[0].value
    proof.update(((file, expr.lineno), (src, function.lineno), (src, body[0].lineno)))
    if not cls:
        return _value(index, src, result, proof, depth + 1, budget)
    param = args.args[0].arg
    if (param in ("max", "len") or not _width(result, param)
            or {"max", "len"}.intersection(info["bindings"])):
        return None
    values = _enum_values(index, src, cls, proof, depth, budget)
    if values and all(type(x) is str for x in values):
        return max(map(len, values))
    return None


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
    if isinstance(expr, ast.BinOp) and isinstance(expr.op, (ast.Add, ast.Sub, ast.Mult, ast.FloorDiv)):
        a, b = (_value(index, file, side, proof, depth+1, budget) for side in (expr.left, expr.right))
        if isinstance(expr.op, ast.Add) and type(a) is type(b) is str and len(a) + len(b) <= 96:
            return a + b
        if type(a) is not int or type(b) is not int or max(a.bit_length(), b.bit_length()) > 53:
            return None
        if isinstance(expr.op, ast.FloorDiv):
            return a // b if b else None
        result = a + b if isinstance(expr.op, ast.Add) else a - b if isinstance(expr.op, ast.Sub) else a * b
        return result if result.bit_length() <= 53 else None
    if isinstance(expr, ast.Subscript) and isinstance(expr.slice, ast.Constant):
        # Static key on a literal module mapping. Unpacking or a second
        # definition could change the answer, so require one exact binding.
        key = expr.slice.value
        src, attr = _import_target(index, file, _name(expr.value), proof)
        data = index[src]["constants"].get(attr) if src else None
        if not (type(key) is str and isinstance(data, ast.Dict) and len(data.keys) <= 128 and
                all(isinstance(k, ast.Constant) and type(k.value) is str for k in data.keys)):
            return None
        hits = [v for k, v in zip(data.keys, data.values) if k.value == key]
        if len(hits) == 1 and attr not in index[src]["rebound"]:
            proof.update(((src, data.lineno), (src, hits[0].lineno)))
            return _value(index, src, hits[0], proof, depth+1, budget)
        return None
    if isinstance(expr, ast.IfExp):
        test = _value(index, file, expr.test, proof, depth+1, budget)
        if type(test) is bool:
            return _value(index, file, expr.body if test else expr.orelse, proof, depth+1, budget)
        a, b = (_value(index, file, side, proof, depth+1, budget) for side in (expr.body, expr.orelse))
        return a if type(a) is type(b) and type(a) in (int, str, bool) and a == b else None
    if isinstance(expr, ast.Call):
        return _computed(index, file, expr, proof, depth, budget)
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
    origin, key = _import_target(index, file, name, proof)
    if not origin:
        return None
    item = index[origin]
    if key.split(".")[0] in item["rebound"]:
        return None
    if key in item["constants"]:
        target = item["constants"][key]
        proof.add((origin, target.lineno))
        return _value(index, origin, target, proof, depth+1, budget)
    owner = item["classes"].get(key.split(".")[0])
    if owner:
        parts = key.split(".")[1:]
        if len(parts) == 2:
            nested = [n for n in owner.body if isinstance(n, ast.ClassDef) and n.name == parts[0]]
            if len(nested) != 1:
                return None
            proof.add((origin, owner.lineno))
            owner, parts = nested[0], parts[1:]
        if parts == ["choices"]:
            return _enum_values(index, origin, owner, proof, depth, budget)
        if len(parts) == 1 and parts[0].isupper() and not owner.decorator_list:
            attrs = [v for name, v in _assignments(owner) if name == parts[0]]
            if (len(attrs) == 1 and isinstance(attrs[0], ast.Constant) and
                    [changed for key, changed in _writes(owner.body) if key == parts[0]] == [False]):
                proof.add((origin, attrs[0].lineno))
                return _value(index, origin, attrs[0], proof, depth+1, budget)
    return None


def _choices(values, types):
    if type(values) is not list or not values or len(values) > 128:
        return None
    result = []
    flat = []
    for item in values:
        if type(item) is list and len(item) == 2 and type(item[1]) is list:
            if not all(type(v) is list and len(v) == 2 for v in item[1]):
                return None
            flat.extend(item[1])
        else:
            flat.append(item)
    if not 0 < len(flat) <= 128:
        return None
    for entry in flat:
        if type(entry) is list and len(entry) != 2:
            return None
        v = entry[0] if type(entry) is list else entry
        if type(v) not in (int, str) or len(str(v)) > 96:
            return None
        types.append("int" if type(v) is int else "str")
        result.append(str(v))
    return result


def _action(name):
    if re.search(r"(?:Create|Store|Add)(?=[A-Z_]|$)", name):
        return "create"
    if re.search(r"(?:Update|Edit|Patch)(?=[A-Z_]|$)", name):
        return "update"
    return "both"


def _split_choices(index, file, expr, proof):
    # Recognize only a pure projection of the exact split items.
    if len(expr.args) != 1 or expr.keywords:
        return None
    src, symbol = _import_target(index, file, _name(expr.func), proof)
    if not src or symbol in index[src]["rebound"]:
        return None
    fn = index[src]["helpers"].get(symbol)
    if not fn or fn.decorator_list or len(fn.args.args) != 1:
        return None
    args = fn.args
    if args.defaults or args.kwonlyargs or args.vararg or args.kwarg or args.posonlyargs:
        return None
    body = fn.body[1:] if ast.get_docstring(fn, clean=False) is not None else fn.body
    if len(body) != 1 or not isinstance(body[0], ast.Return):
        return None
    comp = body[0].value
    if not isinstance(comp, ast.ListComp) or len(comp.generators) != 1:
        return None
    loop, pair = comp.generators[0], comp.elt
    if (not isinstance(loop.target, ast.Name) or loop.ifs or loop.is_async
            or not isinstance(pair, (ast.List, ast.Tuple)) or len(pair.elts) != 2
            or not all(_name(x) == loop.target.id for x in pair.elts)):
        return None
    call = loop.iter
    if (not isinstance(call, ast.Call) or _name(call.func) != args.args[0].arg + ".split"
            or len(call.args) != 1 or call.keywords or not isinstance(call.args[0], ast.Constant)):
        return None
    separator = call.args[0].value
    raw = _value(index, file, expr.args[0], proof)
    if not (type(raw) is str and 0 < len(raw) <= 2048 and type(separator) is str and 0 < len(separator) <= 4):
        return None
    proof.update(((src, fn.lineno), (src, comp.lineno)))
    return raw.split(separator, 128)


def _consumers(index):
    """Track possible subclass consumers even when a mixin chain is ambiguous."""
    refs = defaultdict(set)
    for file, module in index.items():
        for owner in module["owners"]:
            for base in owner.bases:
                name = _name(base)
                if not name or name in ("models.Model", "forms.Form", "Model", "Form"):
                    continue
                src, symbol = _import_target(index, file, name)
                if src and symbol in index[src]["classes"] and len(refs[src, symbol]) < 32:
                    refs[src, symbol].add((file, owner.lineno))
    return refs


def _choice_refs(index, file, expr, proof, owner):
    if isinstance(expr, ast.Call) and expr.args:
        return _split_choices(index, file, expr, proof)
    name = _name(expr)
    local = dict(_assignments(owner))
    choices = local.get(name, expr)
    if isinstance(choices, (ast.List, ast.Tuple)) and (name in local or
            any(isinstance(v, (ast.Tuple, ast.List)) and v.elts and _name(v.elts[0]) in local
                for v in choices.elts)):
        proof.add((file, choices.lineno))
        result = []
        for row in choices.elts:
            if not isinstance(row, (ast.List, ast.Tuple)) or not row.elts or len(result) >= 128:
                return None
            if len(row.elts) != 2 or isinstance(row.elts[1], (ast.List, ast.Tuple)):
                return None
            key = row.elts[0]
            if _name(key) in local:
                key = local[_name(key)]
                proof.add((file, key.lineno))
            result.append(_value(index, file, key, proof))
        return result
    if name.endswith(".CHOICES"):
        src, key = _import_target(index, file, name.split(".")[0], proof)
        cls = index[src]["classes"].get(key) if src else None
        if cls and "CHOICES" in dict(_assignments(cls)):
            return _choice_refs(index, src, ast.Name(id="CHOICES"), proof, cls)
    if name.endswith(".choices"):
        nested = next((n for n in owner.body if isinstance(n, ast.ClassDef) and
                       n.name == name.split(".")[0]), None)
        if nested and any(_leaf(x) in ("TextChoices", "IntegerChoices") for x in nested.bases):
            return _enum_values(index, file, nested, proof, 0, [512])
    if not name:
        return _value(index, file, expr, proof)
    src, key = _import_target(index, file, name, proof)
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


def _meta(owner):
    return next((m for m in owner.body if isinstance(m, ast.ClassDef) and m.name == "Meta"), None)


def _field_sources(index, file, owner, gap):
    """Honor explicit shadowing along a single chain of abstract Django models."""
    path, seen, hidden = set(), set(), set()
    for depth in range(8):
        if (file, owner.name) in seen:
            gap(file, owner.lineno, "cyclic-base")
            return
        seen.add((file, owner.name))
        yield file, owner, hidden.copy(), path.copy()
        if len(owner.bases) != 1 and not (len(owner.bases) == 2 and _name(owner.bases[1]) == "models.Model"
                                          and index[file]["imports"].get("models") == ("django.db", "models")):
            return
        base = _name(owner.bases[0])
        if not base or base in ("models.Model", "Model", "forms.Form"):
            return
        src, key = _import_target(index, file, base, path)
        parent = index[src]["classes"].get(key) if src else None
        meta = _meta(parent) if parent else None
        flag = dict(_assignments(meta)).get("abstract") if meta else None
        if not isinstance(flag, ast.Constant) or flag.value is not True:
            return
        hidden.update(k for k, _ in _writes(owner.body))
        path.update(((src, flag.lineno), (src, parent.lineno)))
        file, owner = src, parent
    gap(file, owner.lineno, "base-depth")


def _unique_fields(owner, file, groups, gap, index):
    meta = _meta(owner)
    if not meta:
        return {}
    opts = dict(_assignments(meta))
    fields_here = {name for name, v in _assignments(owner) if isinstance(v, ast.Call) and _is_field(v)}
    if "constraints" in opts or "unique_together" in opts:
        for _, parent, hidden, _ in _field_sources(index, file, owner, gap):
            if parent is not owner:
                fields_here.update(k for k, v in _assignments(parent) if k not in hidden
                                   and isinstance(v, ast.Call) and _is_field(v))
    unique = {}
    for name in ("constraints", "unique_together"):
        seq = opts.get(name)
        if seq is None:
            continue
        if not isinstance(seq, (ast.Tuple, ast.List)):
            gap(file, seq.lineno, "dynamic-constraints")
            continue
        entries = seq.elts
        if name == "unique_together" and entries and isinstance(entries[0], ast.Constant):
            entries = [seq]
        for node in entries:
            fields = node
            if name == "constraints":
                if not isinstance(node, ast.Call) or _leaf(node.func) != "UniqueConstraint":
                    gap(file, node.lineno, "other-constraint")
                    continue
                kwargs = {k.arg: k.value for k in node.keywords}
                if node.args or None in kwargs or "condition" in kwargs:
                    gap(file, node.lineno, "conditional-unique")
                    continue
                fields = kwargs.get("fields")
            if not (isinstance(fields, (ast.Tuple, ast.List)) and 1 <= len(fields.elts) <= 32
                    and all(isinstance(v, ast.Constant) and _safe(v.value) for v in fields.elts)):
                gap(file, node.lineno, "dynamic-unique")
                continue
            keys = [v.value for v in fields.elts]
            if len(set(keys)) != len(keys) or not set(keys).issubset(fields_here):
                gap(file, node.lineno, "unknown-unique-field")
                continue
            if len(keys) == 1:
                unique[keys[0]] = node.lineno
            elif len(groups) < 512:
                groups.append(dict(file=file, owner=owner.name, line=node.lineno, fields=keys, rule="unique"))
            else:
                gap(file, node.lineno, "group-limit")
    return unique


def _python(index, file, gap, groups):
    for owner in index[file]["owners"]:
        unique = _unique_fields(owner, file, groups, gap, index)
        for origin, parent, hidden, refs in _field_sources(index, file, owner, gap):
            for row in _declared(index, origin, parent, gap):
                field = row["field"]
                if field in hidden:
                    continue
                if parent is not owner:
                    row["references"] = sorted(refs.union(row["references"], {(origin, row["line"])}))
                    row.update(owner=owner.name, line=owner.lineno)
                if row["rule"] == "unique" and field in unique:
                    row["references"].append((file, unique.pop(field)))
                yield row
        for field, call in _assignments(owner):
            if field in unique and isinstance(call, ast.Call) and _is_field(call):
                yield dict(line=call.lineno, owner=owner.name, field=field, action="both", rule="unique",
                           value=True, references=[(file, unique.pop(field))], layer="model")
        for line in unique.values():
            gap(file, line, "unknown-unique-field")


def _declared(index, file, owner, gap):
    info = index[file]
    bases = [_name(b) for b in owner.bases]
    form = any(x.endswith(("Form", "FormMixin")) for x in bases)
    model = any(x.endswith("Model") for x in bases)
    local = None
    for field, call in _assignments(owner):
        if not (isinstance(call, ast.Call) and _is_field(call)):
            continue
        # Ordinary contact field declarations can expose bounds and flags only.
        # Do not enable new database reads, example values or option lists.
        contact = (field in ("email", "phone", "mobile") or
                   field.endswith("_email") and _safe(field[:-6]) and _leaf(call.func) == "EmailField")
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
            nonlocal local
            if key not in kwargs:
                return default
            expr = kwargs[key]
            if isinstance(expr, (ast.Subscript, ast.BinOp, ast.IfExp, ast.Attribute, ast.Name)):
                if local is None:
                    local = defaultdict(list)
                    for name, changed in _writes(owner.body):
                        local[name].append(changed)
                if isinstance(expr, ast.Name) and expr.id.isupper() and local.get(expr.id) == [False]:
                    values = [v for k, v in _assignments(owner) if k == expr.id]
                    if len(values) == 1 and isinstance(values[0], ast.Constant) and values[0].lineno < call.lineno:
                        evidence.add((file, values[0].lineno))
                        return _value(index, file, values[0], evidence)
                if any(isinstance(n, ast.Name) and n.id in local for n in ast.walk(expr)):
                    return None
            return _value(index, file, expr, evidence)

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
            proof = {(file, kwargs[kw].lineno)} if kwargs[kw].lineno != call.lineno else set()
            if rule == "choices":
                types = []
                v = _choices(_choice_refs(index, file, kwargs[kw], proof, owner), types)
            else:
                v = lookup(kw, None, proof)
            if v is None:
                gap(file, call.lineno, "dynamic-option")
            elif rule in ("unique", "nullable"):
                if v is True:
                    yield row(rule, True, proof)
            elif rule == "choices":
                choice = row(rule, v, proof)
                if "int" in types:
                    choice["choice_types"] = types
                yield choice
            elif type(v) in (int, float):
                yield row(rule, v, proof)
        evidence = set()
        flag = lookup("required" if is_form else "blank", is_form, evidence)
        if None in kwargs or flag is None:
            gap(file, call.lineno, "dynamic-presence")
        if (None not in kwargs and flag is is_form and lookup("editable", True, evidence) is True and
                all(lookup(k, False, evidence) is False for k in ("primary_key", "auto_now", "auto_now_add"))):
            presence = row("required", True, evidence)
            if not is_form:
                if "default" in kwargs or "db_default" in kwargs:
                    presence["has_default"] = True
                if lookup("null", False, set()) is True:
                    presence["allows_null"] = True
            yield presence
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
            proof = definitions | {(src, check.lineno)}
            arg = check.args[0] if check.args else next((k.value for k in check.keywords if k.arg == "limit_value"), None)
            value = _value(index, src, arg, proof)
            if type(value) in (int, float):
                yield row(rule, value, proof)
            else:
                gap(file, call.lineno, "dynamic-limit")



def _response_links(lines, i):
    """Match explicit Laravel assertion keys to a nearby request and its verb."""
    context = "\n".join(lines[max(0, i-18):i+1])
    context = re.split(r"\bfunction\b", context)[-1]
    method = list(re.finditer(r"""->(post|patch|put)(?:As|Json)?\s*\(\s*['"]([/a-zA-Z0-9_.-]+)""", context))
    if not method:
        return
    request = method[-1]
    action = "create" if request[1] == "post" else "update"
    route = request[2].rstrip("/").split("/")[-1]
    body = context[request.start():]
    if ";" in body.split("assertJsonPath")[0] or not route or not _safe(route.replace("-", "_")):
        return
    if "assertJsonPath" in lines[i]:
        hit = re.search(r"""assertJsonPath\(\s*['"](\w+)['"]\s*,\s*null\s*\)""", lines[i])
        if hit and _safe(hit[1]) and re.search(r"""['"]""" + re.escape(hit[1]) + r"""['"]\s*=>\s*null\b""", body):
            yield hit[1], i+1, "nullable", True, action, route, "null-readback"
    if "assertInvalid(" in lines[i]:
        for offset, text in enumerate(lines[i:i+12]):
            if text.lstrip().startswith(("//", "#", "*")):
                continue
            error = re.search(r"""['"](\w+)['"]\s*=>\s*['"][^'"]*already been taken""", text)
            if error and (_safe(error[1]) or error[1] == "email"):
                if re.search(r"""['"]""" + re.escape(error[1]) + r"""['"]\s*=>""", body.split("assertInvalid")[0]):
                    yield error[1], i+offset+1, "unique", True, action, route, "duplicate-response"
            if "])" in text:
                break


def _signals(source):
    lines = source.splitlines()
    test = ""
    for i, line in enumerate(lines):
        if "function" in line or "def test" in line:
            test = line[:240].lower()
        if ("assertInvalid(" in line or "assertJsonPath" in line) and not line.lstrip().startswith(("//", "#", "*")):
            yield from _response_links(lines, i)
        if "assertJsonValidationErrorFor" in line and not line.lstrip().startswith(("//", "*")):
            hit = re.search(r"assertJsonValidationErrorFor\(['\"](\w+)['\"]\)", line)
            context = "\n".join(lines[max(0, i-12):i]).split(";")[-1]
            if hit and _safe(hit[1]) and "assertUnprocessable" in context:
                method = re.search(r"\b(post|put|patch)Json\(", context)
                if method:
                    action = "store" if method[1] == "post" else "update"
                    yield hit[1], i+1, "required", True, action
            continue
        if "assert" not in line or not any(k in line for k in ("assertSessionHasErrors", "assertJsonValidationErrors", "assertDatabaseHas")):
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
                    length = re.search(r"not be greater than (\d{1,20}) characters?\b", marker)
                    if length:
                        context = "\n".join(lines[max(0, i-12):i])
                        post = re.findall(r"""(\$\w+)\s*=\s*\$this->post\(['"][^'"]*/create-(\w+)['"]""", context)
                        if post and line.strip().startswith(post[-1][0] + "->"):
                            yield field, i+offset+1, "max_length", int(length[1]), "create", post[-1][1], "length-response"
                        else:
                            yield field, i+offset+1, "max_length", int(length[1]), test
                        continue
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


def _member(row, sample, modules):
    if isinstance(sample, tuple):
        # A constant's spelling need not equal its stored value. Require the
        # referenced member to occur in this declaration's own enum evidence.
        lines = defaultdict(set)
        for anchor in row["evidence"]:
            lines[anchor["file"]].add(anchor["line"])
        for file in lines:
            if file not in modules:
                continue
            cls = modules[file]["classes"].get(sample[0])
            if cls and len(sample) == 3:
                cls = next((n for n in cls.body if isinstance(n, ast.ClassDef) and n.name == sample[1]), None)
            if cls and any(_leaf(base) in ("IntegerChoices", "TextChoices") for base in cls.bases):
                for key, value in _assignments(cls):
                    if isinstance(value, ast.Tuple) and value.elts:
                        value = value.elts[0]
                    if key == sample[-1] and value.lineno in lines[file]:
                        return True
        return False
    if row.get("choice_types"):
        return any(str(sample) == v and type(sample).__name__ == kind
                   for v, kind in zip(row["value"], row["choice_types"]))
    return str(sample) in row["value"]


def _matches(row, signal, modules):
    file, _, title, subject, reason, detail = signal
    if isinstance(detail, dict) and detail.get("group"):
        parts = row["file"].lower().split("/")
        if "api" in parts:
            pos = parts.index("api") + 1
            if pos >= len(parts) or parts[pos] != detail["group"].lower():
                return False
    if reason == "short-input" and not (type(row["value"]) is int and detail < row["value"]):
        return False
    if reason in ("action-member", "input-member", "output-member") and not _member(row, detail[0], modules):
        return False
    if reason == "action-member":
        if not (row["owner"].endswith("ActionRequest") and any(
                same_subject(PurePosixPath(c["file"]).stem.removesuffix("Controller"), subject)
                for c in row.get("consumers", []))):
            return False
    elif subject and not same_subject(row["owner"], subject):
        # A route group can corroborate an update only when a typed
        # consumer lives there and the test file is scoped to that group.
        if reason != "duplicate-response" or not (
                PurePosixPath(file).stem.lower() == subject.lower() + "test" and
                any(PurePosixPath(c["file"]).parent.name.lower() == subject.lower()
                    for c in row.get("consumers", []))):
            return False
    token = re.sub(r"Create|Store|Edit|Update|Patch|Request|Model|Form", "", row["owner"]).lower()
    if not token or (not subject and token not in PurePosixPath(file).stem.lower()):
        if subject or reason not in ("omitted-input", "rejected-number"):
            return False
        if not any(PurePosixPath(c["file"]).stem.lower() + "test" == PurePosixPath(file).stem.lower()
                   for c in row.get("consumers", [])):
            return False
    if reason == "rejected-number":
        bound = row["value"]
        if type(bound) not in (int, float) or not (detail < bound if row["rule"] == "min" else detail > bound):
            return False
    if row["file"].split("/")[0] != file.split("/")[0] and "/" in row["file"] and "/" in file:
        if row["file"].split("/")[0] not in ("app", "src"):
            return False
    if reason in ("member-example", "request-example") and not _member(row, detail, modules):
        return False
    if reason == "roundtrip-example" and not all(_member(row, value, modules) for value in detail):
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

    def scan(self, root, *, remember=True):
        from rule_php import parse
        python, php, signals, files, cache = _Modules(), PHPIndex(), defaultdict(list), {}, {}
        scanned = {"files": 0, "entries": 0, "bytes": 0, "links": 0}
        gaps, notes, rules, groups = set(), [], [], []
        reused = size = 0

        def gap(file, line, reason):
            if len(notes) < 128:
                notes.append({"file": file, "line": line, "reason": reason})
            else:
                gaps.add("gap-limit")

        for file, digest, source, ext in _sources(root, scanned, gaps, rules=True):
            files[file] = digest
            test = bool(_TEST.search(file))
            key = (file, digest)
            if ext == ".php" and not test and key not in self._cache and (
                    "function" not in source or ("class" not in source and "trait" not in source)
                    or "[" not in source and "rules" not in source and "Request" not in source):
                helper = "return" in source and any(k in source for k in ("required", "nullable", "max:", "min:", "::"))
                if not helper and "config" not in file.split("/")[:-1] and not re.search(
                        r"\b(?:enum|const|interface|extends)\s", source):
                    continue
            try:
                if key in self._cache:
                    obj = self._cache[key]
                    reused += 1
                elif test:
                    obj = [(*hit, "", "assertion") if len(hit) == 5 else hit for hit in _signals(source)] if ext == ".php" else []
                    obj.extend((php_signals if ext == ".php" else python_signals)(source))
                else:
                    obj = _parse_python(file, source) if ext == ".py" else parse(source, file)
                if remember and len(cache) < 512 and size + len(source) <= 4 * 1024 * 1024:
                    cache[key] = obj
                    size += len(source)
                if test:
                    for field, line, kind, value, title, subject, reason, *extra in obj:
                        detail = extra[0] if extra else None
                        signals[(field, kind, value)].append((file, line, title, subject, reason, detail))
                else:
                    (python if ext == ".py" else php)[file] = obj
            except (RecursionError, SyntaxError, ValueError, IndexError, OverflowError):
                gap(file, 1, "parse")
        self._cache = cache
        stamp = (files, scanned, notes.copy(), sorted(gaps))
        if self._last and self._last[0] == stamp:
            return dict(json.loads(self._last[1]), reused=reused)
        php.link()
        consumers = _consumers(python)
        for file in sorted(list(python) + list(php)):
            rows = _python(python, file, gap, groups) if file in python else php_rules(php, file, _action, gap)
            for row in rows:
                if len(rules) >= 8000:
                    gaps.add("rule-limit")
                    break
                row.update(_proof(files, file, row["line"]))
                row["evidence"] = [_proof(files, ref, line) for ref, line in row.pop("references")]
                if file in python:
                    uses = consumers.get((file, row["owner"]), set())
                    if row["layer"] == "form":
                        owner = python[file]["classes"][row["owner"]]
                        for fn in owner.body:
                            if isinstance(fn, ast.FunctionDef) and fn.name == "clean_" + row["field"]:
                                uses = uses | {(file, fn.lineno)}
                    if uses:
                        row["consumers"] = sorted(uses)
                if "consumers" in row:
                    row["consumers"] = [_proof(files, f, n) for f, n in row["consumers"]]
                key = (row["field"], row["rule"], row["value"])
                refs = signals.get(key[:2] + (None,), []) if type(row["value"]) is list else signals.get(key, [])
                candidates, decisions = {}, {}
                if row["rule"] in ("min_length", "min", "max"):
                    refs = refs + signals.get(key[:2] + (None,), [])
                for signal in refs[:128]:
                    f, n, _, _, reason, _ = signal
                    identity = (f, *signal[2:5], str(signal[-1]))
                    if identity not in decisions:
                        decisions[identity] = _matches(row, signal, python)
                    if decisions[identity]:
                        candidates[f, n] = dict(_proof(files, f, n), signal=reason)
                        if reason in ("action-member", "input-member", "output-member"):
                            candidates[f, n]["scenario"] = signal[-1][1]
                        elif isinstance(signal[-1], dict):
                            candidates[f, n]["scenario"] = signal[-1]
                priority = {"field-rejection": 0, "api-readback": 0, "self-update": 1, "assertion": 0, "blank-field-error": 0, "duplicate-insert": 0,
                            "paired-input": 0, "omitted-input": 0, "parameter-example": 1,
                            "null-readback": 1, "member-example": 1, "short-input": 1}
                row["test_candidates"] = sorted(candidates.values(),
                                                key=lambda ref: priority.get(ref["signal"], 2))[:12]
                rules.append(row)
        owners = defaultdict(list)
        for i, row in enumerate(rules):
            owners[(row["file"], row["owner"], row["action"], row["field"], row["rule"])].append(i)
        conflicts = [ids for ids in owners.values() if len(ids) > 1 and len({
            (str(rules[i]["value"]), tuple(rules[i].get("choice_types", ()))) for i in ids}) > 1]
        result = {"revision": hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest(),
                  "rules": rules, "conflicts": conflicts, "scanned": scanned, "reused": reused,
                  "gaps": notes, "reached": sorted(gaps), "decision": "review",
                  "scope": "Declared validation only. Review conditions and test candidates separately."}
        if groups:
            result["group_constraints"] = [dict(g, sha256=files[g["file"]]) for g in groups]
        self._last = None
        if remember and len(rules) <= 4000:
            encoded = json.dumps(result, allow_nan=False)
            if len(encoded) <= 4 * 1024 * 1024:
                self._last = (tuple(json.loads(json.dumps(stamp))), encoded)
        return result


def extract(root):
    return RuleIndex().scan(root, remember=False)


def challenges(report):
    """Generate review-only cases, never submit or infer acceptance of the whole form."""
    blocked = {i for group in report["conflicts"] for i in group}
    for i, item in enumerate(report["rules"]):
        if i in blocked:
            continue
        rule, limit = item["rule"], item["value"]
        if rule == "required" and item.get("has_default"):
            yield dict(source=i, probe="blank-after-default", violates=True)
            continue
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
