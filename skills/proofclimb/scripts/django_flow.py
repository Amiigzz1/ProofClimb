"""Generate create-flow checks from trusted Django fixtures in disposable SQLite."""
import hashlib
import json
import re
from contextlib import contextmanager
from copy import deepcopy
from html.parser import HTMLParser
from urllib.parse import urljoin, urlsplit


def _need(ok, message):
    if not ok:
        raise ValueError(message)


def _pin(value):
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(text.encode()).hexdigest()


class _Controls(HTMLParser):
    """Keep rendered names and constraints, never values or page bodies."""

    def __init__(self, url):
        super().__init__()
        self.url = url
        self.groups = []
        self.current = None

    def handle_endtag(self, tag):
        if tag == "form":
            self.current = None

    def handle_starttag(self, tag, pairs):
        attrs = dict(pairs)
        if tag == "form":
            self.current = None
            if ((attrs.get("method") or "").lower() == "post" and
                    urljoin(self.url, attrs.get("action") or "") == self.url):
                self.current = {}
                self.groups.append(self.current)
        if self.current is None or tag not in {"input", "select", "textarea"} or not attrs.get("name"):
            return
        if (attrs.get("type") or "").lower() in {"hidden", "password", "file"}:
            return
        if "disabled" not in attrs:
            self.current[attrs["name"]] = dict(tag=tag, required="required" in attrs,
                                              limit=attrs.get("maxlength"))


@contextmanager
def _isolated():
    from django.conf import settings
    from django.db import connections, transaction

    db = connections["default"]
    _need(list(connections) == ["default"] and db.vendor == "sqlite" and
          db.settings_dict["NAME"] == ":memory:" and not settings.DATABASE_ROUTERS,
          "Use one in-memory SQLite test database")
    backends = {"django.core.mail.backends.locmem.EmailBackend",
                "django.core.mail.backends.dummy.EmailBackend"}
    mailers = getattr(settings, "MAILERS", None)
    allowed = (settings.EMAIL_BACKEND in backends if mailers is None else
               all(item.get("BACKEND") in backends for item in mailers.values()))
    _need(allowed, "Disable outgoing messages")
    with transaction.atomic():
        try:
            yield db
        finally:
            transaction.set_rollback(True)


def _page(factory):
    from django.test import Client

    job = factory()
    route = urlsplit(job["url"])
    _need(isinstance(job["client"], Client) and route.path.startswith("/") and
          not (route.scheme or route.netloc or route.query or route.fragment),
          "Supply a local test client and path")
    page = job["client"].get(job["url"])
    _need(page.status_code == 200 and page.context is not None and
          len(page.content) <= 2097152, "Check the rendered create view and template tracking")
    form = page.context[job.get("form", "form")]
    _need(not form.is_bound and len(form.fields) <= 128, "Use an unbound create form")
    return job, page, form


def _steps(field, value):
    from django import forms

    # Do not fabricate related IDs, upload files, or guess unknown formats.
    if type(field) is forms.CharField:
        yield "omit", None
        yield "replace", "Sample entry"
        if value and value == value.strip():
            yield "padded", "  " + value + "  "
        n = field.max_length
        if n is not None and 0 < n <= 512:
            yield "limit", "a" * n
            yield "over", "a" * (n + 1)
    elif type(field) is forms.EmailField:
        yield "omit", None
        yield "replace", "sample-two@example.test"
    elif type(field) is forms.IntegerField and re.fullmatch(r"-?\d{1,10}", value):
        yield "neighbor", str(int(value) + 1)
    elif type(field) is forms.ChoiceField:
        for key, _ in field.choices:
            if str(key) and str(key) != value:
                yield "alternative", str(key)
                break
    elif type(field) is forms.DateField and re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        yield "replace", "2028-02-29"


def _writers(form, model):
    """Find direct constructor arguments sourced from cleaned form values."""
    import ast
    import inspect
    import textwrap

    found = []
    names = {f.name: f.column for f in model._meta.concrete_fields}
    for cls in type(form).__mro__:
        module = inspect.getmodule(cls)
        if not module or cls.__module__.startswith("django."):
            continue
        try:
            lines, start = inspect.getsourcelines(cls)
            if len(lines) > 4096:
                continue
            tree = ast.parse(textwrap.dedent("".join(lines)))
        except (TypeError, OSError, SyntaxError):
            continue
        for node in ast.walk(tree):
            if not (isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and
                    getattr(module, node.func.id, None) is model):
                continue
            for arg in node.keywords:
                value = arg.value
                if isinstance(value, ast.Subscript):
                    obj, key = value.value, value.slice
                elif (isinstance(value, ast.Call) and isinstance(value.func, ast.Attribute)
                      and value.func.attr == "get" and value.args):
                    obj, key = value.func.value, value.args[0]
                else:
                    continue
                if (arg.arg in names and isinstance(obj, ast.Attribute) and
                        obj.attr == "cleaned_data" and isinstance(obj.value, ast.Name) and
                        obj.value.id == "self" and isinstance(key, ast.Constant) and
                        isinstance(key.value, str) and key.value in form.fields):
                    found.append(dict(field=key.value, column=names[arg.arg],
                                      module=cls.__module__, line=start + arg.lineno - 1))
    return found


