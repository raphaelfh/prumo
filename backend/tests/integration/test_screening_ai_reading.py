"""Which records the AI reads, in what order and how often, and when a reading is out of date."""

from __future__ import annotations

import asyncio
from typing import Any
from unittest.mock import AsyncMock
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.schemas.screening_match import MatchRecord
from app.services import screening_ai_reading
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.screening_ai_checks import input_hash
from app.services.screening_ai_reading import queue_reading
from app.worker.tasks import duplicate_tasks, screening_ai_tasks
from tests.fakes.recorded_llm import RecordedLlm
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    CRITERIA,
    MANAGER,
    OTHER_MODEL,
    TITLE_ABSTRACT,
    Worker,
    ask_reading,
    match_project,
    offer_of,
    offer_read,
    reading_project,
    readings,
    ready_to_read,
    reply,
    runs,
    save_choice,
    set_criteria,
    turn_on,
)
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    enroll_articles,
    make_screening_article,
    queue_order,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import throwaway_project
from tests.integration.test_duplicate_groups_read import _wait
from tests.integration.test_screening_entry import _select


@pytest.fixture(autouse=True)
def kicks(monkeypatch: pytest.MonkeyPatch) -> list[UUID]:
    sent: list[UUID] = []
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock(side_effect=sent.append))
    return sent


async def _articles(db: AsyncSession, assignments: list[UUID]) -> dict[UUID, UUID]:
    rows = await db.execute(
        text("SELECT id, article_id FROM public.screening_assignments WHERE id = ANY(:ids)"),
        {"ids": assignments},
    )
    return {row[0]: row[1] for row in rows}


async def _edit(db: AsyncSession, project_id: UUID, title: str, column: str, value: Any) -> None:
    await db.execute(
        text(f"UPDATE public.articles SET {column} = :v WHERE project_id = :p AND title = :t"),
        {"v": value, "p": str(project_id), "t": title},
    )
    await db.commit()


# --- which, and in what order -----------------------------------------------------------------


async def test_answered_records_are_read_after_the_unanswered(db_session: AsyncSession) -> None:
    project_id, assignments = await match_project(db_session, [ABSTRACT] * 5)
    first, second, *rest = queue_order(assignments)
    for assignment in (second, first):
        await add_decision(db_session, assignment, MANAGER, "exclude")
    await db_session.commit()

    await turn_on(db_session, project_id)

    (run,) = await runs(db_session, project_id)
    assert run.assignment_ids == [*rest, first, second]


async def test_held_copies_and_selected_records_are_not_read(db_session: AsyncSession) -> None:
    project_id, assignments = await match_project(db_session, [ABSTRACT] * 5)
    article = await _articles(db_session, assignments)
    one, same, selected, answered, other = assignments
    await _wait(db_session, project_id, (article[one], article[same]))
    await _select(db_session, project_id, article[selected], article[answered])
    await add_decision(db_session, answered, MANAGER, "include")
    await db_session.commit()

    offer = await offer_of(db_session, project_id)
    await turn_on(db_session, project_id)

    (run,) = await runs(db_session, project_id)
    assert {answered, other} < set(run.assignment_ids)
    assert len({one, same} & set(run.assignment_ids)) == 1  # the copy that would be kept
    assert offer["records"] == 3


async def test_a_run_covers_so_many_and_the_next_goes_on(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert screening_ai_reading.MAX_RECORDS_PER_RUN == 5000
    monkeypatch.setattr(screening_ai_reading, "MAX_RECORDS_PER_RUN", 2)
    project_id, assignments, run_id = await reading_project(db_session, [ABSTRACT] * 5)
    worker = Worker(db_session)

    await worker.drain(run_id)

    made = await runs(db_session, project_id)
    assert sorted(len(run.assignment_ids) for run in made) == [1, 2, 2]
    assert len(worker.llm.calls) == 5
    assert {row.assignment_id for row in await readings(db_session, project_id)} == set(assignments)


async def test_a_project_of_records_without_abstract_ends_after_one_run(
    db_session: AsyncSession,
) -> None:
    project_id, _, run_id = await reading_project(db_session, [None, " ", ""])
    worker = Worker(db_session)

    await worker.drain(run_id)

    assert len(await runs(db_session, project_id)) == 1
    assert worker.llm.calls == []
    assert await queue_reading(db_session, project_id) is None


async def test_an_added_abstract_makes_that_record_readable_again(
    db_session: AsyncSession,
) -> None:
    project_id, _, run_id = await reading_project(db_session, [None, None])
    worker = Worker(db_session)
    await worker.drain(run_id)
    await _edit(db_session, project_id, "Paper 1", "abstract", ABSTRACT)

    again = await queue_reading(db_session, project_id)

    assert again is not None
    await worker.drain(again)
    assert worker.read == ["Paper 1"]


async def test_a_failed_record_is_tried_twice_then_only_when_asked(
    db_session: AsyncSession, kicks: list[UUID]
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT, ABSTRACT])
    kicks.clear()
    llm = RecordedLlm(screen_default=reply(), screens={"Title: Paper 1": RuntimeError()})
    worker = Worker(db_session, llm=llm)

    await worker.drain(run_id)
    assert worker.read.count("Paper 1") == 2
    assert await queue_reading(db_session, project_id) is None
    left = (await offer_read(db_session, project_id)).json()["data"]
    assert (left["not_read"], left["offer"]["records"]) == (1, 1)

    asked = await ask_reading(db_session, project_id, "read")
    assert asked.status_code == 200, asked.text
    await worker.drain(*kicks)
    assert worker.read.count("Paper 1") == 3
    assert await queue_reading(db_session, project_id) is None


