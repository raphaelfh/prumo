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
from app.schemas.protocol import ProtocolDocument, ProtocolRead

#: The handler without ``@limiter.limit``'s wrapper, which refuses a non-starlette request.
_handler = pp.read_project_protocol.__wrapped__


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
        db=SimpleNamespace(commit=AsyncMock()),
    )
    monkeypatch.setattr(pp, "is_project_manager", ns.manager)
    monkeypatch.setattr(pp, "read_protocol", ns.read)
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
