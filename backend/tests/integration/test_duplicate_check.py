"""The duplicate check of a project and what asks for one, on real Postgres.

``run`` is called directly; the last tests run the Celery task itself, on a committed
project. Races against a reviewer are in ``test_screening_concurrency.py``.
"""

from __future__ import annotations

import asyncio
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from typing import Any
from unittest.mock import MagicMock
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.main import app
from app.models.article import Article
from app.models.article_duplicate import (
    ArticleDuplicateCheck,
    ArticleDuplicatePair,
    ArticleDuplicateVerdict,
)
from app.models.external_selection import ExternalSelection
from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.models.study import Study, StudyOverlapFlag, StudyReport
from app.repositories.duplicate_predicates import removed_duplicate
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.screening_repository import live_assignments
from app.schemas.duplicates import DuplicateVerdictValue
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_read_service import waiting_groups
from app.services.duplicate_rules import RULE_VERSION, FoundPair
from app.worker.tasks import duplicate_tasks
from tests.factories.template_factory import TemplateFactory
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as, run_in_extract_at
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

MANAGER = SEED.primary_profile
OLD = datetime(2026, 1, 1, tzinfo=UTC)
NEW = datetime(2026, 1, 2, tzinfo=UTC)
TITLE = "Machine learning for sepsis prediction in adults"
SAME_ARTICLE: dict[str, Any] = {
    "title": TITLE,
    "publication_year": 2020,
    "authors": ["Smith J"],
    "journal_title": "Critical Care",
    "volume": "12",
    "pages": "123-130",
}


async def _twins(db: AsyncSession, project_id: UUID) -> tuple[UUID, UUID]:
    """Two records with one PMID: the older one is kept unless something else decides."""
    return (
        await make_screening_article(db, project_id, title="Kept", pmid="77", created_at=OLD),
        await make_screening_article(db, project_id, title="Copy", pmid="77", created_at=NEW),
    )


async def _check(db: AsyncSession, project_id: UUID) -> bool:
    service = DuplicateCheckService(db)
    await service.request(project_id)
    await db.commit()
    return await service.run(project_id)


async def _removed(db: AsyncSession, project_id: UUID) -> set[UUID]:
    stmt = select(Article.id).where(Article.project_id == project_id, removed_duplicate(Article))
    return set((await db.execute(stmt)).scalars())


async def _verdicts(db: AsyncSession, project_id: UUID) -> Sequence[ArticleDuplicateVerdict]:
    stmt = (
        select(ArticleDuplicateVerdict)
        .where(ArticleDuplicateVerdict.project_id == project_id)
        .order_by(ArticleDuplicateVerdict.created_at)
    )
    return (await db.execute(stmt)).scalars().all()


async def _waiting(db: AsyncSession, project_id: UUID) -> list[tuple[UUID, UUID, bool, str]]:
    pair = ArticleDuplicatePair
    stmt = select(pair.article_id, pair.kept_article_id, pair.certain, pair.label).where(
        pair.project_id == project_id
    )
    return [tuple(row) for row in (await db.execute(stmt)).all()]


async def _groups(db: AsyncSession, project_id: UUID) -> list[list[UUID]]:
    return [[c.article_id for c in g.copies] for g in await waiting_groups(db, project_id)]


async def _queue(db: AsyncSession, project_id: UUID) -> Sequence[ScreeningAssignment]:
    return (await db.execute(live_assignments(project_id, TITLE_ABSTRACT))).scalars().all()


async def _rule_on(
    db: AsyncSession, project_id: UUID, copy: UUID, kept: UUID, verdict: DuplicateVerdictValue
) -> None:
    await DuplicateRepository(db).add_verdict(
        project_id=project_id,
        article_id=copy,
        kept_article_id=kept,
        verdict=verdict,
        basis="pmid",
        decided_by=MANAGER,
    )


async def _row(db: AsyncSession, project_id: UUID) -> ArticleDuplicateCheck:
    stmt = (
        select(ArticleDuplicateCheck)
        .where(ArticleDuplicateCheck.project_id == project_id)
        .execution_options(populate_existing=True)
    )
    return (await db.execute(stmt)).scalar_one()