async def test_an_import_is_read_after_its_duplicate_check_and_removed_copies_are_not(
    session_factory: async_sessionmaker[AsyncSession], kicks: list[UUID]
) -> None:
    async with throwaway_project(session_factory) as project_id:
        async with session_factory() as db:
            await set_criteria(db, project_id, CRITERIA)
            first = await make_screening_article(
                db, project_id, title="Sepsis in adults", abstract=ABSTRACT, pmid="123"
            )
            await enroll_articles(db, project_id, [first], by=MANAGER)
            await set_policy(db, project_id, title_abstract="one_person")
            await db.commit()
            offer = await offer_of(db, project_id)
            await save_choice(db, project_id, {"match": True, "consent": offer})
            await Worker(db).drain(*kicks)
            kicks.clear()
            # The import: a copy of the first record, and a new one.
            for title, pmid in (("Sepsis in adults", "123"), ("Another subject", "456")):
                await make_screening_article(
                    db, project_id, title=title, abstract=ABSTRACT, pmid=pmid
                )
            await db.commit()
            assert kicks == []
            await DuplicateCheckService(db).request(project_id)
            await db.commit()

        await asyncio.to_thread(duplicate_tasks.check_duplicates_task, str(project_id))

        assert len(kicks) == 1
        async with session_factory() as db:
            worker = Worker(db)
            await worker.drain(*kicks)
        assert worker.read == ["Another subject"]


