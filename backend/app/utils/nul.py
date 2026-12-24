"""Where a NUL character sits in a value, and the refusal of the writers that take none."""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any


def nul_path(value: Any, path: tuple[str | int, ...] = ()) -> tuple[str | int, ...] | None:
    """Where the first U+0000 sits in an argument tree, or ``None``.

    Postgres ``text``/``jsonb`` cannot store it, so a NUL that reached SQL
    would surface as an INTERNAL_ERROR instead of the caller's mistake."""
    if isinstance(value, str):
        return path if "\x00" in value else None
    if isinstance(value, Mapping):
        for key, item in value.items():
            found = nul_path(key, (*path, key))
            if found is None:
                found = nul_path(item, (*path, key))
            if found is not None:
                return found
    elif isinstance(value, list | tuple):
        for index, item in enumerate(value):
            found = nul_path(item, (*path, index))
            if found is not None:
                return found
    return None


def refuse_nul(data: Any) -> Any:
    """``data``, or a ``ValueError`` that names where its first U+0000 sits."""
    found = nul_path(data)
    if found is not None:
        where = ".".join(str(part) for part in found).replace("\x00", "\\u0000")
        raise ValueError(f"Strings must not contain the NUL character (U+0000): {where}")
    return data
