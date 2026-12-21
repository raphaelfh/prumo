"""Storage key safety shared by the adapter and the registration route.

storage3 runs every key through yarl before it builds the request URL, so a key is
not always the object it names: ``%2e%2e`` collapses to ``..`` and climbs out of
its folder, ``%2F`` becomes a separator and ``?x`` / ``#x`` are cut off. A key is
therefore only safe to hand to the client when it survives that parse unchanged.
"""

from __future__ import annotations

from storage3._sync.file_api import relative_path_to_parts

_FORBIDDEN_CHARS = frozenset("%?#\\")


def round_trips(key: str) -> bool:
    """True when storage3 addresses exactly ``key``: no segment is rewritten, dropped or split."""
    if not key:
        return False
    try:
        return "/".join(relative_path_to_parts(key)) == key
    except ValueError:
        return False


def is_plain_key(key: str) -> bool:
    """A key written for registration: round-trips, with no escape, query, fragment,
    backslash or control character, and no empty, ``.`` or ``..`` segment."""
    return (
        round_trips(key)
        and not any(c in _FORBIDDEN_CHARS or ord(c) < 0x20 or ord(c) == 0x7F for c in key)
        and all(segment not in ("", ".", "..") for segment in key.split("/"))
    )
