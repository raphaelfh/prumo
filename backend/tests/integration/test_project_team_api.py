"""The team of a project: roles, removal, leaving, and invitations (migration 0125).

What must hold: a manager never learns whether an address has an account; only the person
whose confirmed email an invitation names may see or answer it; an invitation dies with its
sender's manager role, its date, a cancel or an answer; nobody leaves a project without a
manager; and the browser cannot write the table around these routes.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from httpx import AsyncClient, Response
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.main import app
from app.models.project_invitation import ProjectInvitation
from app.services import project_invitation_service, project_member_service
from app.utils.rate_limiter import limiter
from tests.integration.conftest import SEED
from tests.integration.helpers.committed_project import project_id, race, session_factory
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.rls_attempt import attempt
from tests.integration.helpers.screening_fixtures import add_member

__all__ = ["project_id", "session_factory"]

pytestmark = pytest.mark.asyncio

PID = SEED.primary_project
MANAGER = SEED.primary_profile
TEAM = f"/api/v1/projects/{PID}"
MINE = "/api/v1/invitations"


async def person(db: AsyncSession, email: str, *, confirmed: bool = True) -> UUID:
    """Somebody with an account and no project."""
    user_id = uuid4()
    await db.execute(
        text(
            "INSERT INTO auth.users (id, email, instance_id, aud, role, email_confirmed_at) "
            "VALUES (:id, :email, '00000000-0000-0000-0000-000000000000', 'authenticated', "
            "'authenticated', CASE WHEN :confirmed THEN now() END)"
        ),
        {"id": str(user_id), "email": email, "confirmed": confirmed},
    )
    await db.execute(
        text(
            "INSERT INTO public.profiles (id, email, full_name) VALUES (:id, :email, 'Dora') "
            "ON CONFLICT (id) DO UPDATE SET full_name = EXCLUDED.full_name"
        ),
        {"id": str(user_id), "email": email},
    )
    return user_id


class Team:
    """Requests as anybody, on the test's session."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def call(self, user: UUID, method: str, path: str, json: Any = None) -> Response:
        client: AsyncClient
        async with client_as(str(user), self.db) as client:
            return await client.request(method, path, json=json)

    async def invite(self, email: str, role: str = "reviewer", by: UUID = MANAGER) -> Response:
        return await self.call(by, "POST", f"{TEAM}/invitations", {"email": email, "role": role})

    async def listed(self, by: UUID = MANAGER) -> list[dict[str, Any]]:
        answer = await self.call(by, "GET", f"{TEAM}/invitations")
        assert answer.status_code == 200, answer.text
        return answer.json()["data"]

    async def mine(self, user: UUID) -> list[dict[str, Any]]:
        answer = await self.call(user, "GET", MINE)
        assert answer.status_code == 200, answer.text
        return answer.json()["data"]

    async def accept(self, user: UUID, invitation_id: str) -> Response:
        return await self.call(user, "POST", f"{MINE}/{invitation_id}/accept")

    async def role_of(self, user: UUID) -> str | None:
        return (
            await self.db.execute(
                text(
                    "SELECT role::text FROM public.project_members "
                    "WHERE project_id = :p AND user_id = :u"
                ),
                {"p": str(PID), "u": str(user)},
            )
        ).scalar_one_or_none()

    async def member_id(self, user: UUID) -> str:
        return str(
            (
                await self.db.execute(
                    text(
                        "SELECT id FROM public.project_members "
                        "WHERE project_id = :p AND user_id = :u"
                    ),
                    {"p": str(PID), "u": str(user)},
                )
            ).scalar_one()
        )


@pytest_asyncio.fixture
async def team(db_session: AsyncSession) -> AsyncGenerator[Team, None]:
    try:
        yield Team(db_session)
    finally:
        app.dependency_overrides.clear()


def code(answer: Response) -> tuple[int, str]:
    return answer.status_code, answer.json()["error"]["code"]


CLOSED = (409, "INVITATION_CLOSED")
NOT_FOUND = (404, "NOT_FOUND")

# =================== Inviting ===================


async def test_the_answer_is_the_same_with_and_without_an_account(team: Team) -> None:
    await person(team.db, "has@account.org")
    with_account = await team.invite("has@account.org")
    without = await team.invite("no@account.org")

    def shape(answer: Response) -> tuple[int, dict[str, Any]]:
        data = answer.json()["data"]
        return answer.status_code, {k: v for k, v in data.items() if k not in ("id", "email")}

    assert with_account.status_code == 201, with_account.text
    assert shape(with_account)[1]["status"] == "waiting"
    assert shape(with_account) == shape(without)


