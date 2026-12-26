"""Who is asked about what, once every article has an assignment: "has begun" and the external
selection decide it, never a missing assignment."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import delete, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.extraction import TemplateKind
from app.models.screening import ScreeningAssignment, ScreeningDecision
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.article_file_match import FileMatchItem
from app.schemas.external_selection import ExternalSelectionWrite
from app.schemas.llm_target import LlmTarget
from app.schemas.project_overview import OverviewPhase
from app.schemas.screening import (
    ScreeningArbitrationCreate,
    ScreeningDecisionCreate,
    ScreeningUndo,
)
from app.schemas.screening_ai import RunKey
from app.services import external_selection_service as selection
from app.services.article_file_match_service import ArticleFileMatchService
from app.services.article_scope_service import resolve_scope
from app.services.hitl_session_service import HITLSessionService
from app.services.prisma_service import prisma_counts
from app.services.project_overview_service import build_overview
from app.services.protocol_page_service import read_protocol
from app.services.screening_ai_run_service import ScreeningAiRunService
from app.services.screening_assignment_states import AssignmentSnapshot, assignment_states
from app.services.screening_config_service import ScreeningConfigService
from app.services.screening_errors import ScreeningStateError
from app.services.screening_outcome import is_kept
from app.services.screening_policy import load_policy
from app.services.screening_review_service import AssignmentNotFoundError, ScreeningReviewService
from app.services.template_versioning import clone_template
from tests.integration.conftest import SEED, clone_charms
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.export_fixtures import make_run
from tests.integration.helpers.qa_fixtures import GLOBAL_PROBAST_ID
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    queue_order,
    remove_duplicate,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_duplicate_answers import _answer as _settle
from tests.integration.test_duplicate_answers import _articles, _restore, _wait
from tests.integration.test_screening_policy import _body, _call_as, _path, _save
from tests.integration.test_screening_policy import _rows as _choices

MANAGER = SEED.primary_profile
KEY = RunKey(provider="openai", model="gpt-4o-mini", prompt_version="v1", protocol_revision=1)


async def _select(db: AsyncSession, project_id: UUID, *articles: UUID) -> None:
    body = ExternalSelectionWrite(article_ids=list(articles), source="Hand search")
    await selection.select_articles(db, project_id, MANAGER, body)


async def _screened(
    db: AsyncSession, count: int, *, title_abstract: str = "one_person"
) -> tuple[UUID, dict[UUID, UUID]]:
    """A project that screens: (project, article id -> its title/abstract assignment)."""
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract=title_abstract)
    articles = [await make_screening_article(db, project_id, title=f"R{n}") for n in range(count)]
    ids = await enroll_articles(db, project_id, articles, by=MANAGER)
    return project_id, dict(zip(articles, ids, strict=True))


async def _rows(db: AsyncSession, project_id: UUID, viewer: UUID) -> dict[UUID, Any]:
    read = await ScreeningReviewService(db).records(project_id, viewer, "title_abstract")
    return {row.article_id: row for row in read.rows}


async def _card(db: AsyncSession, project_id: UUID, user: UUID) -> OverviewPhase:
    card = (await build_overview(db, project_id=project_id, user_id=user)).screening.title_abstract
    assert card is not None
    return card


async def _to_screen(db: AsyncSession, project_id: UUID, user: UUID) -> int:
    personal = (await _card(db, project_id, user)).personal
    assert personal is not None
    return personal.to_screen


async def test_a_project_that_never_screened_reads_the_same_with_and_without_assignments(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    template = await clone_charms(db, project_id, MANAGER)
    extracted = [await make_screening_article(db, project_id, title=f"E{n}") for n in range(3)]
    for article in extracted:
        await make_run(
            db,
            project_id=project_id,
            article_id=article,
            template_id=template.project_template_id,
            profile_id=MANAGER,
        )
    selected = await make_screening_article(db, project_id, title="Selected")
    removed = await make_screening_article(db, project_id, title="Removed")
    await _select(db, project_id, selected)
    await remove_duplicate(db, project_id, removed, extracted[0])

    async def reads() -> dict[str, Any]:
        overview = await build_overview(db, project_id=project_id, user_id=MANAGER)
        return {
            **{
                scope: (await resolve_scope(db, project_id, scope)).model_dump()
                for scope in ("included", "all", "external")
            },
            "prisma": (await prisma_counts(db, project_id)).model_dump(),
            "overview": overview.model_dump(),
            "protocol": (await read_protocol(db, project_id, can_edit=True)).model_dump(),
        }

    entered = ScreeningAssignment.project_id == project_id
    await db.execute(delete(ScreeningAssignment).where(entered))
    before = await reads()
    await enroll_articles(db, project_id, [*extracted, selected, removed], by=MANAGER)

    assert await reads() == before
    prisma = before["prisma"]
    assert (prisma["not_yet_screened"], prisma["other_removed"]) == (0, 3)


async def test_selected_elsewhere_is_out_of_the_queue_by_its_selection(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 3)
    chosen, *others = assignments
    await _select(db, project_id, chosen)
    ai = ScreeningAiRepository(db)

    rows = await _rows(db, project_id, MANAGER)
    assert {a for a, row in rows.items() if row.selected_elsewhere} == {chosen}
    assert rows[chosen].status == "to_screen"
    assert await _to_screen(db, project_id, MANAGER) == 2
    left = queue_order([assignments[a] for a in others])
    assert await ai.eligible_assignment_ids(project_id, KEY) == left
    assert [entry.assignment_id for entry in await ai.queue(project_id)] == left
    before = await prisma_counts(db, project_id)
    assert (before.externally_selected, before.screened, before.not_yet_screened) == (1, 0, 2)

    await ScreeningReviewService(db).decide(
        assignments[chosen], MANAGER, ScreeningDecisionCreate(decision="include")
    )

    after = await prisma_counts(db, project_id)
    assert (after.externally_selected, after.screened, after.not_yet_screened) == (0, 1, 2)
    assert not (await _rows(db, project_id, MANAGER))[chosen].selected_elsewhere


async def test_a_removed_selection_puts_the_record_back_in_the_queue(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 1)
    await _select(db, project_id, *assignments)
    assert await _to_screen(db, project_id, MANAGER) == 0

    await selection.remove(db, project_id, list(assignments), MANAGER)

    assert await _to_screen(db, project_id, MANAGER) == 1


async def test_a_colleagues_answer_does_not_change_selected_elsewhere(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 2, title_abstract="two_people")
    me, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    chosen, other = assignments
    await _select(db, project_id, chosen)

    async def seen() -> tuple[Any, ...]:
        rows = await _rows(db, project_id, me)
        card = await _card(db, project_id, me)
        return {a: (r.selected_elsewhere, r.status) for a, r in rows.items()}, card

    before = await seen()
    assert before[0] == {chosen: (True, "to_screen"), other: (False, "to_screen")}
    await add_decision(db, assignments[chosen], colleague, "include")
    assert await seen() == before

    # Mine completes the pair: the outcome shows to everyone, so the flag may go.
    await add_decision(db, assignments[chosen], me, "include")
    rows, card = await seen()
    assert rows[chosen] == (False, "included")
    assert (card.team.enrolled, card.team.decided) == (2, 1)


async def test_progress_reaches_its_total_with_records_selected_elsewhere(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id, assignments = await _screened(db, 5)
    queue, chosen = list(assignments)[:3], list(assignments)[3:]
    await _select(db, project_id, *chosen)
    for article in queue:
        await add_decision(db, assignments[article], MANAGER, "exclude")

    team = (await _card(db, project_id, MANAGER)).team
    rows = (await _rows(db, project_id, MANAGER)).values()

    assert (team.decided, team.enrolled) == (3, 3)
    assert sum(not row.selected_elsewhere for row in rows) == 3
    assert sum(row.outcome is not None for row in rows) == 3
    assert (await prisma_counts(db, project_id)).not_yet_screened == 0


async def test_a_copy_whose_kept_record_is_selected_elsewhere_stays_in_the_queue(
    db_session: AsyncSession,
) -> None:
    """Else nobody would be asked about either."""
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    title = "Machine learning for sepsis prediction in adults"
    kept, copy = [
        await make_screening_article(
            db, project_id, title=title, created_at=datetime(2026, 1, day, tzinfo=UTC)
        )
        for day in (1, 2)
    ]
    await enroll_articles(db, project_id, [kept, copy], by=MANAGER)
    await _wait(db, project_id, (copy, kept))
    held = {a for a, r in (await _rows(db, project_id, MANAGER)).items() if r.held_as_duplicate}
    assert held == {copy}
    assert await _to_screen(db, project_id, MANAGER) == 1

    await _select(db, project_id, kept)

    rows = await _rows(db, project_id, MANAGER)
    assert not rows[copy].held_as_duplicate and rows[kept].selected_elsewhere
    assert await _to_screen(db, project_id, MANAGER) == 1


async def test_a_report_at_full_text_never_reads_selected_elsewhere(
    db_session: AsyncSession,
) -> None:
    db = db_session
    scope = await build_review_scope(db)
    await _select(db, scope.project_id, scope.unresolved)

    read = await ScreeningReviewService(db).records(scope.project_id, MANAGER, "full_text")

    assert scope.unresolved in {row.article_id for row in read.rows}
    assert not any(row.selected_elsewhere for row in read.rows)


async def test_full_text_off_matches_no_pdf_and_opens_no_full_text_record(
    db_session: AsyncSession,
) -> None:
    db = db_session
    scope = await build_review_scope(db)
    await db.execute(update(Article).where(Article.id == scope.inclusion_a).values(doi="10.1/a"))
    file = FileMatchItem(filename="a.pdf", doi="10.1/a")
    report = scope.ft_assignments[scope.inclusion_a]
    [matched] = (await ArticleFileMatchService(db).match(scope.project_id, [file])).results
    assert matched.status == "matched"
    assert (await ScreeningReviewService(db).get_assignment(report, MANAGER)).id == report

    await turn_full_text_off(db, scope.project_id)

    [unmatched] = (await ArticleFileMatchService(db).match(scope.project_id, [file])).results
    assert unmatched.status == "unmatched"
    with pytest.raises(AssignmentNotFoundError):
        await ScreeningReviewService(db).get_assignment(report, MANAGER)


async def test_queue_order_ignores_enrolled_at(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    ids: list[UUID] = []
    for day in range(8):
        article = await make_screening_article(db, project_id)
        at = datetime(2026, 1, 1, tzinfo=UTC) + timedelta(days=day)
        ids += await enroll_articles(db, project_id, [article], by=MANAGER, enrolled_at=at)

    rows = (await _rows(db, project_id, MANAGER)).values()

    assert [row.assignment_id for row in rows] == queue_order(ids)


async def test_ai_run_needs_a_choice(db_session: AsyncSession) -> None:
    """Every article has an assignment, so without a choice the run would read a project that
    does not screen."""
    project_id = await make_project(db_session)
    article = await make_screening_article(db_session, project_id)
    await enroll_articles(db_session, project_id, [article], by=MANAGER)

    with pytest.raises(ScreeningStateError) as refused:
        await ScreeningAiRunService(db_session).start(
            project_id, MANAGER, LlmTarget(provider="openai", model="gpt-4o-mini")
        )

    assert refused.value.code == "SCREENING_NOT_CONFIGURED"


# --- every article enters by itself; nobody enrolls or sends ----------------------------------


async def _states(
    db: AsyncSession, project_id: UUID, phase: Any = "title_abstract"
) -> dict[UUID, AssignmentSnapshot]:
    """article id -> its live record of the phase."""
    policy = await load_policy(db, project_id)
    states = await assignment_states(db, project_id=project_id, phase=phase, policy=policy)
    return {s.article_id: s for s in states.values()}


async def _decide(
    db: AsyncSession, project_id: UUID, article: UUID, user: UUID, decision: str
) -> None:
    assignment = (await _states(db, project_id))[article].assignment_id
    body = ScreeningDecisionCreate(decision=decision)
    await ScreeningReviewService(db).decide(assignment, user, body)


async def _rule(db: AsyncSession, project_id: UUID, article: UUID, decision: str) -> None:
    record = (await _states(db, project_id))[article]
    body = ScreeningArbitrationCreate(
        decision=decision, ruled_on_decision_ids=[d.id for d in record.decisions]
    )
    await ScreeningReviewService(db).arbitrate(record.assignment_id, MANAGER, body)


async def _in_full_text(db: AsyncSession, project_id: UUID) -> set[UUID]:
    """The kept records, having checked that each has its full-text one and no other record has."""
    kept = {a for a, s in (await _states(db, project_id)).items() if is_kept(s.state)}
    assert set(await _states(db, project_id, "full_text")) == kept
    return kept


async def test_every_kept_record_has_its_full_text_assignment(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    alone = await make_project(db)
    await set_policy(db, alone, title_abstract="one_person", full_text="one_person")
    include, maybe, exclude, merged, copy = [
        await make_screening_article(db, alone, title=f"R{n}") for n in range(5)
    ]
    for article, decision in (
        (include, "include"),
        (maybe, "maybe"),
        (exclude, "exclude"),
        (merged, "exclude"),
        (copy, "include"),
    ):
        await _decide(db, alone, article, MANAGER, decision)
    assert await _in_full_text(db, alone) == {include, maybe, copy}
    # Its removed copy was kept, so the record gets a second look, which keeps it.
    await remove_duplicate(db, alone, copy, merged)
    assert (await _states(db, alone))[merged].copies_differ
    assert await _in_full_text(db, alone) == {include, maybe}
    await _rule(db, alone, merged, "include")
    assert await _in_full_text(db, alone) == {include, maybe, merged}

    pair = await make_project(db)
    await set_policy(db, pair, title_abstract="two_people", full_text="one_person")
    a, b = [await add_member(db, pair, "reviewer") for _ in range(2)]
    ruled = await make_screening_article(db, pair, title="Ruled")
    held = await make_screening_article(db, pair, title="Held")
    await _decide(db, pair, ruled, a, "include")
    await _decide(db, pair, ruled, b, "exclude")
    await _decide(db, pair, held, a, "include")
    await _decide(db, pair, held, b, "maybe")
    assert (await _states(db, pair))[held].state.phase == "held"
    assert await _in_full_text(db, pair) == set()
    # Five minutes pass, and nobody writes anything.
    monkeypatch.setattr("app.services.screening_assignment_states.HOLD", timedelta(0))
    assert await _in_full_text(db, pair) == {held}
    await _rule(db, pair, ruled, "maybe")
    assert await _in_full_text(db, pair) == {held, ruled}


async def test_an_early_full_text_assignment_shows_nowhere(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    me, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    article = await make_screening_article(db, project_id)

    async def seen(user: UUID) -> list[Any]:
        service = ScreeningReviewService(db)
        return [
            (await service.records(project_id, user, "title_abstract")).model_dump(),
            (await service.records(project_id, user, "full_text")).model_dump(),
            (await ScreeningConfigService(db).read(project_id, user)).model_dump(),
            (await build_overview(db, project_id=project_id, user_id=user)).model_dump(),
        ]

    before = [await seen(user) for user in (me, MANAGER)]
    assert len(before[0][0]["rows"]) == 1
    await _decide(db, project_id, article, colleague, "include")
    assert [await seen(user) for user in (me, MANAGER)] == before

    # PRISMA counts a record as screened from its first answer, whatever it says: so the same
    # answer, with and without the row it entered.
    prisma = await prisma_counts(db, project_id)
    early = delete(ScreeningAssignment).where(
        ScreeningAssignment.article_id == article, ScreeningAssignment.phase == "full_text"
    )
    assert (await db.execute(early)).rowcount == 1
    assert await prisma_counts(db, project_id) == prisma


async def test_full_text_off_and_on_again(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b = [await make_screening_article(db, project_id, title=title) for title in "AB"]
    await _save(db, project_id, "one_person", "one_person")
    await _decide(db, project_id, a, MANAGER, "include")
    assert set(await _states(db, project_id, "full_text")) == {a}

    await _save(db, project_id, "one_person", "none")
    await _decide(db, project_id, b, MANAGER, "include")
    assert await _states(db, project_id, "full_text") == {}

    saved = await _save(db, project_id, "one_person", "one_person")
    reports = await _states(db, project_id, "full_text")
    assert set(reports) == {a, b}
    stored = select(func.count()).where(
        ScreeningAssignment.project_id == project_id, ScreeningAssignment.phase == "full_text"
    )
    assert (await db.execute(stored)).scalar_one() == 2

    await ScreeningReviewService(db).decide(
        reports[a].assignment_id, MANAGER, ScreeningDecisionCreate(decision="include")
    )
    seen = (saved["title_abstract"]["id"], saved["full_text"]["id"])
    off = _body("one_person", "none", seen=seen)
    refused = await _call_as(db, MANAGER, "PUT", _path(project_id), off)
    assert (refused.status_code, refused.json()["error"]["code"]) == (
        409,
        "SCREENING_CONFIG_FROZEN",
    )


async def test_restore_brings_a_removed_copy_back_to_the_queue(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person")
    kept, copy = await _articles(db, project_id, 2)
    await _wait(db, project_id, (copy, kept))
    await _settle(db, project_id, same=[copy])
    assert set(await _rows(db, project_id, MANAGER)) == {kept}
    assert await _to_screen(db, project_id, MANAGER) == 1

    await _restore(db, project_id, copy)

    assert set(await _rows(db, project_id, MANAGER)) == {kept, copy}
    assert await _to_screen(db, project_id, MANAGER) == 2


# --- starting: the first save in Who decides, or the first answer ------------------------------


async def _with_data(db: AsyncSession) -> tuple[UUID, dict[str, UUID]]:
    """A project that never screened. Two articles have data and would leave: ``Extracted``, and
    ``Appraised`` with quality data only. ``Selected`` and ``Removed`` have data too."""
    project_id = await make_project(db)
    article = {
        title: await make_screening_article(db, project_id, title=title)
        for title in ("Extracted", "Appraised", "Selected", "Removed", "Plain")
    }
    template = (await clone_charms(db, project_id, MANAGER)).project_template_id
    for title in ("Extracted", "Selected", "Removed"):
        await make_run(
            db,
            project_id=project_id,
            article_id=article[title],
            template_id=template,
            profile_id=MANAGER,
        )
    quality = await clone_template(
        db,
        project_id=project_id,
        global_template_id=GLOBAL_PROBAST_ID,
        user_id=MANAGER,
        kind=TemplateKind.QUALITY_ASSESSMENT,
    )
    await HITLSessionService(db).open_or_resume(
        kind=TemplateKind.QUALITY_ASSESSMENT,
        project_id=project_id,
        article_id=article["Appraised"],
        user_id=MANAGER,
        project_template_id=quality.project_template_id,
    )
    await _select(db, project_id, article["Selected"])
    await remove_duplicate(db, project_id, article["Removed"], article["Plain"])
    return project_id, article


async def _in_scope(db: AsyncSession, project_id: UUID, scope: Any) -> set[UUID]:
    return set((await resolve_scope(db, project_id, scope)).ids)


@pytest.mark.parametrize("mark", [False, True])
async def test_the_first_save_asks_about_the_articles_with_data(
    db_session: AsyncSession, mark: bool
) -> None:
    db = db_session
    project_id, article = await _with_data(db)
    change = {"title_abstract": "one_person", "full_text": "none"}
    preview = await _call_as(db, MANAGER, "POST", _path(project_id) + "/preview", change)
    assert preview.json()["data"] == {
        "title_abstract": {"decided_stay": 0, "reopen": 0, "stop_waiting": 0},
        "full_text": {"decided_stay": 0, "reopen": 0, "stop_waiting": 0},
        "affected": 2,
        "affected_titles": ["Appraised", "Extracted"],
    }

    async def put(confirmed: int | None) -> Any:
        body = _body() | {"confirmed_affected": confirmed, "mark_selected": mark}
        return await _call_as(db, MANAGER, "PUT", _path(project_id), body)

    for confirmed in (None, 3):
        refused = await put(confirmed)
        assert refused.status_code == 409, refused.text
        assert refused.json()["error"]["code"] == "SCREENING_CONFIRM_NEEDED"
        assert refused.json()["error"]["details"] == {"affected": 2}
        assert await _choices(db, project_id) == []
        assert await _in_scope(db, project_id, "external") == {article["Selected"]}
    assert (await put(2)).status_code == 200

    marked = {article["Extracted"], article["Appraised"]} if mark else set()
    outside = {article["Selected"]} | marked
    assert len(await _choices(db, project_id)) == 2
    assert await _in_scope(db, project_id, "included") == set()
    assert await _in_scope(db, project_id, "external") == outside
    groups = (await prisma_counts(db, project_id)).externally_selected_groups
    chosen_before = [
        (g.selected_on, g.count) for g in groups if g.source == "Chosen before screening in prumo"
    ]
    assert chosen_before == ([(None, 2)] if mark else [])
    rows = await _rows(db, project_id, MANAGER)
    assert {a for a, row in rows.items() if row.selected_elsewhere} == outside
    assert await _to_screen(db, project_id, MANAGER) == (1 if mark else 3)

    await _decide(db, project_id, article["Plain"], MANAGER, "include")
    assert await _in_scope(db, project_id, "included") == {article["Plain"]}
    assert await _in_scope(db, project_id, "external") == outside
    overview = await build_overview(db, project_id=project_id, user_id=MANAGER)
    assert (overview.extraction.in_scope, overview.quality.in_scope) == (1, 1)


async def _post_answer(db: AsyncSession, user: UUID, assignment: UUID) -> Any:
    path = f"/api/v1/screening/assignments/{assignment}/decisions"
    return await _call_as(db, user, "POST", path, {"decision": "include"})


async def test_the_first_answer_stores_one_person(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    article = await make_screening_article(db, project_id)
    [assignment] = await enroll_articles(db, project_id, [article], by=MANAGER)

    answered = await _post_answer(db, reviewer, assignment)

    assert answered.status_code == 200, answered.text
    assert answered.json()["data"]["status"] == "decided"
    assert await _choices(db, project_id) == [
        ("title_abstract", "one_person", reviewer),
        ("full_text", "one_person", reviewer),
    ]
    # The next answer finds the choice.
    again = await make_screening_article(db, project_id)
    await _decide(db, project_id, again, MANAGER, "exclude")
    assert len(await _choices(db, project_id)) == 2


async def test_a_first_answer_in_a_project_with_data_is_refused(db_session: AsyncSession) -> None:
    db = db_session
    project_id, article = await _with_data(db)
    [assignment] = await enroll_articles(db, project_id, [article["Plain"]], by=MANAGER)

    refused = await _post_answer(db, MANAGER, assignment)

    assert refused.status_code == 409, refused.text
    assert refused.json()["error"] == {
        "code": "SCREENING_CONFIRM_NEEDED",
        "message": "This project already has extraction data. A manager starts screening in "
        "Who decides.",
        "details": {"affected": 2},
    }
    assert await _choices(db, project_id) == []
    answers = select(func.count()).where(ScreeningDecision.assignment_id == assignment)
    assert (await db.execute(answers)).scalar_one() == 0


@pytest.mark.parametrize("write", ["undo", "arbitrate", "full_text_answer"])
async def test_only_a_title_abstract_answer_starts_screening(
    db_session: AsyncSession, write: str
) -> None:
    db = db_session
    project_id = await make_project(db)
    article = await make_screening_article(db, project_id)
    [assignment] = await enroll_articles(db, project_id, [article], by=MANAGER)
    answer = await add_decision(db, assignment, MANAGER, "include")
    [report] = await enroll_articles(db, project_id, [article], by=MANAGER, phase="full_text")
    service = ScreeningReviewService(db)
    ruling = ScreeningArbitrationCreate(decision="exclude", ruled_on_decision_ids=[answer])
    undo = ScreeningUndo(phase="title_abstract", decision_id=answer)

    with pytest.raises(ScreeningStateError) as refused:
        if write == "undo":
            await service.undo(project_id, MANAGER, undo)
        elif write == "arbitrate":
            await service.arbitrate(assignment, MANAGER, ruling)
        else:
            await service.decide(report, MANAGER, ScreeningDecisionCreate(decision="include"))

    assert refused.value.code == "SCREENING_NOT_CONFIGURED"
    assert await _choices(db, project_id) == []