def _prepare(job, page, form, db, revision):
    from django import forms
    from django import get_version
    from django.db.models import Model

    _need(isinstance(revision, str) and re.fullmatch("[a-f0-9]{64}", revision),
          "Pin the application, fixture and settings")
    model = job["model"]
    _need(issubclass(model, Model) and model._base_manager.count() <= 500,
          "Use a small seeded model")
    meta = model._meta
    with db.cursor() as cursor:
        columns = {c.name for c in db.introspection.get_table_description(cursor, meta.db_table)}
        constraints = db.introspection.get_constraints(cursor, meta.db_table)
    relations = []
    for f in meta.get_fields():
        if f.is_relation and f.related_model is not None:
            relations.append(dict(field=f.name, related=f.related_model._meta.label,
                                  many=bool(f.many_to_many or f.one_to_many),
                                  reverse=bool(f.auto_created and not f.concrete),
                                  column=getattr(f, "column", None)))
    ui = _Controls(job["url"])
    ui.feed(page.content.decode(page.charset))
    candidates = [group for group in ui.groups
                  if any(form.add_prefix(n) in group for n in form.fields)]
    rendered = candidates[0] if len(candidates) == 1 else {}
    fields, tests, missing = [], [], []
    for name, field in form.fields.items():
        key = form.add_prefix(name)
        html = rendered.get(key)
        if field.widget.is_hidden or getattr(field.widget, "input_type", None) in {"file", "password"}:
            html = None
        column = next((f.column for f in meta.concrete_fields if f.name == name), None)
        fields.append(dict(name=name, kind=type(field).__name__, required=field.required,
                           limit=getattr(field, "max_length", None), html=html,
                           strip=getattr(field, "strip", None), disabled=field.disabled,
                           minimum=getattr(field, "min_length", None),
                           choices=_pin([str(k) for k, _ in field.choices])
                           if type(field) is forms.ChoiceField else None,
                           widget=type(field.widget).__name__,
                           candidate=column if column in columns else None))
        value = job["defaults"].get(key)
        if (html is None or field.disabled or not isinstance(value, str) or
                re.search(r"password|secret|token|credential|api_key", name, re.I)):
            missing.append(name)
            continue
        before = len(tests)
        for kind, target in _steps(field, value):
            if target != value:
                tests.append((name, kind, target))
        if len(tests) == before:
            missing.append(name)
    _need(len(tests) <= 256, "Split large create flows")
    plan = dict(revision=revision, framework=get_version(), route=page.resolver_match.view_name,
                templates=sorted({t.name for t in page.templates if isinstance(t.name, str)}),
                form=type(form).__module__ + "." + type(form).__qualname__, model=meta.label,
                table=meta.db_table, fields=fields, relations=relations, untested=missing,
                writers=_writers(form, model), matchingForms=len(candidates),
                foreignKeys=sorted([c["columns"], list(c["foreign_key"])]
                                   for c in constraints.values() if c.get("foreign_key")),
                tests=[dict(field=n, kind=k) for n, k, _ in tests],
                inputs=_pin([job["url"], job["defaults"], tests]))
    return {**plan, "pin": _pin(plan)}, tests


def discover(factory, revision):
    """Use the native form and schema to propose checks without a POST."""
    with _isolated() as db:
        return _prepare(*_page(factory), db, revision)[0]


def _single(factory, plan, index):
    from django.core.exceptions import ValidationError
    from django import forms

    with _isolated() as db:
        job, page, form = _page(factory)
        current, cases = _prepare(job, page, form, db, plan["revision"])
        _need(plan == current, "The plan, view or fixture changed")
        model = job["model"]
        data = deepcopy(job["defaults"])
        clean = "baseline"
        name = kind = None
        text = None
        documented = False
        if index is not None:
            name, kind, value = cases[index]
            key = form.add_prefix(name)
            if kind == "omit":
                data.pop(key)
            else:
                data[key] = value
            field = form.fields[name]
            try:
                parsed = field.clean(value)
                text = str(parsed)
                clean = "accepted"
                if kind == "padded" and type(field) is forms.CharField and field.strip:
                    clean = "trimmed" if text == value.strip() else "other"
                    documented = True
            except ValidationError:
                clean = "rejected"
        table = model._base_manager
        before = set(table.values_list("pk", flat=True))
        result = job["client"].post(job["url"], data, follow=False)
        after = set(table.values_list("pk", flat=True))
        new = after - before
        error = False
        if result.context is not None and name:
            try:
                rejected = result.context[job.get("form", "form")]
                error = rejected.is_bound and name in rejected.errors
            except (KeyError, AttributeError, TypeError):
                pass
        status = "unresolved"
        if before <= after and 200 <= result.status_code < 400:
            if len(new) == 1 and not error:
                status = "created"
            elif not new and error:
                status = "rejected"
        matches, raw_columns, clean_columns = {}, [], []
        if status == "created":
            fresh = table.get(pk=next(iter(new)))
            # Compare two independently varied inputs before inferring a link.
            for f in model._meta.concrete_fields:
                if f.primary_key or not f.column:
                    continue
                raw = str(getattr(fresh, f.attname))
                if index is None:
                    for field_name in form.fields:
                        v = data.get(form.add_prefix(field_name))
                        if isinstance(v, str) and v.strip() and raw == v:
                            matches.setdefault(field_name, []).append(f.column)
                else:
                    if text is not None and raw == text:
                        clean_columns.append(f.column)
                        if text and text != job["defaults"].get(form.add_prefix(name)):
                            matches.setdefault(name, []).append(f.column)
                    if value is not None and raw == value:
                        raw_columns.append(f.column)
        return dict(status=status, http=result.status_code, added=len(new),
                    removed=len(before - after), error=error, matches=matches,
                    clean=clean, documented=documented, rawColumns=raw_columns,
                    cleanColumns=clean_columns)


