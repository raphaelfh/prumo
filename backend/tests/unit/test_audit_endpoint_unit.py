"""The GET /projects/{id}/audit handler coroutine, called directly."""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import audit
from app.schemas.audit import AuditEntryRead, AuditPageRead

_handler = audit.get_audit.__wrapped__
_export_handler = audit.export_audit.__wrapped__


async def test_handler_returns_the_page(monkeypatch: pytest.MonkeyPatch) -> None:
    page = AuditPageRead(items=[], total=0, limit=20, offset=40)
    patched = AsyncMock(return_value=page)
    monkeypatch.setattr(audit.audit_service, "audit_page", patched)
    project_id, db = uuid4(), object()

    response = await _handler(
        request=SimpleNamespace(state=SimpleNamespace(trace_id="t-1")),
        project_id=project_id,
        db=db,
        limit=20,
        offset=40,
    )

    assert response.ok is True
    assert response.data == page
    patched.assert_awaited_once_with(db, project_id, limit=20, offset=40)


def _entry() -> AuditEntryRead:
    return AuditEntryRead(
        id=uuid4(),
        occurred_at=datetime(2026, 12, 1, tzinfo=UTC),
        source="agent",
        actor_name="Ana",
        via="Claude",
        action="propose_extraction",
        outcome="applied",
        error_code=None,
        target_label=None,
        provider=None,
        model=None,
        prompt_tokens=None,
        completion_tokens=None,
    )


@pytest.mark.parametrize(
    ("fmt", "media", "suffix"),
    [("csv", "text/csv; charset=utf-8", ".csv"), ("json", "application/octet-stream", ".json")],
)
async def test_export_handler_serves_an_attachment(
    monkeypatch: pytest.MonkeyPatch, fmt: str, media: str, suffix: str
) -> None:
    patched = AsyncMock(return_value=[_entry()])
    monkeypatch.setattr(audit.audit_service, "export_entries", patched)
    project_id, db = uuid4(), object()

    response = await _export_handler(
        request=SimpleNamespace(), project_id=project_id, db=db, file_format=fmt
    )

    assert response.media_type == media
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment") and disposition.endswith(f'{suffix}"')
    assert b"propose_extraction" in response.body
    patched.assert_awaited_once_with(db, project_id, cap=audit.AUDIT_EXPORT_CAP)