async def test_an_address_is_kept_once_in_lower_case_and_inviting_again_renews(team: Team) -> None:
    first = (await team.invite("  B.Dora@Uni.ORG ")).json()["data"]
    await team.db.execute(
        text("UPDATE public.project_invitations SET expires_at = now(), declined_at = now()")
    )
    assert [i["status"] for i in await team.listed()] == ["declined"]

    second = (await team.invite("b.dora@uni.org", "viewer")).json()["data"]

    assert first["email"] == "b.dora@uni.org"
    assert second["id"] == first["id"]
    assert [(i["role"], i["status"]) for i in await team.listed()] == [("viewer", "waiting")]


@pytest.mark.parametrize(
    "email",
    ["", "dora", "do ra@uni.org", "dora@uni", "dörte@uni.org", "<dora@uni.org>", "dora@uni.org,"],
)
async def test_a_broken_address_is_refused(team: Team, email: str) -> None:
    assert (await team.invite(email)).status_code == 422


async def test_a_present_member_cannot_be_invited(team: Team) -> None:
    dora = await person(team.db, "dora@uni.org")
    invitation = (await team.invite("dora@uni.org")).json()["data"]
    assert (await team.accept(dora, invitation["id"])).status_code == 200

    assert code(await team.invite("Dora@uni.org")) == (409, "ALREADY_MEMBER")


@pytest.mark.parametrize("role", ["reviewer", "viewer", "consensus", None])
async def test_only_a_manager_touches_the_team(team: Team, role: str | None) -> None:
    invitation = (await team.invite("dora@uni.org")).json()["data"]
    who = await add_member(team.db, PID, role) if role else SEED.outsider_profile
    member = await team.member_id(MANAGER)

    answers = [
        await team.invite("other@uni.org", by=who),
        await team.call(who, "GET", f"{TEAM}/invitations"),
        await team.call(who, "DELETE", f"{TEAM}/invitations/{invitation['id']}"),
        await team.call(who, "PATCH", f"{TEAM}/members/{member}", {"role": "viewer"}),
        await team.call(who, "DELETE", f"{TEAM}/members/{member}"),
    ]

    assert [a.status_code for a in answers] == [403] * 5
    assert await team.role_of(MANAGER) == "manager"
    assert [i["status"] for i in await team.listed()] == ["waiting"]


async def test_invitations_are_limited_per_manager_and_project(
    team: Team, monkeypatch: pytest.MonkeyPatch
) -> None:
    spent: list[tuple[str, ...]] = []

    def hit(_limit: object, *keys: str) -> bool:
        spent.append(keys)
        return False

    monkeypatch.setattr(project_invitation_service, "hit_shared", hit)
    assert code(await team.invite("dora@uni.org")) == (429, "RATE_LIMIT_EXCEEDED")
    assert spent == [("invitation", str(MANAGER), str(PID))]
    limiter.reset()


# =================== Answering ===================


async def test_the_person_sees_project_role_and_sender_and_joins(team: Team) -> None:
    dora = await person(team.db, "dora@uni.org")
    await team.invite("dora@uni.org", "consensus")

    [invitation] = await team.mine(dora)
    assert invitation["project_name"] == "Integration Test — Primary Project"
    assert invitation["role"] == "consensus"
    assert invitation["invited_by_name"] == "Integration Primary"
    assert "project_id" not in invitation

    for _ in range(2):  # a retry answers the same
        answer = await team.accept(dora, invitation["id"])
        assert answer.json()["data"] == {"project_id": str(PID)}
    assert await team.role_of(dora) == "consensus"
    assert await team.mine(dora) == []
    assert await team.listed() == []


async def test_an_account_made_after_the_invitation_finds_it(team: Team) -> None:
    await team.invite("later@uni.org")
    later = await person(team.db, "Later@uni.org")
    assert len(await team.mine(later)) == 1


async def test_an_unconfirmed_address_and_another_person_get_nothing(team: Team) -> None:
    invitation = (await team.invite("dora@uni.org")).json()["data"]
    unconfirmed = await person(team.db, "dora@uni.org", confirmed=False)

    for who in (unconfirmed, SEED.outsider_profile, MANAGER):
        assert await team.mine(who) == []
        assert code(await team.accept(who, invitation["id"])) == NOT_FOUND
        declined = await team.call(who, "POST", f"{MINE}/{invitation['id']}/decline")
        assert code(declined) == NOT_FOUND
    assert await team.role_of(unconfirmed) is None