def _outcome(factory, plan, i):
    try:
        return _single(factory, plan, i)
    except Exception:
        # Neither exception text nor a raw form payload belongs in a report.
        return dict(status="error")


def exercise(factory, plan, saved_pin, *, max_cases=48, rules=()):
    """Replay a pinned plan with fresh controls. Never submit to a live URL."""
    import django

    _need(type(max_cases) is int and 1 <= max_cases <= 256, "Invalid case budget")
    _need(saved_pin == plan.get("pin") == _pin({k: v for k, v in plan.items() if k != "pin"}),
          "Use the original plan pin")
    _need(discover(factory, plan["revision"]) == plan, "Refresh drifted plans")
    control = _outcome(factory, plan, None)
    again = _outcome(factory, plan, None)
    ready = control == again and control["status"] == "created"
    details, links, records, candidates = [], [], [], {}
    prefix = plan["route"] + "." + plan["model"]
    for index, spec in enumerate(plan["tests"][:max_cases] if ready else []):
        first = _outcome(factory, plan, index)
        second = _outcome(factory, plan, index)
        stable = first == second and first["status"] not in {"unresolved", "error"}
        name, kind = spec["field"], spec["kind"]
        case = prefix + "." + name + "." + kind
        details.append(dict(**spec, first=first, second=second, stable=stable))
        if stable and first["status"] == "created":
            matches = set(control["matches"].get(name, [])) & set(first["matches"].get(name, []))
            if kind in {"replace", "alternative", "neighbor", "limit"}:
                candidates.setdefault(name, []).append((index, matches))

        def record(stage, left, right, replay_left, replay_right, documented=None):
            scope = case + "." + stage
            policies = [r for r in rules if r["scope"] == scope]
            if documented:
                policies.append(dict(id="django-strip", authority="documented",
                                     source="https://docs.djangoproject.com/en/%d.%d/ref/forms/fields/#charfield" %
                                            django.VERSION[:2],
                                     origin="django-field-documentation", revision=plan["revision"],
                                     scope=scope, relation="expected", expected="trimmed"))
            observations = dict(left=left, right=right, repeatLeft=replay_left, repeatRight=replay_right,
                                scope=scope, revision=plan["revision"], control=stable,
                                origin="django-" + stage)
            records.append(dict(id=scope, observations=observations, rules=policies))

        def predicted(evidence):
            return "rejected" if evidence.get("clean") == "rejected" else "created"

        # An individual field cannot certify a service-level business rule.
        record("write", predicted(first), first["status"], predicted(second), second["status"])
        if first.get("documented") and second.get("documented"):
            record("field", "literal", first["clean"], "literal", second["clean"], True)
    ambiguous = []
    for field, witnesses in candidates.items():
        common = set.intersection(*(m for _, m in witnesses))
        if len(common) != 1:
            ambiguous.append(dict(field=field, candidates=[
                dict(case=i, columns=sorted(m)) for i, m in witnesses]))
            continue
        column = next(iter(common))
        links.append(dict(field=field, column=column, cases=[i for i, _ in witnesses],
                          source=[h for h in plan["writers"]
                                  if h["field"] == field and h["column"] == column]))
        for d in details:
            if d["field"] != field or d["first"]["status"] != "created":
                continue

            def stored(r):
                if column in r.get("cleanColumns", []):
                    return "cleaned"
                if column in r.get("rawColumns", []):
                    return "literal"
                return "other"

            scope = prefix + "." + field + "." + d["kind"] + ".storage"
            observations = dict(left="cleaned", right=stored(d["first"]), repeatLeft="cleaned",
                                repeatRight=stored(d["second"]), control=d["stable"],
                                scope=scope, revision=plan["revision"], origin="django-storage")
            records.append(dict(id=scope, observations=observations,
                                rules=[r for r in rules if r["scope"] == scope]))
    result = dict(plan=saved_pin, control=ready, ambiguous=ambiguous,
                  complete=ready and bool(details) and not ambiguous and
                  len(details) == len(plan["tests"]) and all(r["stable"] for r in details),
                  omitted=len(plan["tests"]) - len(details), links=links, details=details,
                  judgments=records)
    return {**result, "receipt": _pin(result)}
