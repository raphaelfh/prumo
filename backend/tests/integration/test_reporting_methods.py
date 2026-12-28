"""Methods facts: stored rows only, the diagram's own counts, blind to peer state."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from uuid import UUID, uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.screening import ScreeningOrder, ScreeningPolicy
from app.models.screening_term import ScreeningTerm, ScreeningTermRun
from app.repositories.search_suggestion_repository import SearchSuggestionRepository
from app.schemas.external_selection import ExternalSelectionWrite
from app.services import external_selection_service as selection
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_rules import RULE_VERSION
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    remove_duplicate,
    set_policy,
    withdraw_decision,
)
from tests.integration.helpers.search_events import (
    add_event,
    add_run,
    add_search,
    withdraw_search,
)
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = pytest.mark.asyncio

MANAGER = SEED.primary_profile


async def _facts(db: AsyncSession, project_id: UUID, profile: UUID = MANAGER) -> tuple[int, dict]:
    async with client_as(str(profile), db) as client:
        resp = await client.get(f"/api/v1/projects/{project_id}/reporting/methods")
    return resp.status_code, resp.json()


async def test_facts_report_reviewers_sources_and_the_same_counts_as_prisma(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)
    status, body = await _facts(db_session, scope.project_id)
    assert status == 200
    facts = body["data"]
    # Kept one release: a page loaded before it reads "not recorded", never "undefined".
    retired = ("title_abstract_reviewers", "full_text_reviewers", "arbitrators")
    assert [facts[key] for key in retired] == [None, None, 0]
    assert sum(s["count"] for s in facts["sources"]) == facts["counts"]["identified_total"]
    assert all(s["first_imported"] and s["last_imported"] for s in facts["sources"])
    assert facts["reports_not_retrieved"] == facts["counts"]["reports_not_retrieved"]
    assert facts["full_text_in_progress"] == facts["counts"]["full_text_in_progress"]
    async with client_as(str(MANAGER), db_session) as client:
        prisma = (await client.get(f"/api/v1/projects/{scope.project_id}/prisma")).json()["data"]
    assert facts["counts"] == prisma


async def _pubmed_source_of_a_matched_ris_article(db: AsyncSession, *, logged: bool) -> dict:
    """Two RIS articles, one of them matched by a PubMed run: the Methods ``pubmed`` source."""
    project_id = await make_project(db)
    matched, _ = [
        await make_screening_article(db, project_id, ingestion_source="RIS") for _ in range(2)
    ]
    search = await add_search(db, project_id, "pubmed") if logged else None
    run = await add_run(db, project_id, "pubmed", search=search)
    await add_event(db, run, matched, "updated", "11" if logged else None, "11")
    _, body = await _facts(db, project_id)
    [pubmed, ris] = body["data"]["sources"]
    assert (pubmed["source"], pubmed["count"], ris["source"], ris["count"]) == (
        "pubmed", 1, "ris", 2,
    )  # fmt: skip
    return pubmed


async def test_a_match_in_an_old_project_has_no_import_date(db_session: AsyncSession) -> None:
    pubmed = await _pubmed_source_of_a_matched_ris_article(db_session, logged=False)
    assert (pubmed["first_imported"], pubmed["last_imported"]) == (None, None)


async def test_a_match_of_a_logged_run_has_its_dates(db_session: AsyncSession) -> None:
    before = await _clock(db_session)
    pubmed = await _pubmed_source_of_a_matched_ris_article(db_session, logged=True)
    after = await _clock(db_session)
    first, last = (datetime.fromisoformat(pubmed[k]) for k in ("first_imported", "last_imported"))
    # One event, stamped by this process; the articles carry the transaction's start.
    assert first == last
    assert before - timedelta(seconds=5) < first < after + timedelta(seconds=5)


async def test_dedup_bases_explain_the_removed_duplicates(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    _, body = await _facts(db_session, scope.project_id)
    facts = body["data"]
    assert facts["counts"]["duplicates_removed"] == 1
    assert facts["dedup_bases"] == [{"basis": "manual", "count": 1}]


async def test_dedup_basis_is_the_current_verdict_not_a_superseded_later_one(
    db_session: AsyncSession,
) -> None:
    """A later duplicate verdict that a still later ``distinct`` supersedes must not win."""
    scope = await build_review_scope(db_session)
    for verdict, basis in (("duplicate", "doi"), ("distinct", "doi")):
        db_session.add(
            ArticleDuplicateVerdict(
                project_id=scope.project_id,
                article_id=scope.removed_duplicate,
                kept_article_id=scope.inclusion_b,
                verdict=verdict,
                basis=basis,
                decided_by=MANAGER,
            )
        )
        await db_session.flush()
    _, body = await _facts(db_session, scope.project_id)
    facts = body["data"]
    assert facts["counts"]["duplicates_removed"] == 1
    assert facts["dedup_bases"] == [{"basis": "manual", "count": 1}]


def _authors(facts: dict) -> tuple[int, int, int | None]:
    return (
        facts["duplicates_by_rule"],
        facts["duplicates_by_person"],
        facts["duplicate_rule_version"],
    )


async def _rule(
    db: AsyncSession, project_id: UUID, copy: UUID, kept: UUID, verdict: str, **author: object
) -> None:
    db.add(
        ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=copy,
            kept_article_id=kept,
            verdict=verdict,
            basis="pmid",
            **(author or {"decided_by": MANAGER}),
        )
    )
    await db.flush()


async def test_removals_are_told_apart_by_author_and_count_once_in_prisma(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    kept, copy, third = [
        await make_screening_article(db, project_id, title=title, pmid=pmid)
        for title, pmid in (("Kept", "77"), ("Copy", "77"), ("Third", None))
    ]
    _, before = await _facts(db, project_id)
    assert _authors(before["data"]) == (0, 0, None)

    service = DuplicateCheckService(db)
    for _ in range(2):
        await service.request(project_id)
        await db.commit()
        await service.run(project_id)
    _, body = await _facts(db, project_id)
    assert _authors(body["data"]) == (1, 0, RULE_VERSION)
    assert body["data"]["counts"]["duplicates_removed"] == 1
    assert body["data"]["dedup_bases"] == [{"basis": "pmid", "count": 1}]

    await _rule(db, project_id, third, kept, "duplicate")
    _, body = await _facts(db, project_id)
    assert _authors(body["data"]) == (1, 1, RULE_VERSION)
    assert body["data"]["counts"]["duplicates_removed"] == 2

    await _rule(db, project_id, copy, kept, "cleared")
    _, body = await _facts(db, project_id)
    assert _authors(body["data"]) == (0, 1, None)
    assert body["data"]["counts"]["duplicates_removed"] == 1


async def test_a_record_ruled_twice_counts_once_and_the_newest_rule_version_is_named(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c, d = [await make_screening_article(db, project_id) for _ in range(4)]
    await _rule(db, project_id, c, a, "duplicate", rule="pmid", rule_version=2, score=1.0)
    await _rule(db, project_id, b, a, "duplicate", rule="pmid", rule_version=1, score=1.0)
    await _rule(db, project_id, d, a, "duplicate", rule="pmid", rule_version=3, score=1.0)
    await _rule(db, project_id, d, b, "duplicate")

    _, body = await _facts(db, project_id)

    assert _authors(body["data"]) == (2, 1, 2)
    assert body["data"]["counts"]["duplicates_removed"] == 3


async def test_full_text_off_is_not_recorded(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)
    _, body = await _facts(db_session, scope.project_id)
    facts = body["data"]
    assert facts["full_text"]["decided_by_one"] == facts["full_text"]["waiting"] == 0
    assert facts["reports_not_retrieved"] is None
    assert facts["full_text_in_progress"] is None


async def test_empty_project_has_empty_facts(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    _, body = await _facts(db_session, project_id)
    facts = body["data"]
    assert facts["sources"] == [] and facts["dedup_bases"] == []
    assert facts["external_groups"] == []
    assert facts["title_abstract"]["waiting"] == 0
    assert facts["searches_without_records"] == []


async def test_viewer_reads_the_same_facts_as_the_manager(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    viewer_status, viewer = await _facts(db_session, scope.project_id, scope.viewer)
    _, manager = await _facts(db_session, scope.project_id)
    assert viewer_status == 200 and viewer["data"] == manager["data"]


async def test_non_member_is_refused(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    status, _ = await _facts(db_session, project_id, SEED.outsider_profile)
    assert status in (403, 404)


async def test_facts_of_another_project_never_leak(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    mine = await make_project(db_session)
    _, body = await _facts(db_session, mine)
    facts = body["data"]
    assert facts["sources"] == [] and facts["counts"]["identified_total"] == 0
    assert scope.project_id != mine


async def test_reviewer_facts_are_blind_to_a_peer_decision(db_session: AsyncSession) -> None:
    """Pending -> conflict (a peer disagrees) moves nothing a reviewer reads."""
    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    await set_policy(db_session, project_id, title_abstract="two_people")
    articles = [await make_screening_article(db_session, project_id) for _ in range(2)]
    assignments = await enroll_articles(db_session, project_id, articles, by=MANAGER)

    await add_decision(db_session, assignments[0], a, "include")  # peer b still pending
    pending_status, pending = await _facts(db_session, project_id, a)

    await add_decision(db_session, assignments[0], b, "exclude", reason="Not ML")  # conflict
    conflict_status, conflict = await _facts(db_session, project_id, a)

    assert pending_status == conflict_status == 200
    assert pending["data"] == conflict["data"]
    counts = pending["data"]["counts"]
    assert (counts["screened"], counts["not_yet_screened"], counts["screened_decided"]) == (1, 1, 0)
    assert not {"pending", "conflict", "in_conflict"} & set(pending["data"])


async def _clock(db: AsyncSession) -> datetime:
    return (await db.execute(text("SELECT clock_timestamp()"))).scalar_one()


async def _save(db: AsyncSession, project_id: UUID, fields: dict) -> None:
    async with client_as(str(MANAGER), db) as client:
        base = (await client.get(f"/api/v1/projects/{project_id}/protocol")).json()["data"]
        resp = await client.patch(
            f"/api/v1/projects/{project_id}/protocol",
            json={"base_version": base["base_version"], "fields": fields},
        )
    assert resp.status_code == 200, resp.text


async def _created_at(db: AsyncSession, project_id: UUID) -> dict[int, datetime]:
    rows = await db.execute(
        text("SELECT number, created_at FROM public.protocol_versions WHERE project_id = :p"),
        {"p": str(project_id)},
    )
    return dict(rows.tuples().all())


async def test_eligibility_changes_are_null_before_screening(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _save(db_session, project_id, {"eligibility_criteria": {"inclusion": ["adults"]}})

    _, body = await _facts(db_session, project_id)

    assert body["data"]["eligibility_changes_after_screening"] is None


async def test_eligibility_changes_after_screening_count_restores_not_funding(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await _save(db_session, project_id, {"eligibility_criteria": {"inclusion": ["adults"]}})
    began = await _clock(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person", at=began)
    await _save(db_session, project_id, {"eligibility_criteria": {"inclusion": ["children"]}})
    await _save(db_session, project_id, {"protocol_metadata": {"funding": "FAPESP"}})
    async with client_as(str(MANAGER), db_session) as client:
        base = (await client.get(f"/api/v1/projects/{project_id}/protocol")).json()["data"]
        restore = await client.post(
            f"/api/v1/projects/{project_id}/protocol/versions/2/restore",
            json={"base_version": base["base_version"]},
        )
    assert restore.status_code == 200, restore.text
    made = await _created_at(db_session, project_id)

    _, body = await _facts(db_session, project_id)

    changes = body["data"]["eligibility_changes_after_screening"]
    assert changes["count"] == 2
    assert [datetime.fromisoformat(d) for d in changes["dates"]] == [made[3], made[5]]
    assert datetime.fromisoformat(changes["recorded_from"]) == made[1]


async def test_no_recorded_history_is_told_apart_from_no_change(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    article = await make_screening_article(db_session, project_id)
    (assignment,) = await enroll_articles(db_session, project_id, [article], by=MANAGER)
    await add_decision(
        db_session, assignment, MANAGER, "include", created_at=await _clock(db_session)
    )

    _, body = await _facts(db_session, project_id)

    assert body["data"]["eligibility_changes_after_screening"] == {
        "count": 0,
        "dates": [],
        "recorded_from": None,
    }


async def _choose(db: AsyncSession, project_id: UUID, decides: str, at: datetime) -> None:
    """One title/abstract row, as a save that changes only that phase writes it."""
    db.add(
        ScreeningPolicy(
            project_id=project_id, phase="title_abstract", decides=decides, created_at=at
        )
    )
    await db.flush()


def _phase(
    by_one: int = 0,
    by_two: int = 0,
    waiting: int = 0,
    pair: int = 0,
    other: int = 0,
    changes: list[datetime] | None = None,
) -> dict:
    return {
        "decided_by_one": by_one,
        "decided_by_two": by_two,
        "waiting": waiting,
        "settled_by_pair": pair,
        "settled_by_other": other,
        "settled_after_merge": 0,
        "choice_changes": changes or [],
    }


def _read_phase(facts: dict) -> dict:
    return {
        **facts,
        "choice_changes": [datetime.fromisoformat(d) for d in facts["choice_changes"]],
    }


async def test_phase_facts_equal_a_recount_of_the_rows_after_one_two_one(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    now = await _clock(db)
    first, to_two, to_one = (now - timedelta(hours=h) for h in (5, 4, 1))
    await _choose(db, project_id, "one_person", first)
    await _choose(db, project_id, "two_people", to_two)
    articles = [await make_screening_article(db, project_id, title=f"Record {n}") for n in range(9)]
    (
        solo,
        by_pair,
        by_manager,
        agreed,
        was_waiting,
        differs,
        untouched,
        elsewhere,
        removed,
    ) = await enroll_articles(db, project_id, articles, by=MANAGER)

    async def answer(assignment: UUID, who: UUID, decision: str, hours: float) -> None:
        await add_decision(
            db,
            assignment,
            who,
            decision,
            reason="Not ML" if decision == "exclude" else None,
            created_at=now - timedelta(hours=hours),
        )

    await answer(solo, a, "include", 4.5)  # one person, before the change to two
    for assignment in (by_pair, by_manager, differs):
        await answer(assignment, a, "include", 3)
        await answer(assignment, b, "exclude", 3)
    await answer(agreed, a, "include", 3)
    await answer(agreed, b, "include", 3)
    await answer(was_waiting, a, "include", 3)  # waits for a second person until the change
    await answer(removed, a, "include", 4.5)
    await add_ruling(db, by_pair, a, "include")
    await add_ruling(db, by_manager, MANAGER, "exclude", reason="Not ML")
    await selection.select_articles(
        db,
        project_id,
        MANAGER,
        ExternalSelectionWrite(article_ids=[articles[7]], source="Registry"),
    )
    await remove_duplicate(db, project_id, articles[8], articles[0])
    await _choose(db, project_id, "one_person", to_one)

    _, body = await _facts(db, project_id)

    facts = body["data"]
    # solo and was_waiting; by_pair, by_manager and agreed; differs and untouched
    assert _read_phase(facts["title_abstract"]) == _phase(
        by_one=2, by_two=3, waiting=2, pair=1, other=1, changes=[to_two, to_one]
    )
    assert _read_phase(facts["full_text"]) == _phase()


async def test_full_text_has_its_own_figures_and_none_without_the_step(
    db_session: AsyncSession,
) -> None:
    scope = await build_review_scope(db_session)

    _, body = await _facts(db_session, scope.project_id)

    facts = body["data"]
    # Seven title/abstract includes, one of them removed; the unanswered report waits.
    assert _read_phase(facts["title_abstract"]) == _phase(by_one=6, waiting=1)
    # a, b, the exclusion and not retrieved by two; the conflict and the unread report wait.
    assert _read_phase(facts["full_text"]) == _phase(by_two=4, waiting=2)

    bare = await make_project(db_session)
    await set_policy(db_session, bare, title_abstract="one_person")
    article = await make_screening_article(db_session, bare)
    await enroll_articles(db_session, bare, [article], by=MANAGER, phase="full_text")
    _, body = await _facts(db_session, bare)
    assert _read_phase(body["data"]["full_text"]) == _phase()


async def test_waiting_does_not_move_when_a_held_record_becomes_a_second_look(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="two_people")
    articles = [await make_screening_article(db, project_id) for _ in range(2)]
    x, y = await enroll_articles(db, project_id, articles, by=MANAGER)

    await add_decision(db, x, a, "include", created_at=await _clock(db))
    await add_decision(db, x, b, "exclude", reason="Not ML", created_at=await _clock(db))
    assert await _title_abstract_phase(db, project_id, x) == "held"
    _, held = await _facts(db, project_id)

    for who in (a, b):  # each one's next answer releases their answer on x
        await add_decision(db, y, who, "include", created_at=await _clock(db))
    assert await _title_abstract_phase(db, project_id, x) == "conflict"
    _, released = await _facts(db, project_id)

    assert held["data"]["title_abstract"] == released["data"]["title_abstract"]
    assert _read_phase(released["data"]["title_abstract"]) == _phase(waiting=2)


def _settled(phase: dict) -> tuple[int, int]:
    return phase["settled_by_pair"], phase["settled_by_other"]


async def test_a_ruling_on_answers_that_agree_is_not_a_settled_difference(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="two_people")
    articles = [await make_screening_article(db, project_id) for _ in range(4)]
    own_maybe, ruled_maybe, two_maybes, other_maybes = await enroll_articles(
        db, project_id, articles, by=MANAGER
    )
    # One person's Maybe, answered while one person decided, settled by its author and by another.
    await _choose(db, project_id, "one_person", await _clock(db) - timedelta(minutes=90))
    for assignment, who in ((own_maybe, a), (ruled_maybe, MANAGER)):
        await add_decision(db, assignment, a, "maybe")
        await add_ruling(db, assignment, who, "include")
    for assignment, who in ((two_maybes, a), (other_maybes, MANAGER)):
        await add_decision(db, assignment, a, "maybe")
        await add_decision(db, assignment, b, "maybe")
        await add_ruling(db, assignment, who, "include")

    _, body = await _facts(db, project_id)

    phase = body["data"]["title_abstract"]
    assert (phase["decided_by_one"], phase["decided_by_two"]) == (2, 2)
    assert _settled(phase) == (0, 0)


async def test_at_full_text_a_report_found_later_is_not_a_difference_but_two_reasons_are(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="two_people", full_text="two_people")
    articles = [await make_screening_article(db, project_id) for _ in range(2)]
    for assignment in await enroll_articles(db, project_id, articles, by=MANAGER):
        for who in (a, b):
            await add_decision(db, assignment, who, "include")
    found_later, two_reasons = await enroll_articles(
        db, project_id, articles, by=MANAGER, phase="full_text"
    )
    for who, reason in ((a, "Not ML"), (b, "Wrong population")):
        await add_decision(db, found_later, who, "not_retrieved")
        await add_decision(db, two_reasons, who, "exclude", reason=reason)
    await add_ruling(db, found_later, MANAGER, "include")
    await add_ruling(db, two_reasons, a, "exclude", reason="Not ML")

    _, body = await _facts(db, project_id)

    phase = body["data"]["full_text"]
    assert phase["decided_by_two"] == 2
    assert _settled(phase) == (1, 0)


def _sorting(
    answers: int | None = None,
    sorted_answers: int | None = None,
    unrecorded: int | None = None,
    versions: list[int] | None = None,
) -> dict:
    return {
        "answers": answers,
        "sorted_answers": sorted_answers,
        "unrecorded": unrecorded,
        "versions": versions,
    }


async def _records(db: AsyncSession, project_id: UUID, count: int) -> list[UUID]:
    articles = [await make_screening_article(db, project_id) for _ in range(count)]
    return await enroll_articles(db, project_id, articles, by=MANAGER)


async def test_the_order_is_counted_from_the_stored_answers(db_session: AsyncSession) -> None:
    """One person decides, so the figures show at any time."""
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    nobody_chose = await _facts(db, project_id)
    assert nobody_chose[1]["data"]["sorting"] is None
    await set_policy(db, project_id, title_abstract="one_person", full_text="one_person")
    _, body = await _facts(db, project_id)
    assert body["data"]["sorting"] == _sorting(0, 0, 0, [])

    first, second, third, changed, old, undone, removed, _unread = await _records(db, project_id, 8)
    await add_decision(db, first, a, "include", sorting_version=0)
    await add_decision(db, second, a, "maybe", sorting_version=2)
    await add_decision(db, third, b, "exclude", sorting_version=1)
    before = await _clock(db) - timedelta(minutes=90)
    await add_decision(db, changed, a, "include", sorting_version=1, created_at=before)
    await add_decision(db, changed, a, "exclude", sorting_version=1)
    await add_decision(db, old, a, "exclude")
    taken_back = await add_decision(db, undone, a, "include", sorting_version=1)
    await withdraw_decision(db, undone, a, taken_back)
    await add_decision(db, removed, a, "include", sorting_version=1)
    [article] = (
        await db.execute(
            text("SELECT article_id FROM public.screening_assignments WHERE id = :i"),
            {"i": str(removed)},
        )
    ).scalars()
    kept = await make_screening_article(db, project_id)
    await remove_duplicate(db, project_id, article, kept)

    _, body = await _facts(db, project_id)
    assert body["data"]["title_abstract"]["waiting"] > 0
    assert body["data"]["sorting"] == _sorting(5, 3, 1, [1, 2])

    db.add(ScreeningOrder(project_id=project_id, person_id=a, is_on=False))
    await db.flush()
    _, off = await _facts(db, project_id)
    assert off["data"] == body["data"], "turned off later changes nothing"


async def test_two_people_get_no_figure_while_records_wait(db_session: AsyncSession) -> None:
    """Else it would tell one how far the other is."""
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="two_people")
    records = await _records(db, project_id, 50)
    for record in records:
        await add_decision(db, record, a, "include", sorting_version=0)
    _, none = await _facts(db, project_id, a)
    assert none["data"]["sorting"] == _sorting()

    for record in records:
        await add_decision(db, record, b, "exclude", sorting_version=1, created_at=await _clock(db))
    _, fifty = await _facts(db, project_id, a)
    assert fifty["data"] == none["data"]

    for record in records:
        await add_ruling(db, record, a, "include")
    _, done = await _facts(db, project_id, a)
    assert done["data"]["title_abstract"]["waiting"] == 0
    assert done["data"]["sorting"] == _sorting(100, 50, 0, [1])


async def _term_run(
    db: AsyncSession, project_id: UUID, who: UUID, *words: str, outcome: str | None = "done"
) -> UUID:
    now = await _clock(db)
    run = ScreeningTermRun(
        project_id=project_id,
        created_by=who,
        request_id=uuid4(),
        criteria_hash="h",
        engine={},
        prompt={},
        deadline=now + timedelta(minutes=5),
        finished_at=now if outcome else None,
        outcome=outcome,
        error_code="STOPPED" if outcome == "failed" else None,
        candidates=[{"term": word} for word in words],
    )
    db.add(run)
    await db.flush()
    return run.id


async def _choose_candidate(
    db: AsyncSession, project_id: UUID, who: UUID, run: UUID, candidate: int, kind: str = "used"
) -> None:
    word = {"term_id": uuid4(), "term": "ward", "term_key": "ward"} if kind == "used" else {}
    db.add(
        ScreeningTerm(
            project_id=project_id,
            person_id=who,
            kind=kind,
            run_id=run,
            candidate=candidate,
            **word,
        )
    )
    await db.flush()


async def test_suggested_key_terms_are_counted_and_one_used_twice_once(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    await set_policy(db, project_id, title_abstract="one_person")
    await _records(db, project_id, 1)
    await _term_run(db, project_id, a, outcome="nothing")
    await _term_run(db, project_id, a, outcome="failed")
    _, none = await _facts(db, project_id)
    assert none["data"]["term_suggestions"] is None

    first = await _term_run(db, project_id, a, "ward", "home", "care")
    second = await _term_run(db, project_id, b, "ward", "night")
    await _term_run(db, project_id, b, outcome=None)
    for run, who, candidate in ((first, a, 0), (first, a, 0), (first, a, 2), (second, b, 0)):
        await _choose_candidate(db, project_id, who, run, candidate)
    await _choose_candidate(db, project_id, a, first, 1, "dismissed")
    elsewhere = await make_project(db)
    await set_policy(db, elsewhere, title_abstract="one_person")
    other = await _term_run(db, elsewhere, a, "ward")
    await _choose_candidate(db, elsewhere, a, other, 0)

    _, body = await _facts(db, project_id)
    assert body["data"]["term_suggestions"] == {"suggested": 5, "used": 3}


async def test_two_people_get_no_count_of_key_terms_while_a_record_waits(
    db_session: AsyncSession,
) -> None:
    """It would move with a colleague's click. Managers get none either."""
    db = db_session
    project_id = await make_project(db)
    a = await add_member(db, project_id, "reviewer")
    b = await add_member(db, project_id, "reviewer")
    unset = await _term_run(db, project_id, b, "ward", "night")
    _, body = await _facts(db, project_id)
    assert body["data"]["term_suggestions"] is None, "nobody has chosen who decides"
    await set_policy(db, project_id, title_abstract="two_people")
    [record] = await _records(db, project_id, 1)
    await add_decision(db, record, a, "include")
    before = [await _facts(db, project_id, who) for who in (a, MANAGER)]
    assert before[0][1]["data"]["term_suggestions"] is None

    await _choose_candidate(db, project_id, b, unset, 0)
    after = [await _facts(db, project_id, who) for who in (a, MANAGER)]
    assert [body["data"] for _, body in after] == [body["data"] for _, body in before]

    await add_decision(db, record, b, "exclude")
    await add_ruling(db, record, a, "include")
    _, done = await _facts(db, project_id, a)
    assert done["data"]["title_abstract"]["waiting"] == 0
    assert done["data"]["term_suggestions"] == {"suggested": 2, "used": 1}