async def _expire(team: Team, _invitation: str) -> None:
    await team.db.execute(text("UPDATE public.project_invitations SET expires_at = now()"))


async def _cancel(team: Team, invitation: str) -> None:
    for _ in range(2):
        answer = await team.call(MANAGER, "DELETE", f"{TEAM}/invitations/{invitation}")
        assert answer.status_code == 200, answer.text


async def _demote_sender(team: Team, _invitation: str) -> None:
    await add_member(team.db, PID, "manager")
    answer = await team.call(
        MANAGER,
        "PATCH",
        f"{TEAM}/members/{await team.member_id(MANAGER)}",
        {"role": "reviewer"},
    )
    assert answer.json()["data"]["role"] == "reviewer", answer.text


async def _remove_sender(team: Team, _invitation: str) -> None:
    other = await add_member(team.db, PID, "manager")
    member = await team.member_id(MANAGER)
    answer = await team.call(other, "DELETE", f"{TEAM}/members/{member}")
    assert answer.status_code == 200, answer.text


@pytest.mark.parametrize("end", [_expire, _cancel, _demote_sender, _remove_sender])
async def test_an_invitation_that_ended_lets_nobody_in(team: Team, end: Any) -> None:
    dora = await person(team.db, "dora@uni.org")
    invitation = (await team.invite("dora@uni.org")).json()["data"]
    await end(team, invitation["id"])

    assert await team.mine(dora) == []
    assert code(await team.accept(dora, invitation["id"])) == CLOSED
    assert await team.role_of(dora) is None


async def test_another_manager_renews_what_a_former_one_sent(team: Team) -> None:
    dora = await person(team.db, "dora@uni.org")
    await team.invite("dora@uni.org")
    other = await add_member(team.db, PID, "manager")
    member = await team.member_id(MANAGER)
    await team.call(other, "PATCH", f"{TEAM}/members/{member}", {"role": "viewer"})
    assert [i["status"] for i in await team.listed(other)] == ["inviter_left"]

    await team.invite("dora@uni.org", by=other)

    [invitation] = await team.mine(dora)
    assert (await team.accept(dora, invitation["id"])).status_code == 200


async def test_a_declined_invitation_shows_to_the_manager(team: Team) -> None:
    dora = await person(team.db, "dora@uni.org")
    invitation = (await team.invite("dora@uni.org")).json()["data"]
    for _ in range(2):
        answer = await team.call(dora, "POST", f"{MINE}/{invitation['id']}/decline")
        assert answer.status_code == 200, answer.text

    assert await team.mine(dora) == []
    assert [i["status"] for i in await team.listed()] == ["declined"]
    assert code(await team.accept(dora, invitation["id"])) == CLOSED


async def test_an_accepted_invitation_does_not_let_a_removed_person_back(team: Team) -> None:
    dora = await person(team.db, "dora@uni.org")
    invitation = (await team.invite("dora@uni.org")).json()["data"]
    await team.accept(dora, invitation["id"])
    cancelled = await team.call(MANAGER, "DELETE", f"{TEAM}/invitations/{invitation['id']}")
    assert code(cancelled) == CLOSED
    member = await team.member_id(dora)
    assert (await team.call(MANAGER, "DELETE", f"{TEAM}/members/{member}")).status_code == 200

    assert code(await team.accept(dora, invitation["id"])) == CLOSED
    declined = await team.call(dora, "POST", f"{MINE}/{invitation['id']}/decline")
    assert code(declined) == CLOSED
    assert await team.role_of(dora) is None


async def test_joining_never_changes_the_role_of_a_member(team: Team) -> None:
    dora = await person(team.db, "dora@uni.org")
    invitation = (await team.invite("dora@uni.org", "manager")).json()["data"]
    await project_member_service.join_project(team.db, PID, dora, role="viewer", added_by=MANAGER)
    assert (await team.accept(dora, invitation["id"])).status_code == 200
    assert await team.role_of(dora) == "viewer"


# =================== Members ===================


