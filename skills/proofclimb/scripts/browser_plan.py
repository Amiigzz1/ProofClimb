"""Build and replay a reviewed Playwright action list for local synthetic forms."""
import hashlib
import json
import re
from urllib.parse import urlsplit

_CONTROLS = 'input,textarea,select,button,[role="button"],[contenteditable="true"]'
_INSPECT = """elements => {
  if (elements.length > 512) throw new Error('Narrow the scope');
  return elements.map((e,i)=>{
    const attr=k=>e.getAttribute(k)||'';
    const tag=e.tagName.toLowerCase();
    const type=tag==='input'?e.type.toLowerCase():tag;
    const button=tag==='button'||['submit','button'].includes(type)||attr('role')==='button';
    const style=getComputedStyle(e);
    const disabled=e.matches(':disabled,[aria-disabled="true"]');
    const visible=e.getClientRects().length>0 && style.visibility!=='hidden' &&
        style.display!=='none' && !e.matches('[readonly]') && (!disabled || button);
    const allowed=button||['text','number','search','date','textarea','select','checkbox','tel','email','url'].includes(type)||
        e.isContentEditable;
    if(!visible || !allowed || type==='password' || type==='hidden')return null;
    const labels=Array.from(e.labels||[]).map(l=>l.innerText);
    const labelledBy=attr('aria-labelledby').split(/\\s+/).filter(Boolean).map(id=>document.getElementById(id)?.innerText);
    const keys=[attr('name'),attr('id'),attr('aria-label'),attr('placeholder'),
        attr('data-testid'),attr('data-test-id'),...labels,...labelledBy];
    if(button)keys.push(tag==='input'?attr('value'):e.innerText);
    const names=Array.from(new Set(keys.filter(x=>x && x.trim() && x.length<=160).map(x=>x.trim())));
    const override=button && ['formaction','formmethod','formtarget','form'].filter(k=>e.hasAttribute(k))
      .map(k=>[k,attr(k)]);
    return {i,tag,override,type:button?'button':type,button,names,disabled,required:!!e.required};
  }).filter(Boolean)
}"""
_DENY = re.compile(r"password|passwd|secret|credential|session|token|api.?key|private.?key|csrf|cookie", re.I)


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _norm(text):
    return " ".join(text.strip().rstrip("*: ").casefold().split())


def _local(scope):
    page = getattr(scope, "page", scope)
    url = urlsplit(page.url)
    _require(url.scheme in ("http", "https") and url.hostname in ("localhost", "127.0.0.1", "::1")
             and not url.username and not url.password, "Use an isolated loopback page")
    return f"{url.scheme}://{url.netloc}"


def _records(scope, selector=None, *, include_disabled=False):
    loc = scope.locator(selector or _CONTROLS)
    if selector:
        _require(loc.count() == 1, "An explicit locator must identify one field")
    rows = loc.evaluate_all(_INSPECT)
    return loc, [r for r in rows if (include_disabled or not r["disabled"]) and not any(_DENY.search(v) for v in r["names"])]


def _resolve(scope, step, inventory=None):
    selector = step.get("selector")
    loc, rows = _records(scope, selector) if selector else inventory or _records(scope)
    matches = [r for r in rows if r["button"] == step["button"] and
               (selector or any(_norm(x) == _norm(step["name"]) for x in r["names"]))]
    _require(len(matches) == 1, "Missing or ambiguous control. Narrow the locator or specify an override")
    row = matches[0]
    fingerprint = hashlib.sha256(json.dumps([row["tag"], row["type"], row["required"],
                                           step["name"], selector, row["names"], row["override"]], ensure_ascii=False).encode()).hexdigest()
    _require(step.get("fingerprint", fingerprint) == fingerprint, "Control changed since discovery")
    return loc.nth(row["i"]), row["type"], fingerprint


