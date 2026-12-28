"""One person's own order of the title/abstract records: when it is asked for, what it learns
from, the mark it leaves on an answer, the places and the switch, and that nothing of a colleague enters it. On real
Postgres.

``ScreeningOrderService`` is called directly, the routes over HTTP; the last tests run the
Celery task itself, on a committed project.
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import AsyncIterator, Awaitable, Callable, Sequence
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import delete, insert, select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, async_sessionmaker

from app.main import app
from app.models.article import Article
from app.models.screening import FULL_TEXT, ScreeningDecision, ScreeningOrder
from app.repositories import screening_order_repository
from app.repositories.screening_order_repository import ScreeningOrderRepository
from app.services import screening_order_service
from app.services.screening_order_service import ScreeningOrderService
from app.services.screening_sorting import AGAIN_EVERY, MIN_EACH, SORTING_VERSION
from app.worker import queue_health
from app.worker.celery_app import celery_app
from app.worker.tasks import screening_order_tasks
from tests.integration.conftest import SEED
from tests.integration.helpers.outdated_statistics import outdated_statistics, rereads
from tests.integration.helpers.screening_ai_fixtures import request
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    queue_order,
    remove_duplicate,
    set_policy,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

ME = SEED.primary_profile
START = datetime(2026, 1, 1, tzinfo=UTC)
Factory = async_sessionmaker[AsyncSession]


class Records:
    """A project's records, each with its article, and answers dated one minute apart."""

    def __init__(self, db: AsyncSession, project_id: UUID) -> None:
        self.db = db
        self.project_id = project_id
        self.articles: dict[UUID, UUID] = {}
        self.minute = 0

    async def add(self, count: int, title: str = "A record") -> list[UUID]:
        """The new records' assignment ids."""
        articles = [
            await make_screening_article(self.db, self.project_id, title=title)
            for _ in range(count)
        ]
        ids = await enroll_articles(self.db, self.project_id, articles, by=ME)
        self.articles |= dict(zip(ids, articles, strict=True))
        return ids

    async def answer(
        self, assignment_ids: Sequence[UUID], decision: str, *, by: UUID = ME
    ) -> list[UUID]:
        """The decision ids."""
        made = []
        for assignment_id in assignment_ids:
            self.minute += 1
            at = START + timedelta(minutes=self.minute)
            made.append(await add_decision(self.db, assignment_id, by, decision, created_at=at))
        return made

    async def answered(self, count: int, decision: str) -> list[UUID]:
        """New records with my answer; their assignment ids."""
        ids = await self.add(count)
        await self.answer(ids, decision)
        return ids

    async def ask(self, *, by: UUID = ME) -> bool:
        return await ScreeningOrderService(self.db).ask_if_due(self.project_id, by)

    async def learn(self, *, by: UUID = ME) -> None:
        await ScreeningOrderService(self.db).learn(self.project_id, by)

    async def row(self, *, by: UUID = ME) -> ScreeningOrder | None:
        return await _row(self.db, self.project_id, by)

    async def first_order(self) -> None:
        await self.answered(MIN_EACH, "include")
        await self.answered(MIN_EACH, "exclude")
        assert await self.ask()
        await self.learn()