async def test_ids_of_another_project_are_not_found(team: Team) -> None:
    """A manager of one project cannot reach the rows of another by naming them."""
    await team.db.execute(
        text(
            "INSERT INTO public.project_members (project_id, user_id, role) "
            "VALUES (:p, :u, 'manager') ON CONFLICT (project_id, user_id) DO NOTHING"
        ),
        {"p": str(SEED.secondary_project), "u": str(SEED.outsider_profile)},
    )
    invitation = (await team.invite("dora@uni.org")).json()["data"]["id"]
    member = await team.member_id(SEED.reviewer_profile)
    theirs = f"/api/v1/projects/{SEED.secondary_project}"
    who = SEED.outsider_profile

    for answer in (
        await team.call(who, "DELETE", f"{theirs}/invitations/{invitation}"),
        await team.call(who, "PATCH", f"{theirs}/members/{member}", {"role": "manager"}),
        await team.call(who, "DELETE", f"{theirs}/members/{member}"),
        await team.call(who, "DELETE", f"{theirs}/members/{uuid4()}"),
    ):
        assert code(answer) == NOT_FOUND
    assert await team.role_of(SEED.reviewer_profile) == "reviewer"


async def test_a_member_leaves_and_an_outsider_cannot(team: Team) -> None:
    who = await add_member(team.db, PID, "viewer")
    assert (await team.call(who, "DELETE", f"{TEAM}/members/me")).status_code == 200
    assert await team.role_of(who) is None
    assert (await team.call(who, "DELETE", f"{TEAM}/members/me")).status_code == 403


@pytest.mark.parametrize("way", ["leave", "remove", "demote"])
async def test_the_last_manager_stays(team: Team, way: str) -> None:
    member = f"{TEAM}/members/{await team.member_id(MANAGER)}"
    answer = {
        "leave": lambda: team.call(MANAGER, "DELETE", f"{TEAM}/members/me"),
        "remove": lambda: team.call(MANAGER, "DELETE", member),
        "demote": lambda: team.call(MANAGER, "PATCH", member, {"role": "viewer"}),
    }[way]
    assert code(await answer()) == (409, "LAST_MANAGER")


# =================== What the browser may do itself ===================


@pytest.mark.parametrize(
    "sql",
    [
        "INSERT INTO public.project_members (project_id, user_id) VALUES (:p, :u)",
        "UPDATE public.project_members SET role = 'viewer' WHERE project_id = :p AND user_id = :u",
        "DELETE FROM public.project_members WHERE project_id = :p AND user_id = :u",
        "SELECT count(*) FROM public.project_invitations WHERE project_id = :p OR invited_by = :u",
    ],
)
async def test_a_manager_has_no_direct_way_to_the_team(db_session: AsyncSession, sql: str) -> None:
    outcome = await attempt(
        db_session, user_id=MANAGER, sql=sql, params={"p": str(PID), "u": str(MANAGER)}
    )
    assert outcome.error is not None
    assert "permission denied for table" in outcome.error


_CREATE = (
    "SELECT count(*) FROM (SELECT public.create_project_with_member("
    "'door', p_created_by => CAST(:owner AS uuid)) AS id) p WHERE p.id IS NOT NULL"
)


async def test_nobody_puts_a_project_into_somebody_elses_account(db_session: AsyncSession) -> None:
    """It would also give them a manager seat that they never accepted."""
    for_another = await attempt(
        db_session, user_id=MANAGER, sql=_CREATE, params={"owner": str(SEED.outsider_profile)}
    )
    assert for_another.error is not None
    assert "only for yourself" in for_another.error

    own = await attempt(db_session, user_id=MANAGER, sql=_CREATE, params={"owner": str(MANAGER)})
    assert (own.rows, own.error) == (1, None)


async def test_the_server_still_creates_a_project_for_a_person(db_session: AsyncSession) -> None:
    """Without a signed-in person (the service role, the seed) the owner is the one it names."""
    created = await db_session.execute(text(_CREATE), {"owner": str(SEED.outsider_profile)})
    assert created.scalar_one() == 1


async def test_only_members_read_the_team(db_session: AsyncSession) -> None:
    async def count(user: UUID) -> int:
        outcome = await attempt(
            db_session,
            user_id=user,
            sql="SELECT count(*) FROM public.get_project_members(:p)",
            params={"p": str(PID)},
        )
        assert outcome.error is None, outcome.error
        return outcome.rows

    assert await count(SEED.reviewer_profile) > 0
    assert await count(SEED.outsider_profile) == 0


