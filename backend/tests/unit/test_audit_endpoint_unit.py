"""The GET /projects/{id}/audit handler coroutine, called directly."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import audit
from app.schemas.audit import AuditPageRead

_handler = audit.get_audit.__wrapped__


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