async def _row(db: AsyncSession, project_id: UUID, person_id: UUID) -> ScreeningOrder | None:
    stmt = (
        select(ScreeningOrder)
        .where(ScreeningOrder.project_id == project_id, ScreeningOrder.person_id == person_id)
        .execution_options(populate_existing=True)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def _set(db: AsyncSession, project_id: UUID, **values: Any) -> None:
    await db.execute(
        update(ScreeningOrder).where(ScreeningOrder.project_id == project_id).values(**values)
    )


@pytest.fixture
async def records(db_session: AsyncSession) -> Records:
    return Records(db_session, await make_project(db_session))


# --- Due ---------------------------------------------------------------------


async def test_the_fifth_kept_beside_five_excluded_asks_once(records: Records) -> None:
    await records.answered(5, "exclude")
    await records.answered(4, "include")
    assert not await records.ask()
    assert await records.row() is None

    await records.answered(1, "include")
    assert await records.ask()
    row = await records.row()
    assert row is not None
    assert row.requested_at is not None
    assert row.learned_at is None
    assert not await records.ask(), "already on its way"


async def test_twenty_five_newer_answers_ask_again_at_once(records: Records) -> None:
    """The saved order ended the request, so its age plays no part."""
    await records.first_order()
    assert not await records.ask()

    await records.answered(24, "exclude")
    assert not await records.ask()

    await records.answered(1, "exclude")
    assert await records.ask()


async def test_before_the_twenty_fifth_no_answers_are_read(
    records: Records, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The check runs in the request of every answer, and a person may have 20,000."""
    # Someone with no row in any other project: those count in the first look.
    person = await add_member(records.db, records.project_id, "reviewer")
    await records.answer(await records.add(MIN_EACH), "include", by=person)
    await records.answer(await records.add(MIN_EACH), "exclude", by=person)
    assert await records.ask(by=person)
    await records.learn(by=person)
    *newer, last = await records.add(AGAIN_EVERY)
    await records.answer(newer, "exclude", by=person)
    read = AsyncMock(side_effect=AssertionError("read every answer"))
    monkeypatch.setattr(ScreeningOrderRepository, "my_answers", read)

    assert not await records.ask(by=person)

    await records.answer([last], "exclude", by=person)
    with pytest.raises(AssertionError, match="read every answer"):
        await records.ask(by=person)


async def test_maybe_counts_as_kept(records: Records) -> None:
    await records.answered(5, "maybe")
    await records.answered(5, "exclude")

    assert await records.ask()


async def test_a_withdrawn_answer_and_a_ruling_do_not_count(records: Records) -> None:
    await records.answered(4, "include")
    await records.answered(5, "exclude")
    [undone, ruled] = await records.add(2)
    [answer] = await records.answer([undone], "include")
    await withdraw_decision(records.db, undone, ME, answer)
    await add_ruling(records.db, ruled, ME, "include")

    assert not await records.ask()


async def test_a_changed_answer_counts_once_as_what_it_is_now(records: Records) -> None:
    kept = await records.answered(5, "include")
    await records.answered(4, "exclude")
    await records.answer(kept[:1], "exclude")
    assert not await records.ask(), "4 kept and 5 excluded"

    await records.answered(1, "include")
    assert await records.ask()
    await records.learn()
    row = await records.row()
    assert row is not None
    assert row.learned_from == 10


async def test_answers_on_records_removed_since_do_not_count(records: Records) -> None:
    await records.first_order()
    [keeper] = await records.add(1)
    newer = await records.answered(AGAIN_EVERY, "exclude")
    await remove_duplicate(
        records.db, records.project_id, records.articles[newer[0]], records.articles[keeper]
    )

    assert not await records.ask()


async def test_my_answers_at_full_text_or_in_another_project_do_not_count(
    records: Records,
) -> None:
    kept = await records.answered(4, "include")
    await records.answered(5, "exclude")
    reports = await enroll_articles(
        records.db,
        records.project_id,
        [records.articles[i] for i in kept],
        by=ME,
        phase=FULL_TEXT,
    )
    await records.answer(reports, "include")
    elsewhere = Records(records.db, await make_project(records.db))
    await elsewhere.answered(MIN_EACH, "include")

    assert not await records.ask()
    await records.answered(1, "include")
    assert await records.ask()
    await records.learn()

    row = await records.row()
    assert row is not None and row.assignment_ids is not None
    assert row.learned_from == 10
    assert set(row.assignment_ids) == set(records.articles), "title/abstract records of here only"


async def test_a_learning_writes_the_one_row_it_is_for(records: Records) -> None:
    """Not a colleague's in the same project, nor mine in another project."""
    colleague = await add_member(records.db, records.project_id, "reviewer")
    elsewhere = Records(records.db, await make_project(records.db))
    others: list[tuple[Records, UUID]] = [(records, colleague), (elsewhere, ME)]
    for place, person in others:
        await place.answer(await place.add(MIN_EACH), "include", by=person)
        await place.answer(await place.add(MIN_EACH), "exclude", by=person)
        assert await place.ask(by=person)

    await records.first_order()  # saves
    await records.answered(1, "include")
    await _set(records.db, records.project_id, is_on=False)
    await records.learn()  # ends the request without saving

    for place, person in others:
        row = await place.row(by=person)
        assert row is not None
        assert row.assignment_ids is None
        assert row.requested_at is not None


async def test_off_asks_for_nothing(records: Records) -> None:
    await records.first_order()
    await _set(records.db, records.project_id, is_on=False)
    await records.answered(AGAIN_EVERY, "exclude")

    assert not await records.ask()


async def test_a_colleagues_answers_and_check_do_not_touch_my_row(records: Records) -> None:
    colleague = await add_member(records.db, records.project_id, "reviewer")
    await records.answered(5, "include")
    theirs = await records.add(10)
    await records.answer(theirs[:5], "include", by=colleague)
    await records.answer(theirs[5:], "exclude", by=colleague)

    assert not await records.ask()
    assert await records.ask(by=colleague)
    assert await records.row() is None


# --- Learning ----------------------------------------------------------------


@pytest.mark.parametrize("chunk", [1000, 5])
async def test_the_order_is_learned_from_my_answers_and_covers_every_record(
    records: Records, monkeypatch: pytest.MonkeyPatch, chunk: int
) -> None:
    """However many records are read at a time."""
    monkeypatch.setattr(screening_order_repository, "_CHUNK", chunk)
    likely = await records.add(8, "Sepsis prediction")
    unlikely = await records.add(8, "Mice")
    plain = await records.add(8, "Something else")
    await records.answer(likely[:5], "include")
    await records.answer(unlikely[:5], "exclude")
    assert await records.ask()

    await records.learn()

    row = await records.row()
    assert row is not None
    assert row.assignment_ids == [
        *queue_order(likely),
        *queue_order(plain),
        *queue_order(unlikely),
    ]
    assert (row.learned_from, row.version) == (10, SORTING_VERSION)
    assert row.learned_through == START + timedelta(minutes=records.minute)
    assert row.learned_at is not None
    assert row.requested_at is None


async def test_abstract_keywords_and_mesh_terms_teach_too(records: Records) -> None:
    # The first in the queue says nothing: a record whose field is not read would stand after it.
    silent, *told = queue_order(await records.add(4))
    fields: list[dict[str, Any]] = [
        {"abstract": "sepsis"},
        {"keywords": ["sepsis"]},
        {"mesh_terms": ["Sepsis"]},
    ]
    for assignment_id, values in zip(told, fields, strict=True):
        article_id = records.articles[assignment_id]
        await records.db.execute(update(Article).where(Article.id == article_id).values(**values))
    kept = await records.add(5, "Sepsis")
    await records.answer(kept, "include")
    await records.answer(await records.add(5, "Mice"), "exclude")

    assert await records.ask()
    await records.learn()

    row = await records.row()
    assert row is not None and row.assignment_ids is not None
    assert row.assignment_ids[:9] == [*queue_order([*kept, *told]), silent]


async def test_undo_before_the_task_saves_nothing_and_ends_the_request(records: Records) -> None:
    kept = await records.add(5)
    answers = await records.answer(kept, "include")
    await records.answered(5, "exclude")
    assert await records.ask()
    await withdraw_decision(records.db, kept[4], ME, answers[4])

    await records.learn()

    row = await records.row()
    assert row is not None
    assert (row.assignment_ids, row.requested_at) == (None, None)


async def test_undo_after_the_first_order_keeps_it(records: Records) -> None:
    kept = await records.add(5)
    answers = await records.answer(kept, "include")
    await records.answered(5, "exclude")
    assert await records.ask()
    await records.learn()
    await withdraw_decision(records.db, kept[0], ME, answers[0])

    await records.learn()

    row = await records.row()
    assert row is not None
    assert row.learned_from == 10


async def test_under_five_again_keeps_the_order_whatever_is_newer(records: Records) -> None:
    """Nothing kept teaches nothing: a new list would be the starting order, stored as sorted."""
    kept = await records.add(5, "Sepsis")
    answers = await records.answer(kept, "include")
    unlikely = await records.add(5, "Mice")
    await records.answer(unlikely, "exclude")
    assert await records.ask()
    await records.learn()
    first = await records.row()
    assert first is not None and first.assignment_ids
    stored = list(first.assignment_ids)
    for assignment_id, answer in zip(kept, answers, strict=True):
        await withdraw_decision(records.db, assignment_id, ME, answer)
    await records.answered(AGAIN_EVERY, "exclude")

    assert not await records.ask()
    await records.learn()

    row = await records.row()
    assert row is not None
    assert (row.assignment_ids, row.learned_from) == (stored, 10)

    await records.answered(MIN_EACH, "include")
    assert await records.ask()


async def test_an_older_task_does_not_replace_a_newer_order(records: Records) -> None:
    await records.first_order()
    newer = await records.row()
    assert newer is not None and newer.assignment_ids and newer.learned_through
    stored = list(newer.assignment_ids)

    saved = await ScreeningOrderRepository(records.db).save(
        project_id=records.project_id,
        person_id=ME,
        assignment_ids=stored[::-1],
        learned_through=newer.learned_through - timedelta(seconds=1),
        learned_from=9,
        version=SORTING_VERSION,
    )

    assert not saved
    row = await records.row()
    assert row is not None
    assert (row.assignment_ids, row.learned_from) == (stored, 10)


async def test_turned_off_before_the_task_runs_learns_nothing(records: Records) -> None:
    await records.answered(5, "include")
    await records.answered(5, "exclude")
    assert await records.ask()
    await _set(records.db, records.project_id, is_on=False)

    await records.learn()

    row = await records.row()
    assert row is not None
    assert (row.assignment_ids, row.requested_at) == (None, None)


async def test_the_order_is_the_same_whatever_a_colleague_answered(records: Records) -> None:
    colleague = await add_member(records.db, records.project_id, "reviewer")
    likely = await records.add(8, "Sepsis prediction")
    unlikely = await records.add(8, "Mice")
    plain = await records.add(8, "Something else")
    await records.answer(likely[:5], "include")
    await records.answer(unlikely[:5], "exclude")

    async def learned_afresh() -> list[UUID]:
        await records.db.execute(
            delete(ScreeningOrder).where(ScreeningOrder.project_id == records.project_id)
        )
        assert await records.ask()
        await records.learn()
        row = await records.row()
        assert row is not None and row.assignment_ids is not None
        return list(row.assignment_ids)

    without = await learned_afresh()
    everything = [*likely, *unlikely, *plain]
    await records.answer(everything[::2], "include", by=colleague)
    await records.answer(everything[1::2], "exclude", by=colleague)
    beside = await learned_afresh()
    await records.answer(everything[::2], "exclude", by=colleague)
    await records.answer(everything[1::2], "include", by=colleague)
    # What a colleague did may take a record away; the others keep their order.
    await remove_duplicate(
        records.db, records.project_id, records.articles[plain[0]], records.articles[plain[1]]
    )
    opposite = await learned_afresh()

    live_in_all = set(without) & set(beside) & set(opposite)
    assert live_in_all == set(everything) - {plain[0]}
    orders = [[i for i in order if i in live_in_all] for order in (without, beside, opposite)]
    assert orders[0] == orders[1] == orders[2]


# --- Asking, committing, kicking ----------------------------------------------


@pytest.fixture
def order(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    calls: list[str] = []

    async def ask(_self: ScreeningOrderService, _project_id: UUID, _person_id: UUID) -> bool:
        calls.append("ask")
        return True

    monkeypatch.setattr(ScreeningOrderService, "ask_if_due", ask)
    monkeypatch.setattr(
        screening_order_tasks.sort_records_task,
        "apply_async",
        MagicMock(side_effect=lambda **_: calls.append("kick")),
    )
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    return calls


def _db(order: list[str]) -> MagicMock:
    return MagicMock(
        commit=AsyncMock(side_effect=lambda: order.append("commit")),
        rollback=AsyncMock(side_effect=lambda: order.append("rollback")),
    )


PROJECT = SEED.primary_project


async def test_the_kick_follows_the_commit(order: list[str]) -> None:
    await screening_order_tasks.sort_if_due(_db(order), PROJECT, ME)

    assert order == ["ask", "commit", "kick"]
    screening_order_tasks.sort_records_task.apply_async.assert_called_once_with(
        args=(str(PROJECT), str(ME)), retry=False
    )


async def test_not_due_does_not_kick(order: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ScreeningOrderService, "ask_if_due", AsyncMock(return_value=False))

    await screening_order_tasks.sort_if_due(_db(order), PROJECT, ME)

    assert order == ["commit"]


async def test_a_check_that_raises_is_rolled_back_and_swallowed(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(ScreeningOrderService, "ask_if_due", AsyncMock(side_effect=RuntimeError))

    await screening_order_tasks.sort_if_due(_db(order), PROJECT, ME)

    assert order == ["rollback"]


async def test_a_dead_connection_is_swallowed_too(order: list[str]) -> None:
    db = MagicMock(
        commit=AsyncMock(side_effect=RuntimeError("db went away")),
        rollback=AsyncMock(side_effect=RuntimeError("still away")),
    )

    await screening_order_tasks.sort_if_due(db, PROJECT, ME)

    assert order == ["ask"]


@pytest.mark.parametrize("away", ["no answer", "refused"])
async def test_a_broker_that_is_away_raises_nothing(
    order: list[str], monkeypatch: pytest.MonkeyPatch, away: str
) -> None:
    if away == "no answer":
        monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)
    else:
        monkeypatch.setattr(
            screening_order_tasks.sort_records_task,
            "apply_async",
            MagicMock(side_effect=OSError("no broker")),
        )

    await screening_order_tasks.sort_if_due(_db(order), PROJECT, ME)

    assert order == ["ask", "commit"]


async def test_the_publish_runs_outside_the_event_loop(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    threads: list[int] = []

    def probe() -> bool:
        threads.append(threading.get_ident())
        return True

    monkeypatch.setattr(queue_health, "is_queue_available", probe)
    monkeypatch.setattr(
        screening_order_tasks.sort_records_task,
        "apply_async",
        MagicMock(side_effect=lambda **_: threads.append(threading.get_ident())),
    )

    await screening_order_tasks.sort_if_due(_db(order), PROJECT, ME)

    assert len(threads) == 2
    assert threading.get_ident() not in threads


async def test_a_broker_that_stalls_after_the_probe_does_not_hold_the_answer(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    """A publish has no time limit of its own: it can wait for minutes."""
    broker_answers = threading.Event()
    monkeypatch.setattr(screening_order_tasks, "_KICK_SECONDS", 0.05, raising=False)
    monkeypatch.setattr(
        screening_order_tasks.sort_records_task,
        "apply_async",
        MagicMock(side_effect=lambda **_: broker_answers.wait(10)),
    )
    try:
        async with asyncio.timeout(5):
            await screening_order_tasks.sort_if_due(_db(order), PROJECT, ME)
    finally:
        broker_answers.set()

    assert order == ["ask", "commit"]


async def test_no_thread_for_the_kick_raises_nothing(
    order: list[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    no_thread = AsyncMock(side_effect=RuntimeError("can't start new thread"))
    monkeypatch.setattr(asyncio, "to_thread", no_thread)

    await screening_order_tasks.sort_if_due(_db(order), PROJECT, ME)

    no_thread.assert_awaited_once()
    assert order == ["ask", "commit"]


def test_the_task_has_its_own_rate_and_is_never_retried() -> None:
    task = screening_order_tasks.sort_records_task
    assert (task.max_retries, task.time_limit, task.rate_limit) == (0, 120, "60/m")
    assert celery_app.amqp.router.route({}, task.name)["queue"].name == "imports"


# --- The mark on the answer ------------------------------------------------------


@pytest.fixture
def kicks(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    """What the routes would have sent to the queue."""
    kick = MagicMock()
    monkeypatch.setattr(screening_order_tasks, "kick_sorting", kick)
    return kick


async def _post(
    db: AsyncSession, assignment_id: UUID, decision: str = "include", *, by: UUID = ME, **body: Any
) -> dict[str, Any]:
    path = f"/api/v1/screening/assignments/{assignment_id}/decisions"
    response = await request(db, by, "POST", path, {"decision": decision, **body})
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


async def _marks(db: AsyncSession, assignment_id: UUID, *, by: UUID = ME) -> list[int | None]:
    """``sorting_version`` of the person's answers on the record, oldest first."""
    stmt = (
        select(ScreeningDecision.sorting_version)
        .where(
            ScreeningDecision.assignment_id == assignment_id,
            ScreeningDecision.reviewer_id == by,
            ScreeningDecision.decision != "withdrawn",
        )
        .order_by(ScreeningDecision.created_at, ScreeningDecision.id)
    )
    return list((await db.execute(stmt)).scalars())


@pytest.mark.usefixtures("kicks")
async def test_without_a_stored_order_no_answer_came_from_one(records: Records) -> None:
    said, silent = await records.add(2)
    await _post(records.db, said, from_sorted_list=True)
    await _post(records.db, silent)

    assert await _marks(records.db, said) == [0]
    assert await _marks(records.db, silent) == [0]


@pytest.mark.usefixtures("kicks")
async def test_the_mark_is_the_version_of_my_own_order_on_or_off(records: Records) -> None:
    await records.first_order()
    await _set(records.db, records.project_id, version=7)
    colleague = await add_member(records.db, records.project_id, "reviewer")
    marked, silent, off, theirs = await records.add(4)

    await _post(records.db, marked, from_sorted_list=True)
    await _post(records.db, silent)
    await _post(records.db, theirs, by=colleague, from_sorted_list=True)
    await _set(records.db, records.project_id, is_on=False)
    await _post(records.db, off, from_sorted_list=True)

    assert await _marks(records.db, marked) == [7]
    assert await _marks(records.db, silent) == [0]
    assert await _marks(records.db, off) == [7], "it was on screen when sorting was turned off"
    assert await _marks(records.db, theirs, by=colleague) == [0], "they have no order"


async def test_full_text_has_no_mark_and_asks_for_nothing(
    records: Records, kicks: MagicMock
) -> None:
    await set_policy(
        records.db, records.project_id, title_abstract="one_person", full_text="one_person"
    )
    await records.first_order()
    [record] = await records.answered(1, "include")
    [report] = await enroll_articles(
        records.db, records.project_id, [records.articles[record]], by=ME, phase=FULL_TEXT
    )
    await records.answered(AGAIN_EVERY, "exclude")

    await _post(records.db, report, from_sorted_list=True)

    assert await _marks(records.db, report) == [None]
    kicks.assert_not_called()


@pytest.mark.usefixtures("kicks")
async def test_only_the_first_answer_says_how_the_record_came(records: Records) -> None:
    await records.first_order()
    from_sorted, from_random, before = await records.add(3)

    given = await _post(records.db, from_sorted, from_sorted_list=True)
    undo = {"phase": "title_abstract", "decision_id": given["my_decision"]["id"]}
    path = f"/api/v1/projects/{records.project_id}/screening/undo"
    undone = await request(records.db, ME, "POST", path, undo)
    assert undone.status_code == 200, undone.text
    await _post(records.db, from_sorted, "exclude")
    await _post(records.db, from_random)
    await _post(records.db, from_random, "exclude", from_sorted_list=True)
    await records.answer([before], "include")
    await _post(records.db, before, "exclude", from_sorted_list=True)

    assert await _marks(records.db, from_sorted) == [SORTING_VERSION] * 2
    assert await _marks(records.db, from_random) == [0, 0]
    assert await _marks(records.db, before) == [None, None], "given before orders were recorded"


@pytest.mark.usefixtures("kicks")
async def test_a_later_answer_without_a_mark_does_not_hide_the_first(records: Records) -> None:
    """While a new version starts, an older process may store the answer in between."""
    await records.first_order()
    [record] = await records.add(1)

    await _post(records.db, record, from_sorted_list=True)
    now = datetime.now(UTC) + timedelta(seconds=1)
    await add_decision(records.db, record, ME, "exclude", created_at=now)
    await _post(records.db, record, "maybe")

    marks = await _marks(records.db, record)
    assert sorted(marks, key=str) == [SORTING_VERSION, SORTING_VERSION, None]


@pytest.mark.usefixtures("kicks")
async def test_the_first_answer_is_my_own_and_not_a_colleagues(records: Records) -> None:
    await set_policy(records.db, records.project_id, title_abstract="two_people")
    colleague = await add_member(records.db, records.project_id, "reviewer")
    await records.first_order()
    [record] = await records.add(1)

    await _post(records.db, record, by=colleague)
    await _post(records.db, record, from_sorted_list=True)

    assert await _marks(records.db, record) == [SORTING_VERSION]


@pytest.mark.usefixtures("kicks")
async def test_the_same_answer_twice_stores_one_row_whatever_the_mark(records: Records) -> None:
    await records.first_order()
    [record] = await records.add(1)

    await _post(records.db, record)
    await _post(records.db, record, from_sorted_list=True)

    assert await _marks(records.db, record) == [0]


def test_no_response_has_the_mark() -> None:
    assert "sorting_version" not in str(app.openapi())


async def test_the_answer_that_makes_it_due_kicks_once(records: Records, kicks: MagicMock) -> None:
    await records.answered(5, "exclude")
    await records.answered(4, "include")
    last, after = await records.add(2)

    await _post(records.db, last)
    await _post(records.db, after)

    kicks.assert_called_once_with(records.project_id, ME)


# --- The personal place and the switch --------------------------------------------


async def _call(
    db: AsyncSession, method: str, project_id: UUID, path: str, *, by: UUID = ME, **body: Any
) -> dict[str, Any]:
    url = f"/api/v1/projects/{project_id}/screening/{path}"
    response = await request(db, by, method, url, body or None)
    assert response.status_code == 200, response.text
    data: dict[str, Any] = response.json()["data"]
    return data


async def _listed(records: Records, *, by: UUID = ME) -> dict[str, Any]:
    path = "records?phase=title_abstract"
    return await _call(records.db, "GET", records.project_id, path, by=by)


def _places(listed: dict[str, Any]) -> dict[UUID, int | None]:
    return {UUID(row["assignment_id"]): row["my_place"] for row in listed["rows"]}


async def _sorting(records: Records, *, by: UUID = ME) -> dict[str, Any]:
    return await _call(records.db, "GET", records.project_id, "order", by=by)


async def _switch(records: Records, is_on: bool, *, by: UUID = ME) -> dict[str, Any]:
    return await _call(records.db, "PUT", records.project_id, "order", by=by, is_on=is_on)


async def test_each_row_has_my_place_and_nothing_else_moves(records: Records) -> None:
    likely = await records.add(6, "Sepsis prediction")
    unlikely = await records.add(6, "Mice")
    await records.answer(likely[:5], "include")
    await records.answer(unlikely[:5], "exclude")
    before = await _listed(records)
    assert before["my_order_at"] is None
    assert set(_places(before).values()) == {None}

    assert await records.ask()
    await records.learn()

    after = await _listed(records)
    row = await records.row()
    assert row is not None and row.assignment_ids and row.learned_at
    assert _places(after) == {i: place for place, i in enumerate(row.assignment_ids)}
    assert max(_places(after)[i] or 0 for i in likely) < min(
        _places(after)[i] or 0 for i in unlikely
    )
    assert datetime.fromisoformat(after["my_order_at"]) == row.learned_at
    assert [r["queue_rank"] for r in after["rows"]] == list(range(12))
    for listed in (before, after):
        del listed["my_order_at"]
        for r in listed["rows"]:
            del r["my_place"]
    assert before == after


async def test_places_stand_while_records_come_and_go(records: Records) -> None:
    """Also after an undo that leaves fewer than five kept: the order there is stays."""
    kept = await records.add(5)
    answers = await records.answer(kept, "include")
    await records.answered(5, "exclude")
    left, gone = await records.add(2)
    assert await records.ask()
    await records.learn()
    before = _places(await _listed(records))

    imported = queue_order(await records.add(4))
    await remove_duplicate(
        records.db, records.project_id, records.articles[gone], records.articles[left]
    )
    await withdraw_decision(records.db, kept[0], ME, answers[0])

    after = _places(await _listed(records))
    gap = before.pop(gone)
    assert gap not in after.values()
    assert after == before | {i: 12 + n for n, i in enumerate(imported)}


async def test_no_place_at_full_text_or_without_a_phase(records: Records) -> None:
    await set_policy(
        records.db, records.project_id, title_abstract="one_person", full_text="one_person"
    )
    await records.first_order()

    for path in ("records?phase=full_text", "records"):
        listed = await _call(records.db, "GET", records.project_id, path)
        assert listed["rows"]
        assert listed["my_order_at"] is None
        assert set(_places(listed).values()) == {None}


async def test_nobody_else_reads_my_order_or_that_there_is_one(records: Records) -> None:
    """Everything a colleague and the manager read is the same with my order and without it."""
    reviewer = await add_member(records.db, records.project_id, "reviewer")
    colleague = await add_member(records.db, records.project_id, "reviewer")
    await records.answer(await records.add(MIN_EACH), "include", by=reviewer)
    await records.answer(await records.add(MIN_EACH), "exclude", by=reviewer)

    async def read_by_others() -> list[dict[str, Any]]:
        return [
            answer
            for person in (colleague, ME)
            for answer in (await _listed(records, by=person), await _sorting(records, by=person))
        ]

    before = await read_by_others()
    assert await records.ask(by=reviewer)
    await records.learn(by=reviewer)

    assert (await _listed(records, by=reviewer))["my_order_at"] is not None
    assert await read_by_others() == before
    await _switch(records, False, by=reviewer)
    assert await read_by_others() == before
    nothing = {"is_on": True, "learned_at": None, "learned_from": None, "kept": 0, "excluded": 0}
    assert before[1] == before[3] == nothing


async def test_a_viewer_and_a_stranger_have_no_order(records: Records) -> None:
    """A viewer who reviewed before still has a stored order: it is not shown."""
    person = await add_member(records.db, records.project_id, "reviewer")
    await records.answer(await records.add(MIN_EACH), "include", by=person)
    await records.answer(await records.add(MIN_EACH), "exclude", by=person)
    assert await records.ask(by=person)
    await records.learn(by=person)
    await records.db.execute(
        text("UPDATE public.project_members SET role = 'viewer' WHERE user_id = :u"),
        {"u": str(person)},
    )

    listed = await _listed(records, by=person)
    assert listed["my_order_at"] is None
    assert set(_places(listed).values()) == {None}
    path = f"/api/v1/projects/{records.project_id}/screening/order"
    for who in (person, SEED.outsider_profile):
        assert (await request(records.db, who, "GET", path)).status_code == 403
        put = await request(records.db, who, "PUT", path, {"is_on": False})
        assert put.status_code == 403
    row = await records.row(by=person)
    assert row is not None and row.is_on


async def test_off_and_on_again_keeps_the_stored_order(records: Records, kicks: MagicMock) -> None:
    await records.first_order()
    sorted_list = await _listed(records)

    off = await _switch(records, False)
    assert off["is_on"] is False
    assert await _sorting(records) == off
    unsorted = await _listed(records)
    assert unsorted["my_order_at"] is None
    assert set(_places(unsorted).values()) == {None}
    kicks.assert_not_called()

    on = await _switch(records, True)
    assert on == off | {"is_on": True}
    assert await _listed(records) == sorted_list
    kicks.assert_not_called()  # nothing newer to learn from


async def test_on_again_asks_for_a_new_order_when_one_is_due(
    records: Records, kicks: MagicMock
) -> None:
    await records.first_order()
    await _switch(records, False)
    await records.answered(AGAIN_EVERY - 1, "exclude")
    [last] = await records.add(1)
    await _post(records.db, last, "exclude")
    kicks.assert_not_called()

    await _switch(records, True)

    kicks.assert_called_once_with(records.project_id, ME)


async def test_off_before_the_first_order_learns_nothing(
    records: Records, kicks: MagicMock
) -> None:
    await _switch(records, False)
    await records.answered(5, "exclude")
    await records.answered(4, "include")
    [fifth] = await records.add(1)
    await _post(records.db, fifth)
    await records.learn()

    kicks.assert_not_called()
    state = await _sorting(records)
    assert (state["is_on"], state["learned_at"]) == (False, None)
    assert (state["kept"], state["excluded"]) == (5, 5)


@pytest.mark.usefixtures("kicks")
async def test_the_switch_changes_my_row_only(records: Records) -> None:
    colleague = await add_member(records.db, records.project_id, "reviewer")
    elsewhere = Records(records.db, await make_project(records.db))
    await _switch(records, True, by=colleague)
    await _switch(elsewhere, True)

    await _switch(records, False)

    assert (await _sorting(records))["is_on"] is False
    assert (await _sorting(records, by=colleague))["is_on"] is True
    assert (await _sorting(elsewhere))["is_on"] is True


async def test_the_state_tells_todays_counts_and_what_the_order_learned_from(
    records: Records,
) -> None:
    nothing = {"is_on": True, "learned_at": None, "learned_from": None, "kept": 0, "excluded": 0}
    assert await _sorting(records) == nothing
    assert await records.row() is None, "reading stores nothing"

    await records.answered(2, "include")
    await records.answered(1, "maybe")
    await records.answered(5, "exclude")
    assert await _sorting(records) == nothing | {"kept": 3, "excluded": 5}

    await records.answered(2, "include")
    assert await records.ask()
    await records.learn()
    await records.answered(3, "exclude")
    state = await _sorting(records)
    row = await records.row()
    assert row is not None
    assert datetime.fromisoformat(state["learned_at"]) == row.learned_at
    assert (state["learned_from"], state["kept"], state["excluded"]) == (10, 5, 8)


# --- The task, on a committed project ------------------------------------------


@asynccontextmanager
async def _committed(factory: Factory) -> AsyncIterator[UUID]:
    """A committed project with 5 kept and 5 excluded, and its deletion."""
    async with throwaway_project(factory) as project_id:
        async with factory() as s:
            records = Records(s, project_id)
            await records.answered(5, "include")
            await records.answered(5, "exclude")
            await s.commit()
        try:
            yield project_id
        finally:
            async with factory() as s:
                await s.execute(
                    delete(ScreeningOrder).where(ScreeningOrder.project_id == project_id)
                )
                await s.commit()


async def _run_task(project_id: UUID) -> None:
    """The task as a worker runs it: in its own thread and event loop."""
    result = await asyncio.to_thread(
        screening_order_tasks.sort_records_task.apply, args=(str(project_id), str(ME))
    )
    result.get(timeout=30)


async def _ask(factory: Factory, project_id: UUID) -> bool:
    async with factory() as s:
        due = await ScreeningOrderService(s).ask_if_due(project_id, ME)
        await s.commit()
        return due


async def test_two_at_once_kick_once(session_factory: Factory) -> None:
    async with _committed(session_factory) as project_id:
        asked = await asyncio.gather(*(_ask(session_factory, project_id) for _ in range(5)))

    assert sorted(asked) == [False] * 4 + [True]


async def test_the_task_commits_the_order(session_factory: Factory) -> None:
    async with _committed(session_factory) as project_id:
        assert await _ask(session_factory, project_id)

        await _run_task(project_id)

        async with session_factory() as s:
            row = await _row(s, project_id, ME)
        assert row is not None and row.assignment_ids is not None
        assert (len(row.assignment_ids), row.learned_from, row.requested_at) == (10, 10, None)


async def test_a_task_that_breaks_leaves_the_old_order_and_is_asked_for_again(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with _committed(session_factory) as project_id:
        assert await _ask(session_factory, project_id)
        await _run_task(project_id)
        async with session_factory() as s:
            old = await _row(s, project_id, ME)
            records = Records(s, project_id)
            records.minute = 60
            await records.answered(AGAIN_EVERY, "exclude")
            await s.commit()
        assert old is not None
        assert await _ask(session_factory, project_id)

        def broken(*_: Any) -> dict[str, float]:
            raise RuntimeError("while learning")

        monkeypatch.setattr(screening_order_service, "learn_weights", broken)
        await _run_task(project_id)

        async with session_factory() as s:
            row = await _row(s, project_id, ME)
            assert row is not None
            assert (row.assignment_ids, row.learned_at) == (old.assignment_ids, old.learned_at)
            assert row.requested_at is not None
        assert not await _ask(session_factory, project_id), "it may still be on its way"

        async with session_factory() as s:
            await _set(s, project_id, requested_at=row.requested_at - timedelta(minutes=4))
            await s.commit()
        assert not await _ask(session_factory, project_id), "taken for lost only after five minutes"

        async with session_factory() as s:
            await _set(s, project_id, requested_at=row.requested_at - timedelta(minutes=5))
            await s.commit()
        assert await _ask(session_factory, project_id)


async def test_the_switch_is_stored(session_factory: Factory, kicks: MagicMock) -> None:
    async with _committed(session_factory) as project_id:
        for is_on in (False, True):
            async with session_factory() as s:
                await _call(s, "PUT", project_id, "order", is_on=is_on)
            async with session_factory() as s:
                row = await _row(s, project_id, ME)
            assert row is not None and row.is_on is is_on

    kicks.assert_called_once_with(project_id, ME)


@pytest.mark.parametrize("fails", ["the check", "the broker"])
async def test_an_answer_is_stored_and_returned_when_its_sorting_fails(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, fails: str
) -> None:
    ask = AsyncMock(return_value=True)
    if fails == "the check":
        ask = AsyncMock(side_effect=RuntimeError("while asking"))
    monkeypatch.setattr(ScreeningOrderService, "ask_if_due", ask)
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: False)
    async with _committed(session_factory) as project_id:
        async with session_factory() as s:
            [record] = await Records(s, project_id).add(1)
            await s.commit()
            data = await _post(s, record)

        ask.assert_awaited_once()
        assert data["my_decision"]["decision"] == "include"
        async with session_factory() as s:
            assert await _marks(s, record) == [0]


# --- Size -----------------------------------------------------------------------


async def _fill(db: AsyncSession) -> UUID:
    """10,000 records, 2,000 of them answered by me."""
    project_id = await make_project(db)
    await db.execute(
        insert(Article),
        [
            {"id": uuid4(), "project_id": project_id, "title": f"Record {n}", "abstract": "Mice"}
            for n in range(10_000)
        ],
    )
    ids = await ScreeningOrderRepository(db).live_ids(project_id=project_id)
    await db.execute(
        insert(ScreeningDecision),
        [
            {
                "id": uuid4(),
                "assignment_id": assignment_id,
                "reviewer_id": ME,
                "decision": "exclude" if n % 10 else "include",
            }
            for n, assignment_id in enumerate(ids[:2_000])
        ],
    )
    return project_id


async def test_no_read_depends_on_the_statistics(_engine: AsyncEngine) -> None:
    """The first one runs with every answer. The limit is per statement and only catches a read
    of everything for each row; ``rereads`` asks the plan."""
    async with outdated_statistics(_engine, _fill) as (db, project_id):
        repo = ScreeningOrderRepository(db)
        mine: dict[str, Any] = {"project_id": project_id, "person_id": ME}
        ids = await repo.live_ids(project_id=project_id)

        async def texts() -> int:
            read = repo.texts(project_id=project_id, assignment_ids=ids[:1_000])
            return len([record async for record in read])

        async def answers() -> int:
            return len(await repo.my_answers(**mine))

        async def live() -> int:
            return len(await repo.live_ids(project_id=project_id))

        await db.execute(text("SET LOCAL statement_timeout = '5s'"))
        reads: list[tuple[Callable[[], Awaitable[int]], int]] = [
            (answers, 2_000),
            (live, 10_000),
            (texts, 1_000),
        ]
        for read, expected in reads:
            assert await read() == expected
            assert await rereads(db, read) == [], read.__name__