async def _set_row(db: AsyncSession, project_id: UUID, **values: Any) -> None:
    await db.execute(
        update(ArticleDuplicateCheck)
        .where(ArticleDuplicateCheck.project_id == project_id)
        .values(**values)
    )


# --- what the check removes -------------------------------------------------------


async def test_a_certain_copy_from_an_import_leaves_the_queue(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    kick = MagicMock()
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", kick)
    record = {**SAME_ARTICLE, "ris_fields": {}}
    try:
        async with client_as(str(MANAGER), db) as client:
            response = await client.post(
                f"/api/v1/projects/{project_id}/articles/import/ris",
                json={
                    "records": [record, record],
                    "first_index": 0,
                    "file": {
                        "name": "search.ris",
                        "sha256": "a" * 64,
                        "total_records": 2,
                        "import_id": str(uuid4()),
                    },
                },
            )
    finally:
        app.dependency_overrides.clear()
    assert response.json()["data"]["created"] == 2, response.text
    kick.assert_called_once_with(project_id)
    ids = list(
        (await db.execute(select(Article.id).where(Article.project_id == project_id))).scalars()
    )
    await enroll_articles(db, project_id, ids, by=MANAGER)
    assert len(await _queue(db, project_id)) == 2

    assert await DuplicateCheckService(db).run(project_id) is False

    (row,) = await _verdicts(db, project_id)
    assert (row.verdict, row.basis, row.rule, row.rule_version, row.score, row.decided_by) == (
        "duplicate",
        "title",
        "title",
        RULE_VERSION,
        1.0,
        None,
    )
    assert [a.article_id for a in await _queue(db, project_id)] == [row.kept_article_id]
    assert await _waiting(db, project_id) == []


async def test_a_possible_copy_waits_and_stays(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(db, project_id, title=TITLE, created_at=OLD)
    b = await make_screening_article(db, project_id, title=TITLE, created_at=NEW)

    await _check(db, project_id)
    await _check(db, project_id)

    assert await _removed(db, project_id) == set()
    assert await _waiting(db, project_id) == [(b, a, False, "title")]


async def _decide(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    (assignment,) = await enroll_articles(db, project_id, [article_id], by=MANAGER)
    await add_decision(db, assignment, MANAGER, "include")


async def _decide_and_withdraw(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    (assignment,) = await enroll_articles(db, project_id, [article_id], by=MANAGER)
    answer = await add_decision(db, assignment, MANAGER, "include")
    await withdraw_decision(db, assignment, MANAGER, answer)


async def _answer_at_full_text(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    (assignment,) = await enroll_articles(
        db, project_id, [article_id], by=MANAGER, phase="full_text"
    )
    await add_decision(db, assignment, MANAGER, "include")


async def _extract(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    template_id = await TemplateFactory(db, project_id, MANAGER).create(name=f"t-{uuid4().hex}")
    await run_in_extract_at(
        db, project_id=project_id, article_id=article_id, template_id=template_id
    )


async def _select_elsewhere(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    db.add(
        ExternalSelection(
            project_id=project_id, article_id=article_id, source="Elsewhere", created_by=MANAGER
        )
    )
    await db.flush()


async def _link_to_study(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    study = Study(project_id=project_id, label="Study", created_by=MANAGER)
    db.add(study)
    await db.flush()
    db.add(
        StudyReport(
            project_id=project_id,
            study_id=study.id,
            article_id=article_id,
            role="primary",
            justification="Same trial",
            created_by=MANAGER,
        )
    )
    await db.flush()


async def _flag_overlap(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    other = await make_screening_article(db, project_id, title=f"Report {uuid4().hex}")
    low, high = sorted((article_id, other))
    db.add(
        StudyOverlapFlag(
            project_id=project_id,
            article_a=low,
            article_b=high,
            reason="Same hospital and years",
            created_by=MANAGER,
        )
    )
    await db.flush()


@pytest.mark.parametrize(
    "work",
    [_decide, _answer_at_full_text, _extract, _select_elsewhere, _link_to_study, _flag_overlap],
)
async def test_a_copy_a_person_worked_on_is_never_removed(
    db_session: AsyncSession, work: Any
) -> None:
    db = db_session
    project_id = await make_project(db)
    older, worked = await _twins(db, project_id)
    await work(db, project_id, worked)

    await _check(db, project_id)
    assert await _removed(db, project_id) == {older}  # the worked one is kept instead

    both = await make_project(db)
    first, second = await _twins(db, both)
    await work(db, both, first)
    await work(db, both, second)

    await _check(db, both)
    assert await _verdicts(db, both) == []
    assert await _waiting(db, both) == [(second, first, True, "pmid")]


async def _rule_at_full_text(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    (assignment,) = await enroll_articles(
        db, project_id, [article_id], by=MANAGER, phase="full_text"
    )
    await add_ruling(db, assignment, MANAGER, "include")


async def test_the_copy_with_the_most_advanced_work_is_the_one_to_keep(
    db_session: AsyncSession,
) -> None:
    """Rising work on the newer record, a title/abstract answer on the older one."""
    db = db_session
    for work in (_answer_at_full_text, _rule_at_full_text, _extract):
        project_id = await make_project(db)
        older, newer = await _twins(db, project_id)
        await _decide(db, project_id, older)
        await work(db, project_id, newer)

        await _check(db, project_id)

        assert await _verdicts(db, project_id) == []
        assert await _waiting(db, project_id) == [(older, newer, True, "pmid")], work.__name__


async def test_the_sources_say_which_work_exists(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    expected: dict[UUID, str | None] = {}
    for acts, work in (
        ((), None),
        ((_select_elsewhere,), None),
        ((_decide_and_withdraw,), None),
        ((_decide,), "title_abstract"),
        ((_decide, _answer_at_full_text), "full_text"),
        ((_answer_at_full_text, _extract), "extraction"),
    ):
        article_id = await make_screening_article(db, project_id)
        for act in acts:
            await act(db, project_id, article_id)
        expected[article_id] = work

    sources = await DuplicateRepository(db).article_sources(project_id=project_id)

    assert {s.article_id: s.work for s in sources} == expected


async def test_a_pair_a_person_cleared_is_not_removed_again(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _twins(db, project_id)
    await _check(db, project_id)
    assert await _removed(db, project_id) == {copy}
    await _rule_on(db, project_id, copy, kept, "cleared")

    await _check(db, project_id)

    assert await _removed(db, project_id) == set()
    assert await _waiting(db, project_id) == [(copy, kept, True, "pmid")]


async def test_a_pair_a_person_called_distinct_stays_apart(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _twins(db, project_id)
    await _rule_on(db, project_id, copy, kept, "distinct")

    await _check(db, project_id)

    assert await _removed(db, project_id) == set()
    assert await _waiting(db, project_id) == []


async def test_two_checks_write_one_verdict(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _twins(db, project_id)

    await _check(db, project_id)
    await _check(db, project_id)

    assert [(v.article_id, v.kept_article_id) for v in await _verdicts(db, project_id)] == [
        (copy, kept)
    ]


async def test_a_chain_waits_the_same_after_two_checks(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(
        db, project_id, title="Unrelated words here", pmid="1", abstract="Text", created_at=OLD
    )
    b = await make_screening_article(
        db, project_id, title=TITLE, pmid="1", doi="10.1000/x", created_at=OLD
    )
    c = await make_screening_article(db, project_id, title=TITLE, doi="10.1000/x", created_at=NEW)

    for _ in range(2):
        await _check(db, project_id)
        assert await _removed(db, project_id) == {b}
        # Stored between its own two records, so that B back would be asked about C again.
        assert await _waiting(db, project_id) == [(c, b, True, "doi_title")]
        assert await _groups(db, project_id) == [[a, c]]


@pytest.mark.parametrize("enroller_known", [True, False])
async def test_the_kept_record_takes_the_place_of_its_enrolled_copies(
    db_session: AsyncSession, enroller_known: bool
) -> None:
    db = db_session
    project_id = await make_project(db)
    enroller = await add_member(db, project_id, "manager")
    kept, copy = await _twins(db, project_id)
    third = await make_screening_article(db, project_id, title="Third", pmid="77", created_at=NEW)
    await enroll_articles(db, project_id, [copy, third], by=enroller)
    if not enroller_known:
        await db.execute(
            update(ScreeningAssignment)
            .where(ScreeningAssignment.project_id == project_id)
            .values(enrolled_by=None)
        )

    await _check(db, project_id)

    assert await _removed(db, project_id) == {copy, third}
    (live,) = await _queue(db, project_id)
    assert (live.article_id, live.enrolled_by) == (kept, enroller if enroller_known else None)


async def test_a_kept_record_selected_elsewhere_is_not_sent_to_screening(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _twins(db, project_id)
    await _select_elsewhere(db, project_id, kept)
    await enroll_articles(db, project_id, [copy], by=MANAGER)

    await _check(db, project_id)

    assert await _removed(db, project_id) == {copy}
    assert list(await _queue(db, project_id)) == []


async def test_a_record_nobody_enrolled_is_not_enrolled(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _twins(db_session, project_id)

    await _check(db_session, project_id)

    assert list(await _queue(db_session, project_id)) == []


async def test_another_project_is_untouched(db_session: AsyncSession) -> None:
    db = db_session
    mine, other = await make_project(db), await make_project(db)
    await make_screening_article(db, mine, pmid="77")
    await _twins(db, other)

    await _check(db, mine)

    for project_id in (mine, other):
        assert await _verdicts(db, project_id) == []
        assert await _waiting(db, project_id) == []


# --- the two reads ----------------------------------------------------------------


def _between_the_reads(monkeypatch: pytest.MonkeyPatch, act: Any) -> None:
    """Run ``act`` once, after the comparison and before the project lock."""
    find = DuplicateCheckService._find
    acted = False

    async def then_act(self: DuplicateCheckService, project_id: UUID) -> list[FoundPair]:
        nonlocal acted
        pairs = await find(self, project_id)
        if not acted:
            acted = True
            await act()
        return pairs

    monkeypatch.setattr(DuplicateCheckService, "_find", then_act)


async def test_a_record_that_left_between_the_reads_is_ignored(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    _, copy = await _twins(db, project_id)

    async def leave() -> None:
        await db.execute(
            update(Article).where(Article.id == copy).values(project_id=await make_project(db))
        )

    _between_the_reads(monkeypatch, leave)
    await _check(db, project_id)

    assert await _verdicts(db, project_id) == []
    assert (await _row(db, project_id)).status == "done"


async def test_a_record_corrected_between_the_reads_is_judged_again(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    _, copy = await _twins(db, project_id)

    async def correct() -> None:
        await db.execute(update(Article).where(Article.id == copy).values(pmid="78"))

    _between_the_reads(monkeypatch, correct)
    await _check(db, project_id)

    assert await _verdicts(db, project_id) == []
    assert await _waiting(db, project_id) == []


# --- request, run, fail, read -----------------------------------------------------


async def test_requests_during_a_check_lead_to_one_later_check(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    service = DuplicateCheckService(db)
    answers: list[bool] = []

    async def fifty_requests() -> None:
        answers.extend([await service.request(project_id) for _ in range(50)])
        await db.commit()
        await _twins(db, project_id)  # the import those requests came from

    _between_the_reads(monkeypatch, fifty_requests)

    assert await _check(db, project_id) is True
    assert answers == [False] * 50
    assert (await _row(db, project_id)).status == "pending"
    assert await service.run(project_id) is False
    assert len(await _removed(db, project_id)) == 1
    assert (await _row(db, project_id)).status == "done"


async def test_requests_before_the_start_join_and_nothing_is_left_after(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    service = DuplicateCheckService(db)

    assert [await service.request(project_id) for _ in range(3)] == [True, False, False]
    assert await service.run(project_id) is False
    started = (await _row(db, project_id)).started_at
    assert await service.run(project_id) is False  # nothing requested since: ends at once
    assert (await _row(db, project_id)).started_at == started
    assert await service.request(project_id) is True


async def test_an_unknown_project_ends_quietly(db_session: AsyncSession) -> None:
    assert await DuplicateCheckService(db_session).run(uuid4()) is False


async def test_a_project_never_checked_reads_never(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _twins(db_session, project_id)

    read = await DuplicateCheckService(db_session).read(project_id)

    assert read.model_dump() == {
        "status": "never",
        "finished_at": None,
        "records": 2,
        "outdated": False,
    }


async def test_a_finished_check_reads_done_until_the_rules_change(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    await _twins(db, project_id)
    await _check(db, project_id)
    service = DuplicateCheckService(db)

    read = await service.read(project_id)
    assert (read.status, read.outdated, read.records) == ("done", False, 2)
    assert read.finished_at is not None

    assert RULE_VERSION == 2  # 1 did not order the kept copy by its work
    await _set_row(db, project_id, rule_version=RULE_VERSION - 1)
    assert (await service.read(project_id)).outdated is True


async def test_a_failed_check_reads_failed_and_can_be_asked_again(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    service = DuplicateCheckService(db)
    await service.request(project_id)
    await _set_row(db, project_id, status="running", started_at=NEW)

    await service.fail(project_id, NEW)

    assert (await service.read(project_id)).status == "failed"
    assert await service.request(project_id) is True
    assert (await service.read(project_id)).status == "pending"


@pytest.mark.parametrize("status", ["pending", "running"])
@pytest.mark.parametrize(("minutes", "fresh"), [(29, True), (31, False)])
async def test_a_check_that_stopped_answering_reads_failed(
    db_session: AsyncSession, status: str, minutes: int, fresh: bool
) -> None:
    db = db_session
    project_id = await make_project(db)
    service = DuplicateCheckService(db)
    await service.request(project_id)
    since = datetime.now(UTC) - timedelta(minutes=minutes)
    await _set_row(
        db,
        project_id,
        status=status,
        requested_at=since,
        started_at=since if status == "running" else None,
    )

    assert (await service.read(project_id)).status == (status if fresh else "failed")
    assert await service.request(project_id) is (not fresh)


async def test_a_lost_pending_check_is_not_kept_alive_by_new_requests(
    db_session: AsyncSession,
) -> None:
    """An import every few minutes must not hide that the check never started."""
    db = db_session
    project_id = await make_project(db)
    service = DuplicateCheckService(db)
    await service.request(project_id)
    since = datetime.now(UTC) - timedelta(minutes=29)
    await _set_row(db, project_id, requested_at=since)

    assert await service.request(project_id) is False

    assert (await _row(db, project_id)).requested_at == since


async def test_a_run_that_was_replaced_writes_nothing_and_leaves_the_check_open(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy = await _twins(db, project_id)
    later = datetime.now(UTC) + timedelta(seconds=5)

    async def replaced() -> None:
        await _set_row(db, project_id, requested_at=later, started_at=later)
        db.add(
            ArticleDuplicatePair(
                project_id=project_id,
                article_id=copy,
                kept_article_id=kept,
                certain=False,
                label="similar_title",
                score=0.96,
            )
        )
        await db.flush()

    _between_the_reads(monkeypatch, replaced)

    assert await _check(db, project_id) is False
    assert (await _row(db, project_id)).status == "running"
    assert await _verdicts(db, project_id) == []
    assert await _waiting(db, project_id) == [(copy, kept, False, "similar_title")]


# --- the endpoint -----------------------------------------------------------------


async def _post_check(db: AsyncSession, project_id: UUID, user: UUID) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(f"/api/v1/projects/{project_id}/duplicates/check")
    finally:
        app.dependency_overrides.clear()


async def test_only_a_manager_asks_for_a_check(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    outsider = await add_member(db, await make_project(db), "manager")
    kick = MagicMock()
    monkeypatch.setattr("app.api.v1.endpoints.duplicates.kick_duplicate_check", kick)

    for caller in (reviewer, outsider):
        assert (await _post_check(db, project_id, caller)).status_code == 403
    kick.assert_not_called()

    first = await _post_check(db, project_id, MANAGER)
    second = await _post_check(db, project_id, MANAGER)

    assert (first.status_code, second.status_code) == (202, 202)
    assert first.json()["data"] == {
        "status": "pending",
        "finished_at": None,
        "records": 0,
        "outdated": False,
    }
    kick.assert_called_once_with(project_id)  # the second joined the first


# --- real commits: concurrent requests, and the task ------------------------------

Factory = async_sessionmaker[AsyncSession]


async def test_first_requests_at_once_start_one_check(session_factory: Factory) -> None:
    async with throwaway_project(session_factory) as project_id:

        async def request() -> bool:
            async with session_factory() as s:
                answer = await DuplicateCheckService(s).request(project_id)
                await s.commit()
                return answer

        assert sorted(await asyncio.gather(*(request() for _ in range(5)))) == [False] * 4 + [True]


async def _run_task(project_id: UUID) -> None:
    """The task as a worker runs it: in its own thread and event loop."""
    result = await asyncio.to_thread(
        duplicate_tasks.check_duplicates_task.apply, kwargs={"project_id": str(project_id)}
    )
    result.get(timeout=30)


async def _committed_twins(factory: Factory, project_id: UUID) -> None:
    async with factory() as s:
        await _twins(s, project_id)
        await DuplicateCheckService(s).request(project_id)
        await s.commit()


async def _status(factory: Factory, project_id: UUID) -> str:
    async with factory() as s:
        return (await DuplicateCheckService(s).read(project_id)).status


async def test_the_task_checks_a_committed_project(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    kick = MagicMock()
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", kick)
    async with throwaway_project(session_factory) as project_id:
        await _committed_twins(session_factory, project_id)

        await _run_task(project_id)

        assert await _status(session_factory, project_id) == "done"
        async with session_factory() as s:
            assert len(await _removed(s, project_id)) == 1
    kick.assert_not_called()


async def test_the_task_kicks_itself_when_asked_again(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    kick = MagicMock()
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", kick)
    async with throwaway_project(session_factory) as project_id:
        await _committed_twins(session_factory, project_id)

        find = DuplicateCheckService._find

        async def asked_meanwhile(self: DuplicateCheckService, pid: UUID) -> list[FoundPair]:
            await self.request(pid)
            await self.db.commit()
            return await find(self, pid)

        monkeypatch.setattr(DuplicateCheckService, "_find", asked_meanwhile)
        await _run_task(project_id)

        kick.assert_called_once_with(project_id)


async def test_a_check_that_breaks_reads_failed_and_removes_nothing(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    kick = MagicMock()
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", kick)
    async with throwaway_project(session_factory) as project_id:
        await _committed_twins(session_factory, project_id)

        async def broken(*_: Any) -> bool:
            raise RuntimeError("after the verdicts were written")

        monkeypatch.setattr(DuplicateCheckService, "_finish", broken)
        await _run_task(project_id)

        assert await _status(session_factory, project_id) == "failed"
        async with session_factory() as s:
            count = select(func.count()).where(ArticleDuplicateVerdict.project_id == project_id)
            assert (await s.execute(count)).scalar_one() == 0
    kick.assert_not_called()


async def test_a_run_that_breaks_after_it_was_replaced_leaves_the_newer_one_running(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(duplicate_tasks, "kick_duplicate_check", MagicMock())
    later = datetime.now(UTC) + timedelta(seconds=30)
    async with throwaway_project(session_factory) as project_id:
        await _committed_twins(session_factory, project_id)

        async def replaced_then_broken(self: DuplicateCheckService, pid: UUID) -> list[FoundPair]:
            await _set_row(self.db, pid, requested_at=later, started_at=later)
            await self.db.commit()
            raise RuntimeError("the older run broke")

        monkeypatch.setattr(DuplicateCheckService, "_find", replaced_then_broken)
        await _run_task(project_id)

        async with session_factory() as s:
            row = await _row(s, project_id)
            assert (row.status, row.started_at) == ("running", later)
