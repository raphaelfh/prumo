"""build_overview on real Postgres: the caller-scoped projection behind the Overview tab (roadmap spec 5.7)."""

from __future__ import annotations

import json
from collections import Counter
from datetime import UTC, datetime
from functools import partial
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.main import app
from app.models.article import ArticleFile
from app.models.article_duplicate import ArticleDuplicateCheck
from app.models.extraction import (
    ExtractionEntityType,
    ExtractionField,
    ExtractionRun,
    ExtractionRunStage,
)
from app.models.extraction_versioning import TemplateKind
from app.models.screening import FULL_TEXT
from app.repositories.extraction_reviewer_ready_repository import (
    ExtractionReviewerReadyRepository,
)
from app.schemas.project_details import ProjectDetailsExpected, ProjectDetailsFields
from app.schemas.project_overview import OverviewProtocol, ProjectOverviewRead
from app.services.prisma_service import prisma_counts
from app.services.project_details_service import update_details
from app.services.project_overview_service import build_overview
from app.services.protocol_version_service import (
    VersionActor,
    latest_version_number,
    versioned_write,
)
from app.services.reporting_forms_methods import forms_facts
from app.services.template_create_service import create_blank_template
from app.services.template_versioning import TemplateVersionService, clone_template
from tests.integration.conftest import CHARMS_GLOBAL_ID, clone_charms
from tests.integration.fixtures.review_scope import (
    MANAGER,
    ReviewScope,
    build_review_scope,
    turn_full_text_off,
)
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.export_fixtures import make_run
from tests.integration.helpers.form_answers import answer_form
from tests.integration.helpers.qa_fixtures import GLOBAL_PROBAST_ID
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_duplicate_answers import _articles, _select, _wait

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]


async def _overview(db: AsyncSession, user: UUID, project_id: UUID) -> ProjectOverviewRead:
    return await build_overview(db, project_id=project_id, user_id=user)


async def _records(
    db: AsyncSession, user: UUID, project_id: UUID, phase: str
) -> list[dict[str, Any]]:
    try:
        async with client_as(str(user), db) as client:
            response = await client.get(
                f"/api/v1/projects/{project_id}/screening/records", params={"phase": phase}
            )
    finally:
        app.dependency_overrides.clear()
    assert response.status_code == 200, response.text
    return response.json()["data"]["rows"]