async def test_the_lookup_of_an_account_by_email_is_gone(db_session: AsyncSession) -> None:
    gone = await db_session.execute(
        text("SELECT count(*) FROM pg_proc WHERE proname = 'find_user_id_by_email'")
    )
    assert gone.scalar_one() == 0


# =================== At the same time ===================


@pytest_asyncio.fixture
async def dora(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
) -> AsyncGenerator[UUID, None]:
    async with session_factory() as db:
        user_id = await person(db, f"{uuid4()}@race.org")
        await db.commit()
    yield user_id
    async with session_factory() as db:
        await db.execute(text("DELETE FROM auth.users WHERE id = :u"), {"u": str(user_id)})
        await db.execute(text("DELETE FROM public.profiles WHERE id = :u"), {"u": str(user_id)})
        await db.commit()


async def _race_setup(factory: async_sessionmaker[AsyncSession], pid: UUID, user_id: UUID) -> UUID:
    async with factory() as db:
        await project_member_service.join_project(
            db, pid, MANAGER, role="manager", added_by=MANAGER
        )
        email = (
            await db.execute(
                text("SELECT email FROM auth.users WHERE id = :u"), {"u": str(user_id)}
            )
        ).scalar_one()
        invitation = await project_invitation_service.invite(
            db, pid, email=email, role="reviewer", by=MANAGER
        )
        await db.commit()
        return invitation.id


async def _members(factory: async_sessionmaker[AsyncSession], pid: UUID) -> int:
    async with factory() as db:
        count = text("SELECT count(*) FROM public.project_members WHERE project_id = :p")
        return int((await db.execute(count, {"p": str(pid)})).scalar_one())


async def test_a_cancel_that_came_first_wins(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
    dora: UUID,
) -> None:
    invitation = await _race_setup(session_factory, project_id, dora)
    with pytest.raises(project_invitation_service.InvitationClosedError):
        await race(
            session_factory,
            lambda db: project_invitation_service.cancel(db, project_id, invitation),
            lambda db: project_invitation_service.accept(db, invitation, dora),
        )
    assert await _members(session_factory, project_id) == 1


async def test_two_accepts_make_one_member(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
    dora: UUID,
) -> None:
    invitation = await _race_setup(session_factory, project_id, dora)

    async def accept(db: AsyncSession) -> None:
        assert await project_invitation_service.accept(db, invitation, dora) == project_id

    await race(session_factory, accept, accept)
    assert await _members(session_factory, project_id) == 2


async def test_an_invite_that_waited_for_an_accept_leaves_no_second_invitation(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
    dora: UUID,
) -> None:
    """Else a person removed later could come back in with it, in the other role."""
    invitation = await _race_setup(session_factory, project_id, dora)
    async with session_factory() as db:
        find = text("SELECT email FROM auth.users WHERE id = :u")
        email = (await db.execute(find, {"u": str(dora)})).scalar_one()
    with pytest.raises(project_invitation_service.AlreadyMemberError):
        await race(
            session_factory,
            lambda db: project_invitation_service.accept(db, invitation, dora),
            lambda db: project_invitation_service.invite(
                db, project_id, email=email, role="manager", by=MANAGER
            ),
        )
    async with session_factory() as db:
        assert await project_invitation_service.project_invitations(db, project_id) == []
        assert await project_invitation_service.my_invitations(db, dora) == []


async def test_two_managers_who_leave_at_once_keep_one(
    session_factory: async_sessionmaker[AsyncSession],  # noqa: F811
    project_id: UUID,  # noqa: F811
    dora: UUID,
) -> None:
    async with session_factory() as db:
        for who in (MANAGER, dora):
            await project_member_service.join_project(
                db, project_id, who, role="manager", added_by=MANAGER
            )
        await db.commit()
    with pytest.raises(project_member_service.LastManagerError):
        await race(
            session_factory,
            lambda db: project_member_service.leave_project(db, project_id, dora),
            lambda db: project_member_service.leave_project(db, project_id, MANAGER),
        )
    assert await _members(session_factory, project_id) == 1


async def test_the_table_refuses_an_address_in_capitals(db_session: AsyncSession) -> None:
    db_session.add(
        ProjectInvitation(project_id=PID, email="Dora@uni.org", role="viewer", invited_by=MANAGER)
    )
    with pytest.raises(DBAPIError):
        await db_session.flush()
    await db_session.rollback()
