"""The drafts a person may start on the deployment's key in 24 hours."""

from __future__ import annotations

import asyncio
from collections.abc import AsyncGenerator
from datetime import datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.core.error_handler import AppError
from app.repositories.protocol_draft_repository import ProtocolDraftRepository
from app.repositories.protocol_draft_use_repository import ProtocolDraftUseRepository
from app.schemas.llm_target import LlmTarget
from app.services import project_delete_service, protocol_draft_uses
from app.services import protocol_draft_service as service
from app.services.protocol_draft_engine import DraftEngine
from app.worker import queue_health
from app.worker.queue_health import QueueUnavailableError
from tests.integration.conftest import SEED
from tests.integration.helpers.committed_project import session_factory  # noqa: F401 - fixture
from tests.integration.helpers.protocol_drafted import drafted
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

_CLAUDE = LlmTarget(provider="anthropic", model="claude-sonnet-5-6")
_COUNTED = DraftEngine(_CLAUDE, deployment_key=True)
_OWN = DraftEngine(_CLAUDE, deployment_key=False)
_USER = SEED.primary_profile
_OTHER = SEED.reviewer_profile
_DAY = timedelta(hours=24)

Sessions = async_sessionmaker[AsyncSession]


@pytest.fixture(autouse=True)
def _ready(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: True)
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 10)

    async def counted(*_args: Any, **_kwargs: Any) -> DraftEngine:
        return _COUNTED

    monkeypatch.setattr(service, "draft_engine", counted)


async def _start(
    db: AsyncSession,
    pid: UUID,
    *,
    user: UUID = _USER,
    engine: DraftEngine = _COUNTED,
    request_id: UUID | None = None,
) -> UUID | None:
    return await service.start_draft(
        db,
        pid,
        user_id=user,
        request_id=request_id or uuid4(),
        text="my words",
        engine=engine,
    )


async def _used(
    db: AsyncSession, count: int, *, age: timedelta, user: UUID = _USER, kind: str | None = None
) -> None:
    """``count`` uses, the oldest ``age`` ago and each next one a minute later. Without a
    ``kind``, the row the previous API writes."""
    column, value = (", kind", ", :kind") if kind else ("", "")
    await db.execute(
        text(
            f"INSERT INTO public.protocol_draft_uses (draft_id, user_id, created_at{column}) "
            "SELECT gen_random_uuid(), :u, clock_timestamp() - CAST(:age AS interval) "
            f"+ n * interval '1 minute'{value} "
            "FROM generate_series(0, CAST(:count AS int) - 1) AS n"
        ),
        {"u": str(user), "age": age, "count": count, **({"kind": kind} if kind else {})},
    )


async def _full_until(db: AsyncSession, kind: str, user: UUID = _USER) -> datetime | None:
    return await protocol_draft_uses.locked_full_until(db, user, kind=kind)


async def _kinds(db: AsyncSession, user: UUID = _USER) -> list[str]:
    rows = await db.execute(
        text("SELECT kind FROM public.protocol_draft_uses WHERE user_id = :u ORDER BY kind"),
        {"u": str(user)},
    )
    return list(rows.scalars())


async def _uses(db: AsyncSession, user: UUID = _USER) -> list[datetime]:
    rows = await db.execute(
        text(
            "SELECT created_at FROM public.protocol_draft_uses WHERE user_id = :u "
            "ORDER BY created_at"
        ),
        {"u": str(user)},
    )
    return list(rows.scalars())


async def _refusal(db: AsyncSession, pid: UUID) -> AppError:
    with pytest.raises(AppError) as refused:
        await _start(db, pid)
    assert (refused.value.code, refused.value.status_code) == ("PROTOCOL_DRAFT_LIMIT", 429)
    return refused.value


async def _drafts(db: AsyncSession, pid: UUID) -> int:
    count = await db.scalar(
        text("SELECT count(*) FROM public.protocol_drafts WHERE project_id = :p"), {"p": str(pid)}
    )
    assert isinstance(count, int)
    return count


