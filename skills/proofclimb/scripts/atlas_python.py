"""Parse one batch from stdin. No imports from the analyzed checkout."""
import ast
import json
import sys


def dotted(node):
    if isinstance(node, ast.Name):
        return node.id
    if isinstance(node, ast.Attribute):
        base = dotted(node.value)
        if base:
            return base + "." + node.attr
    return None


class Index(ast.NodeVisitor):
    def __init__(self, budget):
        self.data = {"symbols": [], "refs": []}
        self.scope = []
        self.locals = [{}]
        self.remaining = budget

    def add(self, node, kind, name, table="refs", **kwargs):
        if not self.remaining:
            self.data["truncated"] = True
            return
        self.remaining -= 1
        record = {"kind": kind, "name": name, "line": node.lineno, **kwargs}
        if self.scope:
            record["scope"] = ".".join(self.scope)
        self.data[table].append(record)

    def visit_Import(self, node):
        for alias in node.names:
            self.add(node, "imports", alias.name, module=alias.name)
            local = alias.asname or alias.name.split(".")[0]
            self.locals[-1][local] = (alias.name if alias.asname else local, "")

    def visit_ImportFrom(self, node):
        module = "." * node.level + (node.module or "")
        for alias in node.names:
            self.add(node, "imports", module, module=module, member=alias.name)
            if alias.name != "*":
                self.locals[-1][alias.asname or alias.name] = (module, alias.name)

    def reference(self, node, expr, kind):
        name = dotted(expr)
        if not name:
            self.data["dynamic"] = self.data.get("dynamic", 0) + 1
            return
        key, _, rest = name.partition(".")
        for symbols in reversed(self.locals):
            if key not in symbols:
                continue
            binding = symbols[key]
            if binding:
                module, prefix = binding
                member = ".".join(x for x in (prefix, rest) if x)
                self.add(node, kind, name, module=module, member=member)
                return
            break
        self.add(node, kind, name)

    def visit_Call(self, node):
        self.reference(node, node.func, "calls")
        self.generic_visit(node)

    def declare(self, node, kind, params=()):
        self.add(node, kind, ".".join(self.scope + [node.name]), "symbols")
        self.locals[-1][node.name] = None
        for decorator in node.decorator_list:
            self.visit(decorator)
        self.scope.append(node.name)
        self.locals.append({arg.arg: None for arg in params})
        for statement in node.body:
            self.visit(statement)
        self.locals.pop()
        self.scope.pop()

    def visit_ClassDef(self, node):
        for base in node.bases:
            self.reference(node, base, "extends")
        self.declare(node, "class")

    def visit_FunctionDef(self, node):
        args = node.args
        for value in args.defaults + args.kw_defaults:
            if value:
                self.visit(value)
        params = args.posonlyargs + args.args + args.kwonlyargs
        self.declare(node, "function", params)

    visit_AsyncFunctionDef = visit_FunctionDef


def parse(entry):
    try:
        index = Index(entry["budget"])
        index.visit(ast.parse(entry["source"]))
        return index.data
    except (SyntaxError, ValueError, RecursionError, MemoryError):
        return None


if __name__ == "__main__":
    entries = json.load(sys.stdin.buffer)
    json.dump([parse(entry) for entry in entries], sys.stdout, separators=(",", ":"))
