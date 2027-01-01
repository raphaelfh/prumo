"""Names for the files a person downloads."""

import re
import unicodedata

_NOT_SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def file_name_part(name: str) -> str:
    """``name`` in characters every system takes; an accented letter keeps its letter."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    return _NOT_SAFE.sub("_", plain).strip("_")
