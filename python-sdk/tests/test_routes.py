"""Verify Python SDK request methods and paths against the published OpenAPI spec."""
import ast
import glob
import json
import os
import re
from urllib.request import urlopen

import pytest

HERE = os.path.dirname(__file__)
PKG = os.path.join(HERE, "..", "synmerco")
OPENAPI_URL = os.environ.get("SYNMERCO_OPENAPI_URL", "https://synmerco.com/openapi.json")


def _load_openapi():
    spec_path = os.environ.get("SYNMERCO_OPENAPI_SPEC")
    if spec_path:
        with open(spec_path, encoding="utf-8") as spec_file:
            spec = json.load(spec_file)
    else:
        with urlopen(OPENAPI_URL, timeout=20) as response:
            spec = json.load(response)
    if not isinstance(spec, dict) or not isinstance(spec.get("paths"), dict):
        raise ValueError("OpenAPI spec is missing its paths object")
    return spec


def _render_path(node, assignments, seen=None):
    seen = seen or set()
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(
            value.value if isinstance(value, ast.Constant) and isinstance(value.value, str)
            else (_render_path(value.value, assignments, seen) or "X")
            if isinstance(value, ast.FormattedValue) else "X"
            for value in node.values
        )
    if isinstance(node, ast.Name) and node.id in assignments and node.id not in seen:
        return _render_path(assignments[node.id], assignments, seen | {node.id})
    if isinstance(node, ast.BinOp) and isinstance(node.op, ast.Add):
        left = _render_path(node.left, assignments, seen)
        right = _render_path(node.right, assignments, seen)
        if left is not None and right is not None:
            return left + right
        if left is not None and left.startswith("?"):
            return "?"
    if isinstance(node, ast.IfExp):
        return _render_path(node.body, assignments, seen) or _render_path(node.orelse, assignments, seen)
    return None


def _request_calls():
    calls = []
    for source_path in glob.glob(os.path.join(PKG, "*.py")):
        with open(source_path, encoding="utf-8") as source_file:
            tree = ast.parse(source_file.read(), filename=source_path)

        for function in (node for node in ast.walk(tree) if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef))):
            assignments = {}
            for node in ast.walk(function):
                if isinstance(node, ast.Assign):
                    for target in node.targets:
                        if isinstance(target, ast.Name):
                            assignments[target.id] = node.value
                elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                    assignments[node.target.id] = node.value

            for call in (node for node in ast.walk(function) if isinstance(node, ast.Call)):
                if not isinstance(call.func, ast.Attribute) or call.func.attr != "_request" or len(call.args) < 2:
                    continue
                method = call.args[0]
                if not isinstance(method, ast.Constant) or not isinstance(method.value, str):
                    continue
                path = _render_path(call.args[1], assignments)
                if path is None:
                    raise AssertionError(f"Could not resolve request path in {source_path}:{call.lineno}")
                path = path.split("?", 1)[0]
                if path.startswith("/v1/"):
                    calls.append((source_path, method.value.upper(), path))
    return calls


def _route_pattern(path):
    escaped = re.escape(path)
    escaped = re.sub(r"\\\{[^{}]+\\\}", r"[^/]+", escaped)
    return re.compile("^" + escaped + "$")


@pytest.mark.skipif(
    not (os.environ.get("SYNMERCO_OPENAPI_SPEC") or os.environ.get("SYNMERCO_OPENAPI_URL")),
    reason="set SYNMERCO_OPENAPI_SPEC or SYNMERCO_OPENAPI_URL to check route documentation",
)
def test_sdk_requests_are_documented():
    spec = _load_openapi()
    routes = [
        (method.upper(), _route_pattern(path))
        for path, operations in spec["paths"].items()
        for method in operations
        if method.lower() in {"get", "post", "put", "patch", "delete"}
    ]
    calls = _request_calls()
    assert calls, "No /v1 API requests found in the Python SDK"

    dead = [
        (source_path, method, path)
        for source_path, method, path in calls
        if not any(route_method == method and pattern.fullmatch(path) for route_method, pattern in routes)
    ]
    assert not dead, f"SDK calls not documented in OpenAPI (not necessarily unavailable): {dead}"
    assert all(path != "/v1/api-keys/register" for _, _, path in calls), (
        "Admin-only route used for bootstrap; use /v1/onboard"
    )


def test_route_check_resolves_query_and_checks_method(tmp_path, monkeypatch):
    source = tmp_path / "client.py"
    source.write_text(
        'def list_items(self, params, item_id):\n'
        '    query = "?" + "&".join(params) if params else ""\n'
        '    self._request("GET", f"/v1/items{query}")\n'
        '    self._request("GET", f"/v1/items/{item_id}")\n',
        encoding="utf-8",
    )
    spec_path = tmp_path / "openapi.json"
    paths = {"/v1/items": {"get": {}}, "/v1/items/{id}": {"get": {}}}
    spec_path.write_text(json.dumps({"paths": paths}), encoding="utf-8")
    monkeypatch.setitem(globals(), "PKG", str(tmp_path))
    monkeypatch.setenv("SYNMERCO_OPENAPI_SPEC", str(spec_path))
    test_sdk_requests_are_documented()

    paths["/v1/items/{id}"] = {"post": {}}
    spec_path.write_text(json.dumps({"paths": paths}), encoding="utf-8")
    with pytest.raises(AssertionError, match="GET.*?/v1/items/X"):
        test_sdk_requests_are_documented()
