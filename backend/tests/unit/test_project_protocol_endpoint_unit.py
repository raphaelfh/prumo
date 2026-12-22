"""The GET /projects/{id}/protocol handler coroutine, called directly.

httpx ASGITransport registers no coverage for handler lines; the route end to
end is ``test_protocol_page_read``.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import project_protocol as pp
from app.schemas.protocol import (
    ProtocolClash,
    ProtocolDocument,
    ProtocolFieldsWrite,
    ProtocolRead,
    ProtocolRefusalCode,
    ProtocolSave,
)
from app.services.protocol_page_service import ProtocolConflictError

#: The handlers without ``@limiter.limit``'s wrapper, which refuses a non-starlette request.
_handler = pp.read_project_protocol.__wrapped__
_save_handler = pp.save_project_protocol.__wrapped__


def _page(can_edit: bool) -> ProtocolRead:
    return ProtocolRead(
        document=ProtocolDocument(),
        version=None,
        base_version=1,
        revision=0,
        can_edit=can_edit,
        is_empty=True,
        ai_fields=[],
        labels={},
        preview=None,
    )


@pytest.fixture
def collaborators(monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    ns = SimpleNamespace(
        manager=AsyncMock(return_value=True),
        read=AsyncMock(side_effect=lambda _db, _pid, *, can_edit: _page(can_edit)),
        save=AsyncMock(return_value=_page(True)),
        db=SimpleNamespace(commit=AsyncMock()),
    )
    monkeypatch.setattr(pp, "is_project_manager", ns.manager)
    monkeypatch.setattr(pp, "read_protocol", ns.read)
    monkeypatch.setattr(pp, "save_protocol", ns.save)
    return ns


@pytest.mark.asyncio
@pytest.mark.parametrize("is_manager", [True, False])
async def test_can_edit_follows_the_manager_role(
    collaborators: SimpleNamespace, is_manager: bool
) -> None:
    collaborators.manager.return_value = is_manager
    project_id, user = uuid4(), uuid4()
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t1"))

    response = await _handler(project_id, request, collaborators.db, user)

    collaborators.manager.assert_awaited_once_with(collaborators.db, project_id, user)
    collaborators.read.assert_awaited_once_with(collaborators.db, project_id, can_edit=is_manager)
    assert response.ok is True
    assert response.data.can_edit is is_manager
    assert response.trace_id == "t1"
    collaborators.db.commit.assert_not_awaited()


@pytest.mark.asyncio
async def test_a_save_passes_the_caller_and_commits_once(collaborators: SimpleNamespace) -> None:
    project_id, user = uuid4(), uuid4()
    body = ProtocolSave(
        base_version=3,
        fields=ProtocolFieldsWrite(review_title="A"),
        note="  first  ",
        keep=[ProtocolClash(key="review_title", current="X")],
    )
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t2"))

    response = await _save_handler(project_id, body, request, collaborators.db, user)

    collaborators.save.assert_awaited_once_with(
        collaborators.db,
        project_id,
        user_id=user,
        base_version=3,
        fields=body.fields,
        note=body.note,
        keep=body.keep,
    )
    collaborators.db.commit.assert_awaited_once()
    assert response.ok is True
    assert response.data == _page(True)
    assert response.trace_id == "t2"


@pytest.mark.asyncio
async def test_a_conflict_is_neither_committed_nor_swallowed(
    collaborators: SimpleNamespace,
) -> None:
    clash = ProtocolClash(key="review_title", current="A")
    collaborators.save.side_effect = ProtocolConflictError(
        code=ProtocolRefusalCode.FIELD_CLASH, base_version=2, clashes=[clash]
    )
    body = ProtocolSave(base_version=1, fields=ProtocolFieldsWrite(review_title="B"))
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t3"))

    with pytest.raises(ProtocolConflictError) as raised:
        await _save_handler(uuid4(), body, request, collaborators.db, uuid4())

    assert raised.value.status_code == 409
    assert raised.value.code == "FIELD_CLASH"
    assert raised.value.details == {
        "base_version": 2,
        "clashes": [{"key": "review_title", "current": "A"}],
    }
    collaborators.db.commit.assert_not_awaited()
