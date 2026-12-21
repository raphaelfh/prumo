"""Storage key safety shared by the adapter and the registration route.

storage3 runs every key through yarl before it builds the request URL, so a key is
not always the object it names: ``%2e%2e`` collapses to ``..`` and climbs out of
its folder, ``%2F`` becomes a separator and ``?x`` / ``#x`` are cut off. A key is
therefore only safe to hand to the client when it survives that parse unchanged.
"""

from __future__ import annotations

import re
from uuid import UUID, uuid4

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


_EXTENSION_MAX = 10
_EXTENSION_FALLBACK = "bin"
_NON_ALNUM = re.compile(r"[^a-z0-9]")


def build_article_object_key(project_id: UUID, article_id: UUID, filename: str | None) -> str:
    """The key of a server-side upload under ``{project}/{article}/``.

    Never derived from the filename beyond a sanitised extension (lowercase letters
    and digits, bounded, ``bin`` when absent): the last segment is a fresh uuid, so a
    hostile name (``%2e%2e/...``, slashes, ``?``, ``#``) cannot move the object out of
    the article's folder. The human filename belongs in ``original_filename``.
    """
    raw = filename.rsplit(".", 1)[-1] if filename and "." in filename else ""
    extension = _NON_ALNUM.sub("", raw.lower())[:_EXTENSION_MAX] or _EXTENSION_FALLBACK
    key = f"{project_id}/{article_id}/{uuid4().hex}.{extension}"
    assert is_plain_key(key)  # by construction; a failure here is a bug, not input
    return key
