"""The handlers of a project's team and its invitations, called directly.

The integration suite reaches them through httpx, which coverage does not attribute to them.
What is theirs: the service gets the ids of the path and the caller, the write is committed
before the answer, and the answer carries the trace id.
"""

from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from unittest.mock import AsyncMock, call
from uuid import uuid4

import pytest

from app.api.v1.endpoints import invitations, project_team
from app.schemas.project_team import InvitationCreate, InvitationRead, MemberRoleUpdate

PROJECT, ROW, CALLER = uuid4(), uuid4(), uuid4()
REQUEST = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))
INVITED = InvitationRead(
    id=ROW,
    email="ana@example.com",
    role="reviewer",
    status="waiting",
    expires_at=datetime(2027, 1, 15, tzinfo=UTC),
)

members = project_team.project_member_service
sent = project_team.project_invitation_service


@pytest.mark.parametrize(
    ("service", "name", "returns", "handler", "kwargs", "asked", "answer"),
    [
        pytest.param(
            members,
            "change_role",
            SimpleNamespace(id=ROW),
            project_team.change_member_role,
            {
                "project_id": PROJECT,
                "member_id": ROW,
                "body": MemberRoleUpdate(role="viewer"),
                "_manager": CALLER,
            },
            lambda db: call(db, PROJECT, ROW, "viewer"),
            {"id": ROW, "role": "viewer"},
            id="change a role",
        ),
        pytest.param(
            members,
            "leave_project",
            ROW,
            project_team.leave_project,
            {"project_id": PROJECT, "user_sub": CALLER},
            lambda db: call(db, PROJECT, CALLER),
            {"id": ROW},
            id="leave",
        ),
        pytest.param(
            members,
            "remove_member",
            None,
            project_team.remove_member,
            {"project_id": PROJECT, "member_id": ROW, "_manager": CALLER},
            lambda db: call(db, PROJECT, ROW),
            {"id": ROW},
            id="remove",
        ),
        pytest.param(
            sent,
            "invite",
            INVITED,
            project_team.invite,
            {
                "project_id": PROJECT,
                "body": InvitationCreate(email=" Ana@Example.com", role="reviewer"),
                "user_sub": CALLER,
            },
            lambda db: call(db, PROJECT, email="ana@example.com", role="reviewer", by=CALLER),
            INVITED.model_dump(),
            id="invite",
        ),
        pytest.param(
            sent,
            "cancel",
            None,
            project_team.cancel_invitation,
            {"project_id": PROJECT, "invitation_id": ROW, "_manager": CALLER},
            lambda db: call(db, PROJECT, ROW),
            {"id": ROW},
            id="cancel",
        ),
        pytest.param(
            sent,
            "accept",
            PROJECT,
            invitations.accept_invitation,
            {"invitation_id": ROW, "user_sub": CALLER},
            lambda db: call(db, ROW, CALLER),
            {"project_id": PROJECT},
            id="accept",
        ),
        pytest.param(
            sent,
            "decline",
            None,
            invitations.decline_invitation,
            {"invitation_id": ROW, "user_sub": CALLER},
            lambda db: call(db, ROW, CALLER),
            {"id": ROW},
            id="decline",
        ),
    ],
)
async def test_a_write_is_committed_then_answered(
    monkeypatch, service, name, returns, handler, kwargs, asked, answer
):
    db = AsyncMock()
    order: list[str] = []
    write = AsyncMock(side_effect=lambda *_a, **_k: order.append("write") or returns)
    db.commit.side_effect = lambda: order.append("commit")
    monkeypatch.setattr(service, name, write)

    response = await handler.__wrapped__(request=REQUEST, db=db, **kwargs)

    assert write.await_args == asked(db)
    assert order == ["write", "commit"]
    assert response.ok is True
    assert response.data.model_dump() == answer
    assert response.trace_id == "t-1"


@pytest.mark.parametrize(
    ("name", "handler", "kwargs", "scope"),
    [
        (
            "project_invitations",
            project_team.list_invitations,
            {"project_id": PROJECT, "_manager": CALLER},
            PROJECT,
        ),
        ("my_invitations", invitations.my_invitations, {"user_sub": CALLER}, CALLER),
    ],
)
async def test_a_list_is_read_in_its_scope(monkeypatch, name, handler, kwargs, scope):
    db = AsyncMock()
    read = AsyncMock(return_value=())
    monkeypatch.setattr(sent, name, read)

    response = await handler(request=REQUEST, db=db, **kwargs)

    read.assert_awaited_once_with(db, scope)
    db.commit.assert_not_awaited()
    assert response.data == []
    assert response.trace_id == "t-1"