async def test_the_tenth_starts_and_the_eleventh_is_refused(db_session: AsyncSession) -> None:
    await _used(db_session, 9, age=timedelta(hours=5))
    tenth, eleventh = await make_project(db_session), await make_project(db_session)

    assert await _start(db_session, tenth) is not None
    before = await _uses(db_session)
    error = await _refusal(db_session, eleventh)

    assert len(before) == 10
    assert await _uses(db_session) == before
    assert await _drafts(db_session, eleventh) == 0
    assert error.details == {"limit_until": (before[0] + _DAY).isoformat()}
    state = await service.draft_state(db_session, eleventh, user_id=_USER)
    assert (state.engine_problem, state.limit_until) == (
        "PROTOCOL_DRAFT_LIMIT",
        before[0] + _DAY,
    )


async def test_under_the_limit_the_state_says_nothing(db_session: AsyncSession) -> None:
    await _used(db_session, 9, age=timedelta(hours=5))
    pid = await make_project(db_session)

    state = await service.draft_state(db_session, pid, user_id=_USER)

    assert (state.engine_problem, state.limit_until) == (None, None)


async def test_after_the_limit_is_lowered_the_time_is_when_one_is_really_free(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _used(db_session, 11, age=timedelta(hours=5))
    monkeypatch.setattr(settings, "PROTOCOL_DRAFT_DAILY_LIMIT", 3)
    pid = await make_project(db_session)

    error = await _refusal(db_session, pid)

    third_newest = (await _uses(db_session))[-3]
    assert error.details == {"limit_until": (third_newest + _DAY).isoformat()}


@pytest.mark.parametrize(("seconds", "allowed"), [(5, True), (-5, False)])
async def test_a_use_counts_for_exactly_24_hours(
    db_session: AsyncSession, seconds: int, allowed: bool
) -> None:
    await _used(db_session, 10, age=_DAY + timedelta(seconds=seconds))
    pid = await make_project(db_session)

    if allowed:
        assert await _start(db_session, pid) is not None
        assert len(await _uses(db_session)) == 10  # the one that ran out is dropped
    else:
        await _refusal(db_session, pid)


async def test_the_limit_is_each_persons_over_all_projects(db_session: AsyncSession) -> None:
    for _ in range(10):
        assert await _start(db_session, await make_project(db_session)) is not None
    another = await make_project(db_session)

    await _refusal(db_session, another)
    assert await _start(db_session, another, user=_OTHER) is not None


async def test_a_start_drops_only_that_persons_old_uses(db_session: AsyncSession) -> None:
    await _used(db_session, 2, age=2 * _DAY)
    await _used(db_session, 2, age=2 * _DAY, user=_OTHER)

    await _start(db_session, await make_project(db_session))

    assert (len(await _uses(db_session)), len(await _uses(db_session, _OTHER))) == (1, 2)


async def test_deleting_the_project_gives_nothing_back(db_session: AsyncSession) -> None:
    await _used(db_session, 9, age=timedelta(hours=1))
    pid = await make_project(db_session)
    await _start(db_session, pid)

    await project_delete_service.delete_project_row(db_session, pid)

    await _refusal(db_session, await make_project(db_session))


async def test_a_draft_that_ran_counts_even_when_it_failed(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid)
    assert draft_id is not None
    await ProtocolDraftRepository(db_session).claim(draft_id, 300)
    await ProtocolDraftRepository(db_session).finish(
        pid, draft_id, outcome="failed", error_code="TIMEOUT", seen_version=0
    )

    await service.close_unqueued(db_session, pid, draft_id)

    assert len(await _uses(db_session)) == 1


async def test_a_draft_that_was_never_queued_gives_its_use_back(db_session: AsyncSession) -> None:
    pid, other = await make_project(db_session), await make_project(db_session)
    draft_id = await _start(db_session, pid)
    assert draft_id is not None

    await service.close_unqueued(db_session, other, draft_id)  # not that project's draft
    assert len(await _uses(db_session)) == 1
    await service.close_unqueued(db_session, pid, draft_id)

    assert await _uses(db_session) == []


async def test_a_draft_a_worker_took_keeps_its_use(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid)
    assert draft_id is not None
    await ProtocolDraftRepository(db_session).claim(draft_id, 300)

    await service.close_unqueued(db_session, pid, draft_id)

    assert len(await _uses(db_session)) == 1


async def test_the_same_request_again_takes_one_use(db_session: AsyncSession) -> None:
    await _used(db_session, 9, age=timedelta(hours=1))
    pid, request_id = await make_project(db_session), uuid4()

    draft_id = await _start(db_session, pid, request_id=request_id)
    assert draft_id is not None
    # At the limit, too: the same draft, to be queued again.
    assert await _start(db_session, pid, request_id=request_id) == draft_id

    assert len(await _uses(db_session)) == 10


async def test_a_start_that_is_refused_takes_no_use(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    pid = await make_project(db_session)
    await _start(db_session, pid)

    with pytest.raises(AppError, match="already running"):
        await _start(db_session, pid)
    monkeypatch.setattr(queue_health, "is_worker_alive", lambda: False)
    with pytest.raises(QueueUnavailableError):
        await _start(db_session, await make_project(db_session))

    assert len(await _uses(db_session)) == 1


async def test_an_own_key_has_no_limit(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    await _used(db_session, 10, age=timedelta(hours=1))
    before = await _uses(db_session)
    pid = await make_project(db_session)

    async def own(*_args: Any, **_kwargs: Any) -> DraftEngine:
        return _OWN

    monkeypatch.setattr(service, "draft_engine", own)

    assert await _start(db_session, pid, engine=_OWN) is not None
    assert await _uses(db_session) == before
    state = await service.draft_state(db_session, pid, user_id=_USER)
    assert (state.engine_problem, state.limit_until) == (None, None)


async def test_the_row_keeps_whose_key_was_promised(db_session: AsyncSession) -> None:
    kept = []
    for engine in (_COUNTED, _OWN):
        draft_id = await _start(db_session, await make_project(db_session), engine=engine)
        kept.append(
            await db_session.scalar(
                text("SELECT deployment_key FROM public.protocol_drafts WHERE id = :id"),
                {"id": str(draft_id)},
            )
        )

    assert kept == [True, False]


# =================== EACH KIND ITS OWN ===================


async def test_each_kind_counts_its_own(db_session: AsyncSession) -> None:
    await _used(db_session, 10, age=timedelta(hours=5), kind="draft")
    oldest = (await _uses(db_session))[0]
    await _used(db_session, 20, age=timedelta(hours=5), user=_OTHER, kind="question")

    assert await _full_until(db_session, "draft") == oldest + _DAY
    assert await _full_until(db_session, "question") is None
    assert await _full_until(db_session, "draft", _OTHER) is None
    assert await _full_until(db_session, "question", _OTHER) is not None
    pid = await make_project(db_session)
    assert await _start(db_session, pid, user=_OTHER) is not None


@pytest.mark.parametrize(("used", "full"), [(19, False), (20, True)])
async def test_question_uses_are_per_person(
    db_session: AsyncSession, used: int, full: bool
) -> None:
    await _used(db_session, used, age=timedelta(hours=5), kind="question")

    assert (await _full_until(db_session, "question") is not None) is full
    assert await _full_until(db_session, "question", _OTHER) is None


async def test_giving_the_draft_back_keeps_the_question_use(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    draft_id = await _start(db_session, pid)
    assert draft_id is not None
    await db_session.execute(
        text(
            "INSERT INTO public.protocol_draft_uses (draft_id, user_id, kind) "
            "VALUES (:d, :u, 'question')"
        ),
        {"d": str(draft_id), "u": str(_USER)},
    )
    assert await _kinds(db_session) == ["draft", "question"]

    await service.close_unqueued(db_session, pid, draft_id)

    assert await _kinds(db_session) == ["question"]


@pytest_asyncio.fixture
async def nineteen_questions(session_factory: Sessions) -> AsyncGenerator[None, None]:  # noqa: F811
    """Nineteen committed question uses; all gone at the end."""

    async def clear() -> None:
        async with session_factory() as db:
            await db.execute(
                text("DELETE FROM public.protocol_draft_uses WHERE user_id = :u"),
                {"u": str(_USER)},
            )
            await db.commit()

    await clear()
    async with session_factory() as db:
        await _used(db, 19, age=timedelta(hours=1), kind="question")
        await db.commit()
    try:
        yield
    finally:
        await clear()


@pytest.mark.usefixtures("nineteen_questions")
async def test_two_takers_of_the_last_question_use(
    session_factory: Sessions,  # noqa: F811
) -> None:
    async with session_factory() as a, session_factory() as b:
        assert await _full_until(a, "question") is None
        await ProtocolDraftUseRepository(a).add(_USER, uuid4(), kind="question")
        waiting = asyncio.create_task(_full_until(b, "question"))
        try:
            await asyncio.sleep(0.3)
            assert not waiting.done(), "the second taker did not wait for the first"
            await a.commit()
            assert await asyncio.wait_for(waiting, timeout=10) is not None
        finally:
            waiting.cancel()


# =================== TWO STARTS AT ONCE ===================


@pytest_asyncio.fixture
async def two_projects(
    session_factory: Sessions,  # noqa: F811
) -> AsyncGenerator[tuple[UUID, UUID], None]:
    """Committed projects, and nine committed uses; all gone at the end."""

    async def clear() -> None:
        async with session_factory() as db:
            await db.execute(
                text("DELETE FROM public.protocol_draft_uses WHERE user_id = :u"),
                {"u": str(_USER)},
            )
            await db.commit()

    await clear()
    async with session_factory() as db:
        await _used(db, 9, age=timedelta(hours=1))
        await db.commit()
    try:
        async with (
            throwaway_project(session_factory) as first,
            throwaway_project(session_factory) as second,
        ):
            yield first, second
    finally:
        await clear()


@pytest.mark.parametrize("ends", ["commit", "rollback"])
async def test_two_starts_at_once_never_pass_the_limit_together(
    session_factory: Sessions,  # noqa: F811
    two_projects: tuple[UUID, UUID],
    ends: str,
) -> None:
    """In two projects, so the project row does not order them: the person's lock does."""
    first, second = two_projects
    async with session_factory() as a, session_factory() as b:
        assert await _start(a, first) is not None
        waiting = asyncio.create_task(_start(b, second))
        try:
            await asyncio.sleep(0.3)
            assert not waiting.done(), "the second start did not wait for the first"
            await (a.commit() if ends == "commit" else a.rollback())
            if ends == "commit":
                with pytest.raises(AppError) as refused:
                    await asyncio.wait_for(waiting, timeout=10)
                assert refused.value.code == "PROTOCOL_DRAFT_LIMIT"
            else:
                assert await asyncio.wait_for(waiting, timeout=10) is not None
                await b.commit()
        finally:
            waiting.cancel()
    async with session_factory() as db:
        assert len(await _uses(db)) == 10


# =================== SUGGESTIONS ===================


async def _suggest(db: AsyncSession, pid: UUID, again: UUID, engine: DraftEngine) -> UUID | None:
    return await service.start_draft(
        db,
        pid,
        user_id=_USER,
        request_id=uuid4(),
        text="my words",
        engine=engine,
        kind="suggest",
        again=again,
    )


async def test_a_suggestion_takes_no_draft_use(db_session: AsyncSession) -> None:
    """Not at its start, and drafts used up do not stop it."""
    pid = await make_project(db_session)
    before = await drafted(db_session, pid)
    await _used(db_session, 10, age=timedelta(hours=5), kind="draft")

    assert await _suggest(db_session, pid, before, _COUNTED) is not None

    assert await _kinds(db_session) == ["draft"] * 10


async def test_the_21st_suggestion_is_refused_before_any_call(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    before = await drafted(db_session, pid)
    await _used(db_session, 20, age=timedelta(hours=5), kind="question")
    oldest, drafts = (await _uses(db_session))[0], await _drafts(db_session, pid)

    with pytest.raises(AppError) as refused:
        await _suggest(db_session, pid, before, _COUNTED)

    error = refused.value
    assert (error.code, error.status_code) == ("PROTOCOL_QUESTION_LIMIT", 429)
    assert error.details == {"limit_until": (oldest + _DAY).isoformat()}
    assert await _drafts(db_session, pid) == drafts
    assert await _kinds(db_session) == ["question"] * 20


async def test_own_key_is_never_refused_for_questions(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    before = await drafted(db_session, pid)
    await _used(db_session, 20, age=timedelta(hours=5), kind="question")

    assert await _suggest(db_session, pid, before, _OWN) is not None
