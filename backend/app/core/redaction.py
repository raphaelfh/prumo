"""What a log line or a trace may say of a request: its shape, never what was typed.

``app.llm.observability`` states the whole rule for traces.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from typing import Any
from uuid import UUID
from weakref import WeakKeyDictionary

from fastapi import FastAPI, Request
from fastapi.dependencies.utils import get_flat_dependant
from fastapi.routing import APIRoute
from starlette.routing import BaseRoute, Match

_DECLARED: WeakKeyDictionary[FastAPI, frozenset[str]] = WeakKeyDictionary()


def schema_names(node: Any) -> set[str]:
    """Every property and parameter name in a JSON schema or an OpenAPI document."""
    if isinstance(node, list):
        return set().union(*map(schema_names, node))
    if not isinstance(node, dict):
        return set()
    names = set(node.get("properties", ()))
    if "in" in node and "name" in node:
        names.add(node["name"])
    return names.union(*map(schema_names, node.values()))


def masked_place(place: Sequence[Any], declared: Collection[str]) -> tuple[Any, ...]:
    """``place`` with ``*`` for each key that is not ``declared``: the caller made it up."""
    return tuple(part if isinstance(part, int) or part in declared else "*" for part in place)


def _declared_names(app: FastAPI) -> frozenset[str]:
    """Every parameter and property name the API declares; walked once per app."""
    if app not in _DECLARED:
        _DECLARED[app] = frozenset(schema_names(app.openapi()) | {"body"})
    return _DECLARED[app]


def cleaned_errors(app: FastAPI, errors: Sequence[Any]) -> list[dict[str, Any]]:
    """Validation errors as ``type`` and ``loc``: no input, no message.

    A location can hold a key the caller made up, so only declared names are kept.
    """
    if not errors:
        return []
    declared = _declared_names(app)
    return [
        {
            "type": error.get("type"),
            "loc": list(masked_place(error.get("loc", ()), declared)),
        }
        for error in errors
    ]


def _cannot_be_prose(value: str) -> bool:
    if value.isascii() and value.isdigit():
        return True
    try:
        UUID(value)
    except ValueError:
        return False
    return True


def _route_of(request: Request) -> tuple[BaseRoute, dict[str, str]] | None:
    """The route and path parameters of a request, before or after routing."""
    partial = None
    for route in request.app.router.routes:
        match, child = route.matches(request.scope)
        if match == Match.FULL:
            return route, child.get("path_params", {})
        if match == Match.PARTIAL and partial is None:
            partial = route, child.get("path_params", {})
    return partial


def logged_path(request: Request) -> str:
    """The path with only UUID and integer parameters filled in; ``*`` for no route."""
    found = _route_of(request)
    if found is None:
        return "*"
    route, params = found
    template = getattr(route, "path_format", None)
    if template is None:
        return "*"
    try:
        return str(template).format(
            **{
                name: value if _cannot_be_prose(str(value)) else f"{{{name}}}"
                for name, value in params.items()
            }
        )
    except KeyError:  # a Mount's template names what is left of the path, not a parameter
        return "*"


def logged_query(request: Request) -> dict[str, str | None] | None:
    """The query names the route declares, with a value only for a UUID or an integer."""
    found = _route_of(request)
    if found is None or not isinstance(found[0], APIRoute):
        return None
    flat = get_flat_dependant(found[0].dependant, skip_repeats=True)
    declared = {field.alias for field in flat.query_params}
    return {
        name: value if _cannot_be_prose(value) else None
        for name, value in request.query_params.multi_items()
        if name in declared
    } or None