async def _title_abstract_phase(db: AsyncSession, project_id: UUID, assignment: UUID) -> str:
    states = await assignment_states(
        db,
        project_id=project_id,
        phase="title_abstract",
        policy=await load_policy(db, project_id),
    )
    return states[assignment].state.phase


async def _search_with_records(
    db: AsyncSession, project_id: UUID, search: UUID, *, count: int
) -> None:
    """A file of ``count`` new records imported for ``search``."""
    run = await add_run(db, project_id, "ris", search=search)
    for n in range(count):
        article = await make_screening_article(db, project_id, ingestion_source="RIS")
        await add_event(db, run, article, "inserted", f"{search}-{n}")


def _without(
    source: str,
    on: str,
    *,
    label: str | None = None,
    reported_count: int | None = None,
    reason: str | None = None,
) -> dict:
    return {
        "source": source,
        "label": label,
        "searched_on": on,
        "reported_count": reported_count,
        "reason": reason,
    }


async def test_searches_without_records_are_named_not_counted(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    embase = await add_search(db, project_id, "embase", reported_count=3)
    await _search_with_records(db, project_id, embase, count=3)
    _, before = await _facts(db, project_id)

    await add_search(
        db,
        project_id,
        "ictrp",
        searched_on=date(2026, 3, 1),
        reported_count=37,
        reason="No export",
    )
    await add_search(db, project_id, "lilacs", searched_on=date(2026, 2, 1), reported_count=0)
    pubmed = await add_search(
        db, project_id, "pubmed", searched_on=date(2026, 4, 1), reported_count=0, query="asthma"
    )
    await add_run(db, project_id, "pubmed", search=pubmed)

    _, body = await _facts(db, project_id)
    facts = body["data"]
    assert facts["searches_without_records"] == [
        _without("lilacs", "2026-02-01", reported_count=0),
        _without("ictrp", "2026-03-01", reported_count=37, reason="No export"),
        _without("pubmed", "2026-04-01", reported_count=0),
    ]
    assert [s["source"] for s in facts["sources"]] == ["embase"]
    assert facts["counts"] == before["data"]["counts"]


async def test_their_dates_do_not_reach_a_source_with_records(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    march = await add_search(db, project_id, "embase", searched_on=date(2026, 3, 5))
    await _search_with_records(db, project_id, march, count=1)
    await add_search(db, project_id, "embase", searched_on=date(2026, 5, 5), reported_count=0)

    _, body = await _facts(db, project_id)
    facts = body["data"]
    [embase] = facts["sources"]
    assert (embase["first_searched_on"], embase["last_searched_on"]) == ("2026-03-05",) * 2
    assert facts["searches_without_records"] == [_without("embase", "2026-05-05", reported_count=0)]


async def test_only_a_live_search_of_this_project_that_brought_nothing_is_named(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    gone = await add_search(db, project_id, "lilacs", reported_count=0)
    await withdraw_search(db, gone)
    # Failed before its first record: no zero and no reason, so nothing is known of it.
    failed = await add_search(db, project_id, "pubmed", reported_count=12, query="asthma")
    await add_run(db, project_id, "pubmed", search=failed)
    # Zero results, then a file came.
    later = await add_search(db, project_id, "scopus", reported_count=0)
    await _search_with_records(db, project_id, later, count=1)
    await add_search(db, await make_project(db), "wos", reported_count=0)
    # A repeat of an id that was not found is no record.
    repeated = await add_search(
        db, project_id, "other", label="Grey", reported_count=2, reason="Not found"
    )
    run = await add_run(db, project_id, "pubmed", search=repeated)
    for status in ("not_found", "duplicate_in_request"):
        await add_event(db, run, None, status, pmid="5")

    _, body = await _facts(db, project_id)

    assert body["data"]["searches_without_records"] == [
        _without("other", "2026-01-02", label="Grey", reported_count=2, reason="Not found")
    ]


async def test_methods_counts_the_register_as_a_source(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    article = await make_screening_article(db, project_id, ingestion_source="clinicaltrials")
    search = await add_search(db, project_id, "clinicaltrials", searched_on=date(2026, 3, 5))
    run = await add_run(db, project_id, "clinicaltrials", search=search)
    await add_event(db, run, article, "inserted", "NCT00000001", nct="NCT00000001")

    _, body = await _facts(db, project_id)

    [register] = body["data"]["sources"]
    assert (register["source"], register["count"], register["kind"]) == (
        "clinicaltrials", 1, "register",
    )  # fmt: skip
    assert register["first_searched_on"] == "2026-03-05"


async def test_methods_tell_the_terms_that_ai_offered(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    _, body = await _facts(db, project_id)
    assert body["data"]["search_term_suggestions"] == []

    runs = SearchSuggestionRepository(db)
    engine = {"provider": "openai", "model": "zz-model"}
    run_id = await runs.add(
        project_id=project_id,
        created_by=MANAGER,
        request_id=uuid4(),
        concept_id="c1",
        strategy_version=1,
        sends_question=False,
        engine=engine,
        prompt={"name": "p", "version": "v"},
        queue_seconds=300,
    )
    assert run_id is not None
    assert await runs.finish(
        project_id,
        run_id,
        outcome="done",
        candidates=[{"term": {"kind": "word", "text": "sepsis"}, "count": None}],
        snapshot={"engine": engine, "question_sent": False},
    )

    _, body = await _facts(db, project_id)
    assert body["data"]["search_term_suggestions"] == [
        {
            "model": "zz-model",
            "question_sent": False,
            "offered": 1,
            "accepted": 0,
            "dismissed": 0,
            "undecided": 1,
        }
    ]


async def test_methods_say_whether_every_live_search_holds_its_query(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)

    async def told() -> bool:
        _, body = await _facts(db, project_id)
        return body["data"]["every_search_has_query"]

    await add_search(db, project_id, "embase", withdrawn=True)
    await add_search(db, project_id, "pubmed", query="asthma", withdrawn=True)
    await add_search(db, await make_project(db), "pubmed", query="asthma")
    assert await told() is False

    await add_search(db, project_id, "pubmed", query="asthma")
    assert await told() is True

    await add_search(db, project_id, "embase")
    assert await told() is False
