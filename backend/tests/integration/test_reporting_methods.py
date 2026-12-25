"""Methods facts: stored rows only, the diagram's own counts, blind to peer state."""

from __future__ import annotations

from datetime import date, datetime, timedelta
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_duplicate import ArticleDuplicateVerdict
from app.models.project import ProjectMemberRole
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_rules import RULE_VERSION
from app.services.reporting_methods_service import _arbitrators
from tests.integration.conftest import SEED
from tests.integration.fixtures.review_scope import build_review_scope, turn_full_text_off
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    set_reviewer_count,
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
    assert facts["title_abstract_reviewers"] == 1
    assert facts["full_text_reviewers"] == 2
    assert facts["arbitrators"] >= 1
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


async def test_arbitrators_match_the_sql_function(db_session: AsyncSession) -> None:
    """The Python role set equals ``public.is_project_arbitrator`` for every role."""
    project_id = await make_project(db_session)  # one manager
    members = [
        await add_member(db_session, project_id, role.value)
        for role in ProjectMemberRole
        for _ in range(2)
    ]
    members.append(SEED.primary_profile)
    per_member = 0
    for user_id in members:
        ok = await db_session.execute(
            text("SELECT public.is_project_arbitrator(:p, :u)"),
            {"p": str(project_id), "u": str(user_id)},
        )
        per_member += 1 if ok.scalar_one() else 0
    assert per_member >= 2
    assert await _arbitrators(db_session, project_id) == per_member


async def test_full_text_off_is_not_recorded(db_session: AsyncSession) -> None:
    scope = await build_review_scope(db_session)
    await turn_full_text_off(db_session, scope.project_id)
    _, body = await _facts(db_session, scope.project_id)
    facts = body["data"]
    assert facts["full_text_reviewers"] is None
    assert facts["reports_not_retrieved"] is None
    assert facts["full_text_in_progress"] is None


async def test_empty_project_has_empty_facts(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    _, body = await _facts(db_session, project_id)
    facts = body["data"]
    assert facts["sources"] == [] and facts["dedup_bases"] == []
    assert facts["external_groups"] == []
    assert facts["title_abstract_reviewers"] is None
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
    await set_reviewer_count(db_session, project_id, 2)
    articles = [await make_screening_article(db_session, project_id) for _ in range(2)]
    assignments = await enroll_articles(db_session, project_id, articles, by=MANAGER)

    await add_decision(db_session, assignments[0], a, "include")  # peer b still pending
    pending_status, pending = await _facts(db_session, project_id, a)

    await add_decision(db_session, assignments[0], b, "exclude", reason="Not ML")  # conflict
    conflict_status, conflict = await _facts(db_session, project_id, a)

    assert pending_status == conflict_status == 200
    assert pending["data"] == conflict["data"]
    counts = pending["data"]["counts"]
    assert counts["screened"] == 2 and counts["screened_decided"] == 0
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
    article = await make_screening_article(db_session, project_id)
    await _save(db_session, project_id, {"eligibility_criteria": {"inclusion": ["adults"]}})
    began = await _clock(db_session)
    await enroll_articles(db_session, project_id, [article], by=MANAGER, enrolled_at=began)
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
    await enroll_articles(
        db_session, project_id, [article], by=MANAGER, enrolled_at=await _clock(db_session)
    )

    _, body = await _facts(db_session, project_id)

    assert body["data"]["eligibility_changes_after_screening"] == {
        "count": 0,
        "dates": [],
        "recorded_from": None,
    }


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