async def test_a_reading_that_ends_leaves_an_import_to_its_duplicate_check(
    session_factory: async_sessionmaker[AsyncSession],
    kicks: list[UUID],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An import stores its records batch by batch, and asks for the check at its end. A run
    that ends meanwhile, or a check that began before them, does not read them."""
    async with throwaway_project(session_factory) as project_id:

        async def add(title: str) -> None:
            await make_screening_article(db, project_id, title=title, abstract=ABSTRACT, pmid="123")
            await db.commit()

        async def check() -> None:
            async with session_factory() as other:
                await DuplicateCheckService(other).request(project_id)
                await other.commit()
            await asyncio.to_thread(duplicate_tasks.check_duplicates_task, str(project_id))

        async with session_factory() as db:
            await set_criteria(db, project_id, CRITERIA)
            await set_policy(db, project_id, title_abstract="one_person")
            await add("Sepsis in adults")
            offer = await offer_of(db, project_id)
            await save_choice(db, project_id, {"match": True, "consent": offer})
            worker = Worker(db)
            await add("Sepsis in adults")
            await worker.drain(*kicks)
            assert worker.read == ["Sepsis in adults"]
            kicks.clear()

            await check()
            assert kicks == []
            await add("Sepsis in adults")
            assert await queue_reading(db, project_id) is None
            await db.commit()

            def fails(_records: Any) -> Any:
                raise RuntimeError

            monkeypatch.setattr("app.services.duplicate_check_service.find_pairs", fails)
            await check()
            assert await queue_reading(db, project_id) is None, "the check that saw it failed"
            assert await queue_reading(db, project_id, asked_for=True) is not None
            await db.commit()


async def test_queueing_again_gives_the_run_that_is_being_read(db_session: AsyncSession) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT] * 2)

    for asked_for in (False, True):
        assert await queue_reading(db_session, project_id, asked_for=asked_for) == run_id
    assert len(await runs(db_session, project_id)) == 1


async def test_an_open_consent_makes_no_run_while_the_choice_in_force_has_no_ai(
    db_session: AsyncSession,
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT])
    await Worker(db_session).drain(run_id)
    await make_screening_article(db_session, project_id, title="New", abstract=ABSTRACT)
    await ScreeningPolicyRepository(db_session).add(
        project_id=project_id, phase=TITLE_ABSTRACT, decides="one_person", set_by=MANAGER
    )

    assert await queue_reading(db_session, project_id, asked_for=True) is None


async def test_a_check_asked_for_during_a_check_comes_before_the_reading(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Its records are not checked yet: the next check queues the reading."""
    queued, again = AsyncMock(), AsyncMock()
    monkeypatch.setattr(DuplicateCheckService, "run", AsyncMock(return_value=True))
    monkeypatch.setattr("app.services.screening_ai_reading.queue_reading", queued)
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", again)

    await asyncio.to_thread(duplicate_tasks.check_duplicates_task, str(uuid4()))

    again.assert_awaited_once()
    queued.assert_not_awaited()


async def test_a_check_in_a_project_without_the_ai_starts_nothing(
    session_factory: async_sessionmaker[AsyncSession], kicks: list[UUID]
) -> None:
    async with throwaway_project(session_factory) as project_id:
        await asyncio.to_thread(duplicate_tasks.check_duplicates_task, str(project_id))
        assert kicks == []


# --- out of date ------------------------------------------------------------------------------


async def _outdated(db: AsyncSession, project_id: UUID) -> tuple[int, int]:
    """(read with something earlier, what a new consent would read)."""
    read = (await offer_read(db, project_id)).json()["data"]
    return read["outdated"], read["offer"]["records"]


async def test_a_changed_description_model_or_prompt_makes_results_outdated(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT, ABSTRACT])
    await Worker(db_session).drain(run_id)
    assert await _outdated(db_session, project_id) == (0, 0)

    with monkeypatch.context() as other:
        other.setattr("app.llm.prompts.screening_match.VERSION", "another")
        assert await _outdated(db_session, project_id) == (2, 2)
    with monkeypatch.context() as other:
        # Another model is in force with the next consent: nothing is out of date before it.
        other.setattr("app.core.config.settings.LLM_DEFAULT_MODEL", OTHER_MODEL)
        assert await _outdated(db_session, project_id) == (0, 2)
        await turn_on(db_session, project_id)
        assert await _outdated(db_session, project_id) == (2, 2)
    await turn_on(db_session, project_id)
    assert await _outdated(db_session, project_id) == (0, 0)

    await db_session.execute(
        text(
            "UPDATE public.projects SET picots_config_ai_review = "
            'CAST(\'{"population": {"description": "Adults in hospital"}}\' AS jsonb) '
            "WHERE id = :p"
        ),
        {"p": str(project_id)},
    )
    await db_session.commit()
    assert await _outdated(db_session, project_id) == (2, 2)


@pytest.mark.parametrize(
    ("column", "value"),
    [("abstract", ABSTRACT + " More."), ("publication_year", 2020), ("language", "pt")],
)
async def test_a_changed_abstract_or_year_outdates_that_record_only(
    db_session: AsyncSession, column: str, value: Any
) -> None:
    project_id, _, run_id = await reading_project(db_session, [ABSTRACT] * 3)
    worker = Worker(db_session)
    await worker.drain(run_id)
    worker.llm.calls.clear()

    await _edit(db_session, project_id, "Paper 1", column, value)

    assert await _outdated(db_session, project_id) == (1, 1)
    again = await queue_reading(db_session, project_id)
    assert again is not None
    await worker.drain(again)
    assert worker.read == ["Paper 1"]
    assert await _outdated(db_session, project_id) == (0, 0)


async def test_python_and_sql_hash_the_same_text(db_session: AsyncSession) -> None:
    records = [
        MatchRecord(title="Plain", abstract=None),
        MatchRecord(title="Línea\r\núltima\n", abstract="e\u0301 is not \u00e9\r\n\ttab\u00a0"),
        MatchRecord(
            title="\U0001f9ea" * 1_200,
            abstract="\u00e7" * 11_999 + "\U0001f9ea" + "cut",
            publication_year=2021,
            language="pt",
            article_type="Journal Article",
        ),
        MatchRecord(
            title="Long lines", abstract="x", language="\u00e9" * 300, article_type="a" * 300
        ),
        MatchRecord(title="Empty", abstract="", publication_year=0, language="", article_type=""),
    ]
    project_id, _ = await match_project(db_session, [])
    articles = [
        await make_screening_article(db_session, project_id, **record.model_dump())
        for record in records
    ]
    await enroll_articles(db_session, project_id, articles, by=MANAGER)
    await db_session.commit()

    rows = await ScreeningAiRepository(db_session).phase_texts(project_id, TITLE_ABSTRACT)

    assert {row.article_id: row.input_hash for row in rows} == {
        article: input_hash(record) for article, record in zip(articles, records, strict=True)
    }
    assert {row.article_id: row.has_abstract for row in rows} == dict(
        zip(articles, [False, True, True, True, False], strict=True)
    )
