"""CSV and JSON serialization of audit entries (same model as the page read).

The entries are ``AuditEntryRead`` rows, so an export can carry no payload. CSV
cells that a spreadsheet would read as a formula (a profile or token name is
free text) are written with a leading apostrophe.
"""

from __future__ import annotations

import csv
import io
import json
from collections.abc import Sequence

from app.schemas.audit import AuditEntryRead
from app.services.exports.csv_cell import csv_cell

AUDIT_EXPORT_CAP = 50_000
_COLUMNS = list(AuditEntryRead.model_fields)


def to_csv(entries: Sequence[AuditEntryRead]) -> str:
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow(_COLUMNS)
    for entry in entries:
        dumped = entry.model_dump(mode="json")
        writer.writerow([csv_cell(dumped[c]) for c in _COLUMNS])
    return out.getvalue()


def to_json(entries: Sequence[AuditEntryRead]) -> str:
    return json.dumps([e.model_dump(mode="json") for e in entries], indent=2)
