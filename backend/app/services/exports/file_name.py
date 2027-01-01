"""Names for the files a person downloads."""

import re
import unicodedata
from datetime import UTC, datetime

_NOT_SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def file_name_part(name: str) -> str:
    """``name`` in characters every system takes; an accented letter keeps its letter."""
    plain = "".join(c for c in unicodedata.normalize("NFKD", name) if not unicodedata.combining(c))
    return _NOT_SAFE.sub("_", plain).strip("_")


def export_file_name(
    project_name: str, *parts: str, extension: str, generated_at: datetime | None = None
) -> str:
    """``{project}_{parts}_{YYYYMMDD-HHMMSS}.{extension}``, in UTC: the files of two
    projects, or of two days, are told apart in one folder."""
    at = (generated_at or datetime.now(UTC)).strftime("%Y%m%d-%H%M%S")
    return f"{'_'.join([file_name_part(project_name) or 'project', *parts, at])}.{extension}"