def discover(scope):
    """Inventory candidate names. Review before saving this local-only evidence."""
    _local(scope)
    _, rows = _records(scope)
    return [{"names": r["names"], "type": r["type"], "required": r["required"]} for r in rows]


def generate(scope, fields=None, *, submit=None, overrides=None, press=None):
    """Generate data-only steps. Discovering controls cannot submit a form."""
    origin = _local(scope)
    overrides = {} if overrides is None else overrides
    inventory = _records(scope)
    if fields is None:
        fields = [r["names"][0] for r in inventory[1] if r["names"] and not r["button"]]
    _require(type(fields) in (list, tuple) and len(fields) <= 128 and
             (fields or submit) and (press is None or (press == "Enter" and fields and not submit)),
             "Supply unique fields and at most one submit mode")
    names = list(fields) + ([submit] if submit is not None else [])
    _require(all(isinstance(x, str) and 0 < len(x) <= 160 and _norm(x) and not _DENY.search(x) for x in names)
             and len(set(map(_norm, names))) == len(names), "Invalid or duplicate control name")
    _require(type(overrides) is dict and set(overrides) <= set(names) and
             all(isinstance(x, str) and 0 < len(x) <= 320 for x in overrides.values()), "Check locator overrides")
    steps, used = [], set()
    for name in names:
        step = {"name": name, "button": name == submit, "selector": overrides.get(name)}
        loc, kind, fingerprint = _resolve(scope, step, inventory)
        position = loc.evaluate("el=>Array.from(el.ownerDocument.querySelectorAll('*')).indexOf(el)")
        _require(position >= 0 and position not in used, "Two steps point at the same element")
        used.add(position)
        op = {"button": "click", "select": "select_option", "checkbox": "set_checked"}.get(kind, "fill")
        steps.append(dict(step, op=op, fingerprint=fingerprint))
    return {"origin": origin, "steps": steps, "press": press, "version": 1}


def perform(scope, plan, values, *, timeout_ms=10000):
    """Explicit execution. Validate every target before editing, then re-check each dynamic control."""
    _require(type(plan) is dict and plan.get("version") == 1 and _local(scope) == plan["origin"],
             "Origin or plan version changed")
    _require(type(timeout_ms) is int and 0 < timeout_ms <= 60000, "Invalid per-action timeout")
    steps = plan["steps"]
    _require(isinstance(steps, list) and steps and len(steps) <= 129, "Invalid action list")
    fields = [s["name"] for s in steps if not s["button"]]
    buttons = [s["name"] for s in steps if s["button"]]
    _require(len(buttons) <= 1 and type(values) is dict and set(fields) == set(values), "Check supplied values")
    reviewed = generate(scope, fields, submit=buttons[0] if buttons else None, press=plan["press"],
                        overrides={s["name"]: s["selector"] for s in steps if s["selector"]})
    _require(reviewed == plan, "Controls or plan changed")
    for step in steps:
        if not step["button"]:
            expected = bool if step["op"] == "set_checked" else str
            _require(type(values[step["name"]]) is expected, "Supply text or checkbox booleans")
    log = []
    for step in steps:
        _require(_local(scope) == plan["origin"], "Page left the test origin")
        loc, _, _ = _resolve(scope, step)
        op = step["op"]
        if op == "click":
            loc.click(timeout=timeout_ms)
        else:
            value = values[step["name"]]
            if op == "select_option":
                loc.select_option(value=value, timeout=timeout_ms)
            elif op == "set_checked":
                loc.set_checked(value, timeout=timeout_ms)
            else:
                loc.fill(value, timeout=timeout_ms)
        log.append(op)
    if plan["press"]:
        _require(_local(scope) == plan["origin"], "Page left the test origin")
        loc, _, _ = _resolve(scope, steps[-1])
        loc.press("Enter", timeout=timeout_ms)
        log.append("press")
    _require(_local(scope) == plan["origin"], "Page left the test origin")
    return {"performed": log, "count": len(log)}