async def test_cards_on_the_eight_report_project(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    view = await _overview(db_session, scope.reviewer_1, scope.project_id)

    found = view.references
    assert (found.total, found.identified, found.removed_duplicates, found.unique) == (8, 8, 1, 7)
    assert view.screening.configured is True
    ta = view.screening.title_abstract
    assert ta is not None
    assert (ta.team.enrolled, ta.team.decided) == (7, 6)
    ft = view.full_text.progress
    assert ft is not None
    assert (ft.team.enrolled, ft.team.decided) == (6, 4)
    assert view.full_text.enabled is True
    assert view.full_text.missing_pdfs == 2  # no report has a file; four have an outcome
    assert (view.extraction.in_scope, view.quality.in_scope) == (2, 2)


async def test_personal_work_and_team_progress_are_separate_objects(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    manager = await _overview(db_session, MANAGER, scope.project_id)
    reviewer = await _overview(db_session, scope.reviewer_1, scope.project_id)
    viewer = await _overview(db_session, scope.viewer, scope.project_id)

    assert (
        reviewer.full_text.progress is not None and reviewer.full_text.progress.personal is not None
    )
    assert reviewer.full_text.progress.personal.conflicts_for_you == 1
    assert (
        manager.full_text.progress is not None and manager.full_text.progress.personal is not None
    )
    assert manager.full_text.progress.personal.conflicts_for_you == 1
    assert viewer.full_text.progress is not None and viewer.full_text.progress.personal is None
    assert (
        viewer.screening.title_abstract is not None
        and viewer.screening.title_abstract.personal is None
    )
    # The team figures are the same for every role.
    assert (
        viewer.full_text.progress.team
        == reviewer.full_text.progress.team
        == manager.full_text.progress.team
    )


async def _conflict_or_held(db: AsyncSession, *, conflict: bool) -> tuple[UUID, UUID]:
    """(project, a third reviewer) where a pair disagrees at full text, released or still held."""
    project_id = await make_project(db)
    r1, r2, r3 = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    await set_policy(db, project_id, title_abstract="one_person", full_text="two_people")
    article = await make_screening_article(db, project_id, title="Disputed")
    (ta,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, ta, r1, "include")
    (ft,) = await enroll_articles(db, project_id, [article], by=MANAGER, phase=FULL_TEXT)
    at = None if conflict else func.clock_timestamp()
    await add_decision(db, ft, r1, "include", created_at=at)
    await add_decision(db, ft, r2, "exclude", reason="Not ML", created_at=at)
    return project_id, r3


async def test_someone_outside_a_pair_cannot_tell_a_conflict_from_a_held_record(
    db_session: AsyncSession,
) -> None:
    in_conflict, outsider_conflict = await _conflict_or_held(db_session, conflict=True)
    held, outsider_held = await _conflict_or_held(db_session, conflict=False)

    seen_in_conflict = await _overview(db_session, outsider_conflict, in_conflict)
    seen_held = await _overview(db_session, outsider_held, held)

    assert seen_in_conflict.model_dump() == seen_held.model_dump()
    assert seen_in_conflict.next_action is None


async def test_each_of_two_reviewers_is_offered_their_own_conflict(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = [await add_member(db, project_id, "reviewer") for _ in range(3)]
    await set_policy(db, project_id, title_abstract="two_people")
    article = await make_screening_article(db, project_id, title="Disputed")
    (ta,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, ta, a, "include")
    await add_decision(db, ta, b, "exclude")

    for user, mine in ((a, 1), (b, 1), (c, 0)):
        view = await _overview(db, user, project_id)
        card = view.screening.title_abstract
        assert card is not None and card.personal is not None
        assert card.personal.conflicts_for_you == mine
        action = view.next_action.label_key if view.next_action else None
        assert action == ("resolve_conflicts" if mine else None)


async def test_an_unconfigured_project(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id, title="Alone")

    view = await _overview(db_session, MANAGER, project_id)

    assert view.screening.configured is False
    # The first answer chooses who decides, so the record waits for whoever can review.
    card = view.screening.title_abstract
    assert card is not None and card.personal is not None and card.personal.to_screen == 1
    assert view.full_text.enabled is False
    assert view.full_text.progress is None and view.full_text.missing_pdfs is None
    assert view.extraction.in_scope == 0
    assert view.next_action is not None and view.next_action.label_key == "plan_eligibility"


async def test_full_text_off_leaves_title_abstract_includes_in_scope(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.full_text.enabled is False
    assert view.full_text.missing_pdfs is None and view.full_text.progress is None
    assert view.extraction.in_scope == len(scope.title_abstract_includes)


async def _adults_only(db: AsyncSession, project_id: UUID) -> None:
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": '{"inclusion": ["Adults"]}', "p": str(project_id)},
    )


async def _attach(db: AsyncSession, project_id: UUID, article_id: UUID, role: str) -> None:
    db.add(
        ArticleFile(
            project_id=project_id,
            article_id=article_id,
            file_type="pdf",
            storage_key=f"{project_id}/{article_id}.pdf",
            file_role=role,
        )
    )
    await db.flush()


_DECIDED = {"included", "excluded", "maybe", "not_retrieved"}


async def test_missing_pdfs_counts_only_undecided_reports_without_a_main_file(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    me = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="one_person", full_text="one_person")
    await _adults_only(db, project_id)
    articles = [await make_screening_article(db, project_id, title=f"R{n}") for n in range(5)]
    for assignment in await enroll_articles(db, project_id, articles, by=MANAGER):
        await add_decision(db, assignment, me, "include")
    reports = await enroll_articles(db, project_id, articles, by=MANAGER, phase=FULL_TEXT)
    await add_decision(db, reports[0], me, "not_retrieved")
    await add_decision(db, reports[1], me, "include")
    await _attach(db, project_id, articles[2], "MAIN")
    await _attach(db, project_id, articles[3], "SUPPLEMENT")

    view = await _overview(db, me, project_id)

    assert view.full_text.missing_pdfs == 2
    # What can be read comes first.
    assert view.next_action is not None
    assert (view.next_action.label_key, view.next_action.count) == ("screen_full_text", 1)
    # Parity with the records list the link opens.
    rows = await _records(db, me, project_id, "full_text")
    listed = [row for row in rows if not row["has_pdf"] and row["status"] not in _DECIDED]
    assert view.full_text.missing_pdfs == len(listed)

    await add_decision(db, reports[2], me, "exclude", reason="Not ML")
    for user in (me, MANAGER):
        action = (await _overview(db, user, project_id)).next_action
        assert action is not None
        assert (action.label_key, action.count) == ("attach_missing_pdfs", 2)

    # Nobody can get them: the project goes on to what was included.
    await add_decision(db, reports[3], me, "not_retrieved")
    await add_decision(db, reports[4], me, "not_retrieved")
    view = await _overview(db, MANAGER, project_id)
    assert view.full_text.missing_pdfs == 0
    assert view.next_action is not None
    assert (view.next_action.label_key, view.next_action.count) == ("set_up_extraction", 1)


async def test_before_anyone_chose_who_decides_a_reviewer_is_sent_to_their_records(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    me = await add_member(db, project_id, "reviewer")
    viewer = await add_member(db, project_id, "viewer")
    articles = [await make_screening_article(db, project_id, title=f"R{n}") for n in range(3)]

    view = await _overview(db, me, project_id)
    assert view.screening.configured is False
    assert view.next_action is not None
    assert (view.next_action.label_key, view.next_action.count) == ("screen_title_abstract", 3)
    assert (await _overview(db, viewer, project_id)).screening.title_abstract is None

    # A form that was only opened changes nothing.
    template = (await clone_charms(db, project_id, MANAGER)).project_template_id
    run = await make_run(
        db, project_id=project_id, article_id=articles[0], template_id=template, profile_id=MANAGER
    )
    action = (await _overview(db, me, project_id)).next_action
    assert action is not None and action.label_key == "screen_title_abstract"

    # Where somebody extracts already, a first answer is refused: a manager starts screening.
    await answer_form(db, run)
    view = await _overview(db, me, project_id)
    assert view.screening.title_abstract is None
    assert view.next_action is None


async def test_my_answers_are_counted_and_tell_nothing_of_a_colleagues(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    me, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await set_policy(db, project_id, title_abstract="two_people")
    articles = [await make_screening_article(db, project_id, title=f"R{n}") for n in range(3)]
    assignments = await enroll_articles(db, project_id, articles, by=MANAGER)
    for assignment in assignments:
        await add_decision(db, assignment, me, "include", created_at=func.clock_timestamp())

    alone = await _overview(db, me, project_id)
    card = alone.screening.title_abstract
    assert card is not None and card.personal is not None
    assert (card.personal.to_screen, card.personal.answered_by_you) == (0, 3)
    assert (card.team.decided, card.team.enrolled) == (0, 3)
    assert alone.next_action is None

    # The colleague has just answered one otherwise: held, so nothing on my page moves.
    await add_decision(db, assignments[0], colleague, "exclude", created_at=func.clock_timestamp())
    assert (await _overview(db, me, project_id)).model_dump() == alone.model_dump()
    theirs = (await _overview(db, colleague, project_id)).screening.title_abstract
    assert theirs is not None and theirs.personal is not None
    assert theirs.personal.answered_by_you == 1


async def test_waiting_duplicates_are_a_managers_step_before_screening(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    await _adults_only(db, project_id)
    copies = await _articles(db, project_id, 2)
    await _wait(db, project_id, (copies[1], copies[0]))

    view = await _overview(db, MANAGER, project_id)
    assert view.references.duplicate_groups == 1
    assert view.next_action is not None
    assert (view.next_action.label_key, view.next_action.count) == ("compare_duplicates", 1)
    # Only a manager answers them.
    assert (await _overview(db, reviewer, project_id)).references.duplicate_groups is None


async def test_the_references_agree_with_prisma(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    found = (await _overview(db_session, MANAGER, scope.project_id)).references
    prisma = await prisma_counts(db_session, scope.project_id)

    assert found.identified == prisma.identified_total
    assert found.removed_duplicates == prisma.duplicates_removed
    assert found.unique == found.identified - found.removed_duplicates


async def _run(
    db: AsyncSession, scope: ReviewScope, template: UUID, article: UUID, stage: str
) -> None:
    run: ExtractionRun = await make_run(
        db,
        project_id=scope.project_id,
        article_id=article,
        template_id=template,
        profile_id=MANAGER,
    )
    run.stage = stage
    await db.flush()


async def test_published_counts_included_reports_with_a_finalized_run(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    template = (await clone_charms(db_session, scope.project_id, MANAGER)).project_template_id
    await _run(db_session, scope, template, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    await _run(db_session, scope, template, scope.inclusion_b, ExtractionRunStage.EXTRACT.value)
    await _run(db_session, scope, template, scope.unanswered, ExtractionRunStage.FINALIZED.value)

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.extraction.active_templates == 1
    assert (view.extraction.in_scope, view.extraction.published) == (
        2,
        1,
    )  # the unanswered report is out of scope
    assert (view.quality.active_templates, view.quality.published) == (0, 0)


async def test_reports_selected_outside_prumo_are_counted_apart(db_session: AsyncSession) -> None:
    """With Methods and the diagram they make one total: included by screening, and selected."""
    scope = await build_review_scope(db_session)
    template = (await clone_charms(db_session, scope.project_id, MANAGER)).project_template_id
    await _run(db_session, scope, template, scope.inclusion_a, ExtractionRunStage.FINALIZED.value)
    # One that screening included as well is counted once, as included.
    await _select(db_session, scope.project_id, scope.inclusion_a)
    for stage in (ExtractionRunStage.FINALIZED, ExtractionRunStage.EXTRACT):
        article = await make_screening_article(db_session, scope.project_id, title=stage.value)
        await _select(db_session, scope.project_id, article)
        await _run(db_session, scope, template, article, stage.value)

    card = (await _overview(db_session, MANAGER, scope.project_id)).extraction
    assert (card.in_scope, card.published) == (2, 1)
    assert (card.external_in_scope, card.external_published) == (2, 1)

    await _one_total(db_session, scope.project_id, included=2, outside=2)

    # Answered here as well, but without an inclusion: only the selection has them in the review.
    for article in (scope.awaiting_full_text, scope.unresolved, scope.not_retrieved):
        await _select(db_session, scope.project_id, article)
    await _select(db_session, scope.project_id, scope.full_text_exclusion)  # excluded stays out
    await _one_total(db_session, scope.project_id, included=2, outside=5)


async def _one_total(db: AsyncSession, project_id: UUID, *, included: int, outside: int) -> None:
    """The Overview, the PRISMA counts and Methods tell the same two parts of the review."""
    card = (await _overview(db, MANAGER, project_id)).extraction
    counts = await prisma_counts(db, project_id)
    by_screening = (
        counts.ta_included if counts.reports_included is None else counts.reports_included
    )
    assert (card.in_scope, card.external_in_scope) == (included, outside)
    assert (by_screening, counts.selected_outside) == (included, outside)
    assert sum(group.count for group in counts.selected_outside_groups) == outside
    assert (await forms_facts(db, project_id)).in_review == included + outside
    assert counts.invariant_violations == []


async def test_a_selected_report_without_an_inclusion_is_in_the_one_total(
    db_session: AsyncSession,
) -> None:
    """One person of two answered it, or both ended on Maybe and no full text follows."""
    db = db_session
    project_id = await make_project(db)
    people = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    await set_policy(db, project_id, title_abstract="two_people")
    articles = await _articles(db, project_id, 4)
    begun, maybe, kept, _ = await enroll_articles(db, project_id, articles, by=MANAGER)
    await add_decision(db, begun, people[0], "include")
    for person in people:
        await add_decision(db, maybe, person, "maybe")
        await add_decision(db, kept, person, "include")
    for article in articles:
        await _select(db, project_id, article)

    await _one_total(db, project_id, included=1, outside=3)


async def _runs_of(
    db: AsyncSession, project_id: UUID, articles: list[UUID], kind: TemplateKind
) -> list[ExtractionRun]:
    """The project's template of this kind, and a run of each report on it, open for answers."""
    extraction = kind == TemplateKind.EXTRACTION
    tool = await clone_template(
        db,
        project_id=project_id,
        global_template_id=CHARMS_GLOBAL_ID if extraction else GLOBAL_PROBAST_ID,
        user_id=MANAGER,
        kind=kind,
    )
    made = [
        await make_run(
            db,
            project_id=project_id,
            article_id=article,
            template_id=tool.project_template_id,
            profile_id=MANAGER,
            kind=kind,
        )
        for article in articles
    ]
    await _move(db, made, ExtractionRunStage.EXTRACT)
    return made


async def _move(db: AsyncSession, runs: list[ExtractionRun], stage: ExtractionRunStage) -> None:
    for run in runs:
        run.stage = stage.value
    await db.flush()


async def test_from_the_included_reports_to_reporting(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="one_person", full_text="none")
    await _adults_only(db, project_id)
    articles = [await make_screening_article(db, project_id, title=f"R{n}") for n in range(2)]
    for assignment in await enroll_articles(db, project_id, articles, by=MANAGER):
        await add_decision(db, assignment, reviewer, "include")

    async def step(user: UUID) -> tuple[str, int | None] | None:
        action = (await _overview(db, user, project_id)).next_action
        return action and (action.label_key, action.count)

    assert (await step(MANAGER), await step(reviewer)) == (("set_up_extraction", 2), None)

    extraction = await _runs_of(db, project_id, articles, TemplateKind.EXTRACTION)
    assert await step(MANAGER) == ("extract_reports", 2)
    assert await step(reviewer) == ("extract_reports", 2)
    # A colleague's mark moves nothing of a reviewer's; their own does.
    ready = ExtractionReviewerReadyRepository(db)
    await ready.upsert(run_id=extraction[0].id, reviewer_id=MANAGER, is_ready=True)
    assert (await step(MANAGER), await step(reviewer)) == (
        ("extract_reports", 1),
        ("extract_reports", 2),
    )
    await ready.upsert(run_id=extraction[0].id, reviewer_id=reviewer, is_ready=True)
    # Everybody finished it: whoever may compare the answers is told, a reviewer is not.
    assert (await step(MANAGER), await step(reviewer)) == (
        ("publish_extraction", 1),
        ("extract_reports", 1),
    )
    # Once answers are compared, nobody adds one: the report waits for no reviewer.
    extraction[1].stage = ExtractionRunStage.CONSENSUS.value
    await db.flush()
    assert await step(reviewer) is None
    assert await step(MANAGER) == ("publish_extraction", 2)
    extraction[1].stage = ExtractionRunStage.EXTRACT.value
    await db.flush()
    assert await step(reviewer) == ("extract_reports", 1)
    await ready.upsert(run_id=extraction[1].id, reviewer_id=reviewer, is_ready=True)
    # A manager is asked to answer only where nobody else does.
    assert (await step(MANAGER), await step(reviewer)) == (("publish_extraction", 2), None)

    await _move(db, extraction, ExtractionRunStage.FINALIZED)
    assert (await step(MANAGER), await step(reviewer)) == (("choose_quality_tool", 2), None)
    quality = await _runs_of(db, project_id, articles, TemplateKind.QUALITY_ASSESSMENT)
    assert await step(MANAGER) == ("assess_reports", 2)
    assert await step(reviewer) == ("assess_reports", 2)
    await _move(db, quality[:1], ExtractionRunStage.FINALIZED)
    # An assessment that is not published moves nothing but the count of those that wait.
    assert (await _overview(db, reviewer, project_id)).quality.incomplete == 1
    await _move(db, quality, ExtractionRunStage.FINALIZED)
    assert await step(MANAGER) == await step(reviewer) == ("open_reporting", 2)
    # Published with no answer at all: the Overview tells everybody that questions are left.
    view = await _overview(db, reviewer, project_id)
    assert (view.quality.published, view.quality.incomplete) == (2, 2)
    assert (view.extraction.published, view.extraction.incomplete) == (2, 0)

    # One selected outside prumo counts here as it does in Methods.
    [outside] = await _articles(db, project_id, 1)
    await _select(db, project_id, outside)
    run = await make_run(
        db,
        project_id=project_id,
        article_id=outside,
        template_id=quality[0].template_id,
        profile_id=MANAGER,
        kind=TemplateKind.QUALITY_ASSESSMENT,
    )
    await _move(db, [run], ExtractionRunStage.FINALIZED)
    stage = (await _overview(db, reviewer, project_id)).quality
    assert (stage.published, stage.external_published, stage.incomplete) == (2, 1, 3)
    forms = (await forms_facts(db, project_id)).forms
    assert [f.incomplete for f in forms if f.kind == "quality_assessment"] == [3]


@pytest.mark.parametrize("screened", [True, False])
async def test_what_was_selected_outside_prumo_is_done_before_reporting(
    db_session: AsyncSession, screened: bool
) -> None:
    """After the included ones in each stage; alone when every article was selected outside."""
    db = db_session
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    included: list[UUID] = []
    if screened:
        await set_policy(db, project_id, title_abstract="one_person", full_text="none")
        await _adults_only(db, project_id)
        included = [await make_screening_article(db, project_id, title="R")]
        [assignment] = await enroll_articles(db, project_id, included, by=MANAGER)
        await add_decision(db, assignment, reviewer, "include")
    outside = await _articles(db, project_id, 2)
    for article in outside:
        await _select(db, project_id, article)

    async def step(user: UUID) -> tuple[str, str, int | None, bool] | None:
        action = (await _overview(db, user, project_id)).next_action
        return action and (action.label_key, action.href, action.count, action.outside)

    form = ("set_up_extraction", "?tab=extraction&extractionTab=configuration")
    assert await step(MANAGER) == (*form, *((1, False) if screened else (2, True)))

    for kind, answer, publish, tab in (
        (TemplateKind.EXTRACTION, "extract_reports", "publish_extraction", "extraction"),
        (TemplateKind.QUALITY_ASSESSMENT, "assess_reports", "publish_quality", "quality"),
    ):
        runs = await _runs_of(db, project_id, [*included, *outside], kind)
        if screened:
            first = (answer, f"?tab={tab}&scope=included", 1, False)
            assert await step(MANAGER) == await step(reviewer) == first
            await _move(db, runs[:1], ExtractionRunStage.FINALIZED)
        link = f"?tab={tab}&scope=external"
        assert await step(MANAGER) == await step(reviewer) == (answer, link, 2, True)
        await ExtractionReviewerReadyRepository(db).upsert(
            run_id=runs[-1].id, reviewer_id=reviewer, is_ready=True
        )
        assert await step(MANAGER) == (publish, link, 1, True)
        assert await step(reviewer) == (answer, link, 1, True)
        await _move(db, runs, ExtractionRunStage.FINALIZED)
        if kind == TemplateKind.EXTRACTION:
            assert await step(MANAGER) == (
                "choose_quality_tool",
                "?tab=quality",
                2 + screened,
                False,
            )
            assert await step(reviewer) is None
    reporting = ("open_reporting", "?tab=prisma", 2 + screened, False)
    assert await step(MANAGER) == await step(reviewer) == reporting


async def test_reporting_is_not_next_while_screening_has_not_started(
    db_session: AsyncSession,
) -> None:
    """Articles with extraction work keep a reviewer from starting it; what was selected outside
    prumo and published does not finish the project."""
    db = db_session
    project_id = await make_project(db)
    people = [await add_member(db, project_id, role) for role in ("reviewer", "consensus")]
    outside = await _articles(db, project_id, 2)
    for article in outside:
        await _select(db, project_id, article)
    for kind in (TemplateKind.EXTRACTION, TemplateKind.QUALITY_ASSESSMENT):
        runs = await _runs_of(db, project_id, outside, kind)
        await _move(db, runs, ExtractionRunStage.FINALIZED)

    async def steps() -> list[str | None]:
        actions = [(await _overview(db, user, project_id)).next_action for user in people]
        return [action and action.label_key for action in actions]

    assert await steps() == ["open_reporting"] * 2
    [open_article] = await _articles(db, project_id, 1)
    [run] = await _runs_of(db, project_id, [open_article], TemplateKind.EXTRACTION)
    await answer_form(db, run)
    assert await steps() == [None, None]


async def test_what_a_colleague_did_on_an_article_selected_outside_prumo_changes_nothing_before_it_is_published(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    reviewer, colleague = [await add_member(db, project_id, "reviewer") for _ in range(2)]
    viewer = await add_member(db, project_id, "viewer")
    outside = await _articles(db, project_id, 2)
    for article in outside:
        await _select(db, project_id, article)
    runs = await _runs_of(db, project_id, outside, TemplateKind.EXTRACTION)

    async def read() -> list[ProjectOverviewRead]:
        return [await _overview(db, user, project_id) for user in (MANAGER, reviewer, viewer)]

    before = await read()
    assert before[2].next_action is None
    await ExtractionReviewerReadyRepository(db).upsert(
        run_id=runs[0].id, reviewer_id=colleague, is_ready=True
    )
    assert await read() == before


async def test_a_type_of_review_without_a_quality_tool_ends_with_extraction(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person", full_text="none")
    await _adults_only(db, project_id)
    article = await make_screening_article(db, project_id)
    [assignment] = await enroll_articles(db, project_id, [article], by=MANAGER)
    await add_decision(db, assignment, MANAGER, "include")
    runs = await _runs_of(db, project_id, [article], TemplateKind.EXTRACTION)
    await _move(db, runs, ExtractionRunStage.FINALIZED)

    async def step(review_type: str) -> tuple[bool | None, str | None]:
        await db.execute(
            text("UPDATE public.projects SET review_type = :t WHERE id = :p"),
            {"t": review_type, "p": str(project_id)},
        )
        db.expire_all()
        view = await _overview(db, MANAGER, project_id)
        return view.quality_tool_fits, view.next_action and view.next_action.label_key

    # Nobody chose this type: it is what a project starts with.
    assert await step("interventional") == (None, "choose_quality_tool")
    assert await step("diagnostic") == (True, "choose_quality_tool")
    assert await step("prognostic") == (False, "open_reporting")
    # A tool somebody chose all the same is used first.
    await _runs_of(db, project_id, [article], TemplateKind.QUALITY_ASSESSMENT)
    assert await step("prognostic") == (False, "assess_reports")


async def test_while_duplicates_are_looked_for_nobody_is_sent_to_screening(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    await _adults_only(db, project_id)
    await make_screening_article(db, project_id)
    check = ArticleDuplicateCheck(
        project_id=project_id, status="pending", requested_at=datetime.now(UTC)
    )
    db.add(check)
    await db.flush()

    async def read() -> tuple[bool, str | None]:
        view = await _overview(db, MANAGER, project_id)
        return (
            view.references.checking_duplicates,
            view.next_action and view.next_action.label_key,
        )

    assert await read() == (True, None)
    check.status, check.started_at = "running", datetime.now(UTC)
    await db.flush()
    assert await read() == (True, None)
    check.status, check.finished_at = "done", datetime.now(UTC)
    await db.flush()
    assert await read() == (False, "set_up_screening")


async def test_somebody_alone_is_sent_to_publish_what_they_finished(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    await set_policy(db, project_id, title_abstract="one_person", full_text="none")
    await _adults_only(db, project_id)
    articles = [await make_screening_article(db, project_id, title=f"R{n}") for n in range(2)]
    for assignment in await enroll_articles(db, project_id, articles, by=MANAGER):
        await add_decision(db, assignment, MANAGER, "include")
    ready = ExtractionReviewerReadyRepository(db)

    async def step() -> tuple[str, int | None] | None:
        action = (await _overview(db, MANAGER, project_id)).next_action
        return action and (action.label_key, action.count)

    for kind, answer, publish in (
        (TemplateKind.EXTRACTION, "extract_reports", "publish_extraction"),
        (TemplateKind.QUALITY_ASSESSMENT, "assess_reports", "publish_quality"),
    ):
        runs = await _runs_of(db, project_id, articles, kind)
        assert await step() == (answer, 2)
        await ready.upsert(run_id=runs[0].id, reviewer_id=MANAGER, is_ready=True)
        assert await step() == (publish, 1)
        await _move(db, runs[:1], ExtractionRunStage.FINALIZED)
        assert await step() == (answer, 1)
        await _move(db, runs, ExtractionRunStage.FINALIZED)


async def test_a_form_nobody_published_is_published_before_anybody_extracts(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person", full_text="none")
    article = await make_screening_article(db_session, project_id)
    [assignment] = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    await add_decision(db_session, assignment, MANAGER, "include")
    form = await create_blank_template(
        db_session, project_id=project_id, name="Mine", description=None, user_id=MANAGER
    )

    async def step() -> str | None:
        action = (await _overview(db_session, MANAGER, project_id)).next_action
        return action and action.label_key

    assert await step() == "set_up_extraction"  # it asks nothing yet
    section = await db_session.scalar(
        select(ExtractionEntityType.id).where(
            ExtractionEntityType.project_template_id == form.project_template_id
        )
    )
    db_session.add(
        ExtractionField(entity_type_id=section, name="n", label="Size", field_type="number")
    )
    await db_session.flush()
    assert await step() == "publish_form"

    await TemplateVersionService(db_session).republish(
        project_id=project_id,
        project_template_id=form.project_template_id,
        user_id=MANAGER,
    )
    assert await step() == "extract_reports"


@pytest.mark.parametrize(
    ("column", "written", "step"),
    [
        ("eligibility_criteria", {}, "plan_eligibility"),
        ("eligibility_criteria", {"exclusion": ["Animal studies"]}, "set_up_screening"),
        (
            "picots_config_ai_review",
            {"population": {"description": "Adults"}},
            "set_up_screening",
        ),
    ],
)
async def test_exclusion_criteria_or_the_question_are_a_plan(
    db_session: AsyncSession, column: str, written: dict[str, Any], step: str
) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id)
    await db_session.execute(
        text(f"UPDATE public.projects SET {column} = CAST(:w AS jsonb) WHERE id = :p"),
        {"w": json.dumps(written), "p": project_id},
    )

    view = await _overview(db_session, MANAGER, project_id)

    assert view.next_action is not None
    assert view.next_action.label_key == step
    assert view.protocol.question_written is ("population" in written)


async def test_protocol_counts(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.execute(
        text(
            "UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb), "
            "protocol_metadata = CAST(:m AS jsonb) WHERE id = :p"
        ),
        {
            "e": '{"inclusion": ["Adults"], "exclusion": ["Wrong population", "Not ML"]}',
            "m": '{"review_question": "Does X predict Y?", "databases": ["PubMed"]}',
            "p": str(project_id),
        },
    )

    view = await _overview(db_session, MANAGER, project_id)

    assert (view.protocol.inclusion_criteria, view.protocol.exclusion_reasons) == (1, 2)
    assert view.protocol.needed_total == 16
    assert view.protocol.needed_missing == 14
    assert view.protocol.to_register == 7


async def test_the_usual_reasons_are_not_protocol_counts(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person", full_text="one_person")

    view = await _overview(db_session, MANAGER, project_id)

    assert view.protocol.exclusion_reasons == 0


async def test_the_protocol_numbers_count_by_exact_text(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    picots = {
        "population": {
            "description": "Adults in intensive care",
            "inclusion": ["Adults", "adults"],
        },
        "outcomes": {"inclusion": ["Adults", "30-day  mortality"]},  # two spaces
        "timing": {
            "prediction_moment": {"exclusion": ["After discharge"]},
            "prediction_horizon": "",
        },
    }
    eligibility = {
        "inclusion": ["Adults ", "30-day mortality", " "],
        "exclusion": ["After discharge", "Not ML"],
    }
    metadata = {"review_question": "Does X predict Y?", "databases": ["PubMed"]}
    await db_session.execute(
        text(
            "UPDATE public.projects SET picots_config_ai_review = CAST(:s AS jsonb), "
            "eligibility_criteria = CAST(:e AS jsonb), "
            "protocol_metadata = CAST(:m AS jsonb) WHERE id = :p"
        ),
        {
            "s": json.dumps(picots),
            "e": json.dumps(eligibility),
            "m": json.dumps(metadata),
            "p": str(project_id),
        },
    )

    view = await _overview(db_session, MANAGER, project_id)

    assert (view.protocol.inclusion_criteria, view.protocol.exclusion_reasons) == (4, 2)
    assert (view.protocol.needed_missing, view.protocol.needed_total) == (13, 16)
    assert view.protocol.to_register == 7


async def test_the_protocol_numbers_come_from_the_protocol_module(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    project_id = await make_project(db_session)
    told = OverviewProtocol(
        inclusion_criteria=3,
        exclusion_reasons=1,
        question_written=True,
        needed_missing=5,
        needed_total=9,
        to_register=2,
        review_type="diagnostic",
    )

    async def told_counts(_db: AsyncSession, _project_id: UUID) -> OverviewProtocol:
        return told

    monkeypatch.setattr("app.services.project_overview_service.protocol_counts", told_counts)

    view = await _overview(db_session, MANAGER, project_id)

    assert view.protocol == told


async def test_figures_equal_the_records_list_statuses_for_every_role(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    fresh = await make_screening_article(db_session, scope.project_id, title="Fresh")
    (ta,) = await enroll_articles(db_session, scope.project_id, [fresh], by=MANAGER)
    await add_decision(db_session, ta, scope.reviewer_1, "include")
    await enroll_articles(db_session, scope.project_id, [fresh], by=MANAGER, phase=FULL_TEXT)
    # A possible duplicate at each phase, listed and not in the queue of whoever it waits for.
    copies = await _articles(db_session, scope.project_id, 2)
    await enroll_articles(db_session, scope.project_id, copies, by=MANAGER)
    sent = await _articles(db_session, scope.project_id, 2)
    for assignment in await enroll_articles(db_session, scope.project_id, sent, by=MANAGER):
        await add_decision(db_session, assignment, scope.reviewer_1, "include")
    await enroll_articles(db_session, scope.project_id, sent, by=MANAGER, phase=FULL_TEXT)
    await _wait(db_session, scope.project_id, (copies[1], copies[0]), (sent[1], sent[0]))

    for user in (MANAGER, scope.reviewer_1, scope.reviewer_2, scope.viewer):
        view = await _overview(db_session, user, scope.project_id)
        for phase, card in (
            ("title_abstract", view.screening.title_abstract),
            ("full_text", view.full_text.progress),
        ):
            assert card is not None
            rows = await _records(db_session, user, scope.project_id, phase)
            counts = Counter(row["status"] for row in rows)
            held = sum(row["held_as_duplicate"] for row in rows)
            assert held == (0 if user == scope.viewer else 1), (user, phase)
            decided = sum(counts[s] for s in ("included", "excluded", "maybe", "not_retrieved"))
            assert (card.team.decided, card.team.enrolled) == (decided, len(rows)), (user, phase)
            if card.personal is None:
                assert user == scope.viewer
                continue
            assert card.personal.to_screen == counts["to_screen"] - held, (user, phase)
            assert (card.personal.conflicts_for_you or 0) == counts["conflict"], (user, phase)


async def test_an_unknown_project_is_not_found(db_session: AsyncSession) -> None:
    with pytest.raises(NotFoundError):
        await _overview(db_session, MANAGER, uuid4())


#: Statements one Overview read may issue. Measured at 65 on a project with TA + full-text screening
#: and the seeded templates, for 2 and for 12 articles alike: ``assignment_states`` is five
#: reads at title/abstract and six at full text, never one per article, and the protocol numbers
#: are three (latest version, history, project row). ``by_index`` adds two around each read that
#: asks for removals, for the answers, for the rulings or for what was selected outside prumo.
# 66, not the measured 65: headroom for a read added later; ``large == small`` is the real guard.
OVERVIEW_STATEMENT_BOUND = 66


async def _statements(db: AsyncSession, user: UUID, project_id: UUID) -> int:
    seen: list[str] = []

    def record(_conn: Any, _cursor: Any, statement: str, *_rest: Any) -> None:
        seen.append(statement)

    event.listen(db.bind.sync_engine, "before_cursor_execute", record)  # type: ignore[union-attr]
    try:
        await build_overview(db, project_id=project_id, user_id=user)
    finally:
        event.remove(db.bind.sync_engine, "before_cursor_execute", record)  # type: ignore[union-attr]
    return len(seen)


async def _project_of(db: AsyncSession, articles: int) -> tuple[UUID, UUID]:
    project_id = await make_project(db)
    r1 = await add_member(db, project_id, "reviewer")
    r2 = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    ids = [await make_screening_article(db, project_id) for _ in range(articles)]
    ta = await enroll_articles(db, project_id, ids, by=MANAGER)
    ft = await enroll_articles(db, project_id, ids, by=MANAGER, phase=FULL_TEXT)
    for assignment in (*ta, *ft):
        await add_decision(db, assignment, r1, "include")
        await add_decision(db, assignment, r2, "include")
    return project_id, r1


async def _cut_versions(db: AsyncSession, project_id: UUID, titles: list[str]) -> None:
    """One saved protocol version per title, after the starting point."""
    previous = None
    for title in titles:
        await versioned_write(
            db,
            project_id,
            actor=VersionActor(user_id=MANAGER),
            write=partial(
                update_details,
                db,
                project_id=project_id,
                fields=ProjectDetailsFields(review_title=title),
                expected=ProjectDetailsExpected(review_title=previous),
            ),
        )
        previous = title
    assert await latest_version_number(db, project_id) == len(titles) + 1


async def test_statement_count_does_not_grow_with_the_articles_or_versions(
    db_session: AsyncSession,
) -> None:
    small_project, small_user = await _project_of(db_session, 2)
    large_project, large_user = await _project_of(db_session, 12)
    await _cut_versions(db_session, large_project, ["A", "B", "C", "D"])

    small = await _statements(db_session, small_user, small_project)
    large = await _statements(db_session, large_user, large_project)

    assert large == small
    assert large <= OVERVIEW_STATEMENT_BOUND
