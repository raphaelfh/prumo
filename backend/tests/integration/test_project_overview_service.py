"""build_overview on real Postgres: the caller-scoped projection behind the Overview tab (roadmap spec 5.7)."""

from __future__ import annotations

import json
from collections import Counter
from functools import partial
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import event, func, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import NotFoundError
from app.main import app
from app.models.article import ArticleFile
from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.models.screening import FULL_TEXT
from app.schemas.external_selection import ExternalSelectionWrite
from app.schemas.project_details import ProjectDetailsExpected, ProjectDetailsFields
from app.schemas.project_overview import OverviewProtocol, ProjectOverviewRead
from app.services import external_selection_service as selection
from app.services.project_details_service import update_details
from app.services.project_overview_service import build_overview
from app.services.protocol_version_service import (
    VersionActor,
    latest_version_number,
    versioned_write,
)
from tests.integration.conftest import clone_charms
from tests.integration.fixtures.review_scope import (
    MANAGER,
    ReviewScope,
    build_review_scope,
    turn_full_text_off,
)
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.export_fixtures import make_run
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.test_duplicate_answers import _articles, _wait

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

    assert (view.references.total, view.references.removed_duplicates) == (8, 1)
    assert view.screening.configured is True
    assert view.screening.not_enrolled == 1
    ta = view.screening.title_abstract
    assert ta is not None
    assert (ta.team.enrolled, ta.team.decided) == (6, 6)
    ft = view.full_text.progress
    assert ft is not None
    assert (ft.team.enrolled, ft.team.decided) == (5, 4)
    assert view.full_text.enabled is True
    assert view.full_text.awaiting_send == 1
    assert view.full_text.missing_pdfs == 5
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
    assert view.screening.title_abstract is None
    assert view.screening.not_enrolled == 1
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
    assert view.full_text.awaiting_send == 0
    assert view.full_text.missing_pdfs is None and view.full_text.progress is None
    assert view.extraction.in_scope == len(scope.title_abstract_includes)


async def test_missing_pdfs_counts_only_reports_without_a_main_file(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    for article_id, role in ((scope.inclusion_a, "MAIN"), (scope.inclusion_b, "SUPPLEMENT")):
        db_session.add(
            ArticleFile(
                project_id=scope.project_id,
                article_id=article_id,
                file_type="pdf",
                storage_key=f"{scope.project_id}/{article_id}.pdf",
                file_role=role,
            )
        )
    await db_session.flush()

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.full_text.missing_pdfs == 4  # five live full-text reports, one with a MAIN file
    # Parity with the records list the Missing PDFs shortcut counts over (has_pdf false).
    rows = await _records(db_session, MANAGER, scope.project_id, "full_text")
    assert view.full_text.missing_pdfs == sum(1 for row in rows if not row["has_pdf"])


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
    await _run(
        db_session, scope, template, scope.never_enrolled, ExtractionRunStage.FINALIZED.value
    )

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.extraction.active_templates == 1
    assert (view.extraction.in_scope, view.extraction.published) == (
        2,
        1,
    )  # never_enrolled is out of scope
    assert (view.quality.active_templates, view.quality.published) == (0, 0)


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
        needed_missing=5,
        needed_total=9,
        to_register=2,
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
            enrolled = sum(n for status, n in counts.items() if status != "not_enrolled")
            assert (card.team.decided, card.team.enrolled) == (decided, enrolled), (user, phase)
            if card.personal is None:
                assert user == scope.viewer
                continue
            assert card.personal.to_screen == counts["to_screen"] - held, (user, phase)
            assert (card.personal.conflicts_for_you or 0) == counts["conflict"], (user, phase)


async def test_an_unknown_project_is_not_found(db_session: AsyncSession) -> None:
    with pytest.raises(NotFoundError):
        await _overview(db_session, MANAGER, uuid4())


async def test_an_externally_selected_never_enrolled_report_is_not_waiting_for_enrolment(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    before = await _overview(db_session, MANAGER, scope.project_id)
    assert before.screening.not_enrolled == 1

    await selection.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        ExternalSelectionWrite(article_ids=[scope.never_enrolled], source="Hand search"),
    )
    after = await _overview(db_session, MANAGER, scope.project_id)

    assert after.screening.not_enrolled == 0
    assert after.next_action is None or after.next_action.label_key != "enroll_references"


async def test_a_selected_record_is_never_taken_off_the_enrolment_figure_twice(
    db_session: AsyncSession,
) -> None:
    """Selected, enrolled and unanswered: PRISMA calls it external, the figure only enrolled."""
    scope = await build_review_scope(db_session)
    fresh = await make_screening_article(db_session, scope.project_id, title="Fresh")
    await enroll_articles(db_session, scope.project_id, [fresh], by=MANAGER)
    await selection.select_articles(
        db_session,
        scope.project_id,
        MANAGER,
        ExternalSelectionWrite(article_ids=[fresh], source="Hand search"),
    )

    view = await _overview(db_session, MANAGER, scope.project_id)

    assert view.screening.not_enrolled == 1


#: Statements one Overview read may issue. Measured at 33 on a project with TA + full-text screening
#: and the seeded templates, for 2 and for 12 articles alike: ``assignment_states`` is four
#: reads at title/abstract and five at full text, never one per article, and the protocol numbers
#: are three (latest version, history, project row).
# 34, not the measured 33: headroom for a read added later; ``large == small`` is the real guard.
OVERVIEW_STATEMENT_BOUND = 34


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
