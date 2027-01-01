"""PRISMA identification and screening counts, computed on read from real rows.

Imports run through ``PubmedImportService`` over ``fixture_client`` (the
three-record fixture, whatever ids were asked for), so the sync events the
counts read are the ones the importer really writes.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from httpx import Response
from sqlalchemy import delete, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.main import app
from app.models.article_author import ArticleSyncEvent, ArticleSyncRun
from app.models.article_duplicate import ArticleDuplicateVerdict
from app.repositories.article_repository import ArticleSyncRunRepository
from app.schemas.article_import import RisArticleRecord, RisImportFile, RisImportRequest
from app.schemas.prisma import PrismaCountsRead
from app.services import study_service
from app.services.article_ris_import_service import ArticleRisImportService
from app.services.prisma_service import prisma_counts
from app.services.pubmed_import_service import PubmedImportService
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    add_ruling,
    enroll_articles,
    make_screening_article,
    move_article,
    set_policy,
    withdraw_decision,
)
from tests.integration.helpers.search_events import (
    add_event,
    add_run,
    add_search,
    withdraw_search,
)
from tests.integration.helpers.shared_fixtures import (
    fixture_client,
    make_project,
    throwaway_project,
)

MANAGER = SEED.primary_profile
FOUND = ["42908551", "42875467", "42706533"]


async def _import(db: AsyncSession, project_id: UUID, pmids: list[str]) -> None:
    run = await ArticleSyncRunRepository(db).create_run(
        project_id=project_id,
        requested_by_user_id=MANAGER,
        source="pubmed",
        source_collection_key=None,
    )
    await PubmedImportService(db).run_import(
        project_id=project_id, sync_run_id=run.id, pmids=pmids, client=fixture_client()
    )


def _identified(counts: PrismaCountsRead) -> list[dict[str, Any]]:
    return [item.model_dump(include={"source", "count"}) for item in counts.identified]


async def _get_prisma(db: AsyncSession, user: UUID, project_id: UUID) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.get(f"/api/v1/projects/{project_id}/prisma")
    finally:
        app.dependency_overrides.clear()


async def test_pubmed_only_import_identified_equals_enrolled(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person")
    await _import(db_session, project_id, FOUND)

    counts = await prisma_counts(db_session, project_id)

    assert _identified(counts) == [{"source": "pubmed", "count": 3}]
    assert counts.identified_total == 3
    assert counts.duplicates_removed == 0
    assert (counts.screened, counts.not_yet_screened) == (0, 3)
    assert counts.records_not_found == 0
    assert counts.other_removed == 0


async def test_prisma_says_that_screening_has_not_begun(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    empty = await prisma_counts(db_session, project_id)
    for _ in range(2):
        await make_screening_article(db_session, project_id)

    before = await prisma_counts(db_session, project_id)
    await set_policy(db_session, project_id, title_abstract="one_person")
    after = await prisma_counts(db_session, project_id)

    assert (empty.screening_began, before.screening_began, after.screening_began) == (
        False,
        False,
        True,
    )
    assert (before.identified_total, before.other_removed, before.not_yet_screened) == (2, 2, 0)
    assert (after.identified_total, after.other_removed, after.not_yet_screened) == (2, 0, 2)


async def test_pubmed_matching_a_ris_article_counts_one_duplicate(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person")
    await make_screening_article(
        db_session,
        project_id,
        doi="https://doi.org/10.3389/FENDO.2026.1959304",
        ingestion_source="RIS",
    )
    await _import(db_session, project_id, ["42908551"])

    counts = await prisma_counts(db_session, project_id)

    assert _identified(counts) == [
        {"source": "pubmed", "count": 1},
        {"source": "ris", "count": 1},
    ]
    assert counts.identified_total == 2
    assert counts.duplicates_removed == 1
    assert counts.not_yet_screened == 1


async def test_unchanged_pubmed_record_counts_like_a_resolved_one(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(
        db_session,
        project_id,
        pmid="42706533",
        ingestion_source="RIS",
        abstract="A",
        mesh_terms=["M"],
        pmcid="PMC1",
        keywords=["k"],
        article_type="Letter",
        language="eng",
        volume="1",
        issue="2",
        pages="3",
    )
    await _import(db_session, project_id, ["42706533"])  # complete: recorded unchanged

    counts = await prisma_counts(db_session, project_id)

    assert _identified(counts) == [
        {"source": "pubmed", "count": 1},
        {"source": "ris", "count": 1},
    ]
    assert counts.duplicates_removed == 1
    assert counts.records_not_found == 0


async def test_reimporting_the_same_file_changes_nothing(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _import(db_session, project_id, FOUND)
    first = await prisma_counts(db_session, project_id)

    await _import(db_session, project_id, FOUND)

    assert await prisma_counts(db_session, project_id) == first


async def test_not_found_pmids_are_not_duplicates(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _import(db_session, project_id, ["42908551", "49999999", "49999999"])

    counts = await prisma_counts(db_session, project_id)

    assert counts.records_not_found == 1
    assert counts.duplicates_removed == 0
    assert counts.identified_total == 1


async def test_a_withdrawn_search_takes_its_not_found_records_with_it(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    search = await add_search(db_session, project_id, "pubmed")
    logged = await add_run(db_session, project_id, "pubmed", search=search)
    await add_event(db_session, logged, None, "not_found", "9", "9")
    assert (await prisma_counts(db_session, project_id)).records_not_found == 1

    await withdraw_search(db_session, search)
    assert (await prisma_counts(db_session, project_id)).records_not_found == 0

    unlogged = await add_run(db_session, project_id, "pubmed")
    await add_event(db_session, unlogged, None, "not_found", pmid="9")
    assert (await prisma_counts(db_session, project_id)).records_not_found == 1


async def test_imported_records_wait_to_be_screened(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person")
    await _import(db_session, project_id, FOUND)

    counts = await prisma_counts(db_session, project_id)

    assert counts.identified_total == 3
    assert counts.duplicates_removed == 0
    assert counts.other_removed == 0
    assert counts.not_yet_screened == 3


async def test_deleted_article_is_not_counted_as_not_found(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _import(db_session, project_id, FOUND)
    await db_session.execute(
        text(
            "DELETE FROM public.articles WHERE id = "
            "(SELECT id FROM public.articles WHERE project_id = :p LIMIT 1)"
        ),
        {"p": str(project_id)},
    )

    counts = await prisma_counts(db_session, project_id)

    assert counts.records_not_found == 0


async def test_moved_article_is_not_counted(db_session: AsyncSession) -> None:
    p = await make_project(db_session)
    q = await make_project(db_session)
    kept = await make_screening_article(db_session, p)
    moved = await make_screening_article(db_session, p)
    await enroll_articles(db_session, p, [kept, moved], by=MANAGER)
    await set_policy(db_session, p, title_abstract="one_person")
    await move_article(db_session, moved, to_project=q)

    in_p = await prisma_counts(db_session, p)
    in_q = await prisma_counts(db_session, q)

    assert (in_p.identified_total, in_p.not_yet_screened, in_p.other_removed) == (1, 1, 0)
    assert (in_q.identified_total, in_q.screened, in_q.other_removed) == (1, 0, 1)


async def test_screening_box_from_rows(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    articles = [await make_screening_article(db_session, project_id) for _ in range(4)]
    included, excluded, conflict, pending = await enroll_articles(
        db_session, project_id, articles, by=MANAGER
    )
    await set_policy(db_session, project_id, title_abstract="two_people")
    for reviewer in (a, b):
        await add_decision(db_session, included, reviewer, "include")
        await add_decision(db_session, excluded, reviewer, "exclude", reason="Not ML")
    await add_decision(db_session, conflict, a, "include")
    await add_decision(db_session, conflict, b, "exclude", reason="Not ML")
    await add_decision(db_session, pending, a, "include")

    counts = await prisma_counts(db_session, project_id)

    assert _identified(counts) == [{"source": "manual", "count": 4}]
    assert counts.screened == 4
    assert counts.sought_for_retrieval == 1
    assert counts.excluded == 1
    assert [r.model_dump() for r in counts.excluded_by_reason] == [{"reason": "Not ML", "count": 1}]
    assert counts.excluded_reasons_differ == 0
    assert counts.excluded_without_reason == 0


async def test_screened_counts_records_with_an_answer_or_a_ruling(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    articles = [await make_screening_article(db_session, project_id) for _ in range(3)]
    answered, ruled, _untouched = await enroll_articles(
        db_session, project_id, articles, by=MANAGER
    )
    await set_policy(db_session, project_id, title_abstract="two_people")
    first = await add_decision(db_session, answered, a, "include")
    await add_ruling(db_session, ruled, MANAGER, "include")

    counts = await prisma_counts(db_session, project_id)

    assert (counts.screened, counts.not_yet_screened, counts.other_removed) == (2, 1, 0)

    await withdraw_decision(db_session, answered, a, first)
    undone = await prisma_counts(db_session, project_id)

    assert (undone.screened, undone.not_yet_screened, undone.other_removed) == (1, 2, 0)
    assert undone.invariant_violations == []


async def test_reviewer_prisma_is_blind_to_a_peer_decision(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": '{"exclusion": ["Not ML"]}', "p": str(project_id)},
    )
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    articles = [await make_screening_article(db_session, project_id) for _ in range(2)]
    x, _y = await enroll_articles(db_session, project_id, articles, by=MANAGER)
    await set_policy(db_session, project_id, title_abstract="two_people")
    await study_service.set_reconciliation(db_session, project_id, True)

    async def decide(user: UUID, decision: str, reason: str | None = None) -> None:
        body: dict[str, Any] = {"decision": decision}
        if reason is not None:
            body["exclusion_reason"] = reason
        try:
            async with client_as(str(user), db_session) as client:
                response = await client.post(
                    f"/api/v1/screening/assignments/{x}/decisions", json=body
                )
        finally:
            app.dependency_overrides.clear()
        assert response.status_code == 200

    await decide(a, "include")
    snap1 = (await _get_prisma(db_session, a, project_id)).json()["data"]

    await decide(b, "exclude", "Not ML")  # X is now in conflict
    snap2 = (await _get_prisma(db_session, a, project_id)).json()["data"]

    assert (snap1["screened"], snap1["not_yet_screened"]) == (1, 1)
    assert snap1["screened_decided"] == 0
    assert snap1 == snap2
    # The study fields are outcome-only: verified, and nothing a peer decided moves them.
    assert snap1["studies_included"] == 0 and snap1["studies_reconciled_at"] is not None
    assert snap1["studies_reconciled_reports"] == snap1["studies_current_reports"] == 0


async def test_a_final_include_with_a_peer_pending_elsewhere_is_blind(
    db_session: AsyncSession,
) -> None:
    """A reviewer's study fields do not move when a peer decides on ANOTHER record (pending -> conflict)."""
    project_id = await make_project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:e AS jsonb) WHERE id = :p"),
        {"e": '{"exclusion": ["Not ML"]}', "p": str(project_id)},
    )
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    articles = [await make_screening_article(db_session, project_id) for _ in range(2)]
    final, other = await enroll_articles(db_session, project_id, articles, by=MANAGER)
    await set_policy(db_session, project_id, title_abstract="two_people")
    await study_service.set_reconciliation(db_session, project_id, True)
    await add_decision(db_session, final, a, "include")
    await add_decision(db_session, final, b, "include")  # the final record: outcome include
    await add_decision(db_session, other, a, "include")  # the peer include is still pending
    fields = (
        "studies_included", "studies_reconciled_at", "studies_reconciled_reports",
        "studies_current_reports",
    )  # fmt: skip

    before = (await _get_prisma(db_session, a, project_id)).json()["data"]
    await add_decision(db_session, other, b, "exclude", reason="Not ML")  # pending -> conflict
    after = (await _get_prisma(db_session, a, project_id)).json()["data"]

    assert before["studies_included"] == 1 == before["studies_current_reports"]
    assert {k: before[k] for k in fields} == {k: after[k] for k in fields}
    assert before["ta_included"] == after["ta_included"] == 1


async def test_prisma_route_guard(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id)
    outsider = await add_member(db_session, await make_project(db_session), "reviewer")

    member = await _get_prisma(db_session, MANAGER, project_id)
    refused = await _get_prisma(db_session, outsider, project_id)

    assert member.status_code == 200
    assert member.json()["data"]["other_removed"] == 1
    assert refused.status_code == 403


async def _ta_and_ft(
    db: AsyncSession, ta: list[str], sent: list[int], *, ft_count: int | None = 1
) -> tuple[UUID, list[UUID], list[UUID]]:
    """A project with solo TA decisions ``ta`` and FT assignments for ``sent`` (indexes into ``ta``).

    Returns the project, the TA assignment ids and the FT assignment ids.
    """
    project_id = await make_project(db)
    full_text = {None: "none", 1: "one_person", 2: "two_people"}[ft_count]
    await set_policy(db, project_id, title_abstract="one_person", full_text=full_text)
    articles = [await make_screening_article(db, project_id) for _ in ta]
    ta_ids = await enroll_articles(db, project_id, articles, by=MANAGER)
    for assignment_id, decision in zip(ta_ids, ta, strict=True):
        await add_decision(
            db, assignment_id, MANAGER, decision, reason="Not ML" if decision == "exclude" else None
        )
    ft_ids = await enroll_articles(
        db, project_id, [articles[i] for i in sent], by=MANAGER, phase="full_text"
    )
    return project_id, ta_ids, ft_ids


async def test_reports_box_adds_up_while_in_progress(db_session: AsyncSession) -> None:
    project_id, _, ft = await _ta_and_ft(
        db_session, ["include", "maybe", "include", "include"], sent=[0, 1, 2]
    )
    await add_decision(db_session, ft[0], MANAGER, "include")
    await add_decision(db_session, ft[1], MANAGER, "not_retrieved")

    counts = await prisma_counts(db_session, project_id)

    assert counts.sought_for_retrieval == 4
    assert counts.reports_not_retrieved == 1
    assert counts.reports_assessed == 1
    assert counts.reports_included == 1
    assert counts.reports_excluded_by_reason == []
    assert counts.full_text_in_progress is True
    # 1 not retrieved + 1 assessed + 1 pending + 1 ready (the unsent include)
    assert counts.sought_for_retrieval == 1 + 1 + 1 + 1


async def test_reports_box_adds_up_when_done(db_session: AsyncSession) -> None:
    project_id, _, ft = await _ta_and_ft(db_session, ["include", "maybe"], sent=[0, 1])
    await add_decision(db_session, ft[0], MANAGER, "exclude", reason="Wrong outcome")
    await add_decision(db_session, ft[1], MANAGER, "not_retrieved")

    counts = await prisma_counts(db_session, project_id)

    assert counts.full_text_in_progress is False
    assert counts.sought_for_retrieval == counts.reports_not_retrieved + counts.reports_assessed
    assert counts.reports_included == 0
    assert [r.model_dump() for r in counts.reports_excluded_by_reason or []] == [
        {"reason": "Wrong outcome", "count": 1}
    ]


async def test_flag_true_while_unsent_include_exists(db_session: AsyncSession) -> None:
    project_id, _, ft = await _ta_and_ft(db_session, ["include", "include"], sent=[0])
    await add_decision(db_session, ft[0], MANAGER, "include")

    counts = await prisma_counts(db_session, project_id)

    assert counts.full_text_in_progress is True


async def test_full_text_off_payload(db_session: AsyncSession) -> None:
    project_id, _, _ = await _ta_and_ft(
        db_session, ["include", "maybe", "exclude"], sent=[], ft_count=None
    )

    counts = await prisma_counts(db_session, project_id)

    assert counts.ta_included == 1
    assert counts.ta_maybe == 0  # with no full-text step a maybe waits for a ruling
    assert counts.reports_not_retrieved is None
    assert counts.reports_assessed is None
    assert counts.reports_excluded_by_reason is None
    assert counts.reports_included is None
    assert counts.full_text_in_progress is None


async def test_title_abstract_box_ignores_full_text_rows(db_session: AsyncSession) -> None:
    project_id, _, ft = await _ta_and_ft(db_session, ["include", "maybe", "exclude"], sent=[0, 1])
    before = await prisma_counts(db_session, project_id)

    await add_decision(db_session, ft[0], MANAGER, "exclude", reason="Wrong outcome")
    await add_decision(db_session, ft[1], MANAGER, "not_retrieved")
    after = await prisma_counts(db_session, project_id)

    ta_fields = {
        "screened", "excluded", "excluded_by_reason", "excluded_reasons_differ",
        "excluded_without_reason", "sought_for_retrieval", "ta_included", "ta_maybe",
        "screened_decided",
    }  # fmt: skip
    assert after.model_dump(include=ta_fields) == before.model_dump(include=ta_fields)


async def _pubmed_event(
    db: AsyncSession, project_id: UUID, article_id: UUID, pmid: str | None, status: str
) -> None:
    """One PubMed sync event linking ``pmid`` to ``article_id``, as the importer writes it."""
    run = await ArticleSyncRunRepository(db).create_run(
        project_id=project_id,
        requested_by_user_id=MANAGER,
        source="pubmed",
        source_collection_key=None,
    )
    db.add(
        ArticleSyncEvent(
            project_id=project_id,
            sync_run_id=run.id,
            article_id=article_id,
            status=status,
            event_payload={"pmid": pmid},
            processed_at=datetime.now(UTC),
        )
    )
    await db.flush()


async def test_cross_source_a_pubmed_match_of_a_ris_article(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    ris = await make_screening_article(db_session, project_id, pmid="11", ingestion_source="RIS")
    await _pubmed_event(db_session, project_id, ris, "11", "updated")

    counts = await prisma_counts(db_session, project_id)

    assert _identified(counts) == [
        {"source": "pubmed", "count": 1},
        {"source": "ris", "count": 1},
    ]
    assert counts.identified_total == 2
    assert counts.duplicates_removed == 1


async def test_cross_source_b_two_articles_same_pmid(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    ris = await make_screening_article(db_session, project_id, pmid="22", ingestion_source="RIS")
    pubmed = await make_screening_article(
        db_session, project_id, pmid="22", ingestion_source="PUBMED"
    )
    await _pubmed_event(db_session, project_id, pubmed, "22", "inserted")

    before = await prisma_counts(db_session, project_id)
    db_session.add(
        ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=ris,
            kept_article_id=pubmed,
            verdict="duplicate",
            basis="pmid",
            decided_by=MANAGER,
        )
    )
    await db_session.flush()
    after = await prisma_counts(db_session, project_id)

    assert (before.identified_total, before.duplicates_removed) == (2, 0)
    assert (after.identified_total, after.duplicates_removed, after.other_removed) == (2, 1, 1)


async def test_cross_source_c_pubmed_article_without_event(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await make_screening_article(db_session, project_id, pmid="33", ingestion_source="PubMed")

    counts = await prisma_counts(db_session, project_id)

    assert _identified(counts) == [{"source": "pubmed", "count": 1}]
    assert counts.duplicates_removed == 0
    assert counts.other_removed == 1


async def test_pubmed_article_linked_only_by_a_null_pmid_event_counts_once(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    article = await make_screening_article(db_session, project_id, ingestion_source="PubMed")
    await _pubmed_event(db_session, project_id, article, None, "inserted")

    counts = await prisma_counts(db_session, project_id)

    assert _identified(counts) == [{"source": "pubmed", "count": 1}]
    assert counts.duplicates_removed == 0


async def test_screened_decided_is_the_decided_set_and_invariants_hold(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    a = await add_member(db_session, project_id, "reviewer")
    b = await add_member(db_session, project_id, "reviewer")
    articles = [await make_screening_article(db_session, project_id) for _ in range(4)]
    included, excluded, conflict, pending = await enroll_articles(
        db_session, project_id, articles, by=MANAGER
    )
    await set_policy(db_session, project_id, title_abstract="two_people")
    for reviewer in (a, b):
        await add_decision(db_session, included, reviewer, "include")
        await add_decision(db_session, excluded, reviewer, "exclude", reason="Not ML")
    await add_decision(db_session, conflict, a, "include")
    await add_decision(db_session, conflict, b, "exclude", reason="Not ML")
    await add_decision(db_session, pending, a, "include")

    payload = (await _get_prisma(db_session, a, project_id)).json()["data"]

    assert payload["screened"] == 4
    assert payload["screened_decided"] == 2
    assert payload["screened_decided"] == payload["excluded"] + payload["sought_for_retrieval"]
    assert payload["invariant_violations"] == []  # identified_total == its parts


async def test_pending_and_conflict_projects_return_identical_payloads(
    db_session: AsyncSession,
) -> None:
    """Two projects that differ only in pending vs conflict are indistinguishable."""

    async def build(conflict: bool) -> dict[str, Any]:
        project_id = await make_project(db_session)
        a = await add_member(db_session, project_id, "reviewer")
        b = await add_member(db_session, project_id, "reviewer")
        articles = [await make_screening_article(db_session, project_id) for _ in range(2)]
        done, open_ = await enroll_articles(db_session, project_id, articles, by=MANAGER)
        await set_policy(db_session, project_id, title_abstract="two_people")
        for reviewer in (a, b):
            await add_decision(db_session, done, reviewer, "include")
        await add_decision(db_session, open_, a, "include")
        if conflict:
            await add_decision(db_session, open_, b, "exclude", reason="Not ML")
        return (await _get_prisma(db_session, a, project_id)).json()["data"]

    assert await build(conflict=False) == await build(conflict=True)


async def _verdict(
    db: AsyncSession, project_id: UUID, article: UUID, kept: UUID, *, verdict: str = "duplicate"
) -> None:
    db.add(
        ArticleDuplicateVerdict(
            project_id=project_id,
            article_id=article,
            kept_article_id=kept,
            verdict=verdict,
            basis="pmid",
            decided_by=MANAGER,
        )
    )
    await db.flush()


async def test_duplicates_removed_counts_a_record_once_whatever_links_it(
    db_session: AsyncSession,
) -> None:
    """Removal is by distinct record: two current verdicts on one article, a removed
    duplicate that is itself a survivor of another, and a superseded verdict each
    leave ``duplicates_removed`` equal to the number of removed ARTICLES."""
    project_id = await make_project(db_session)
    await set_policy(db_session, project_id, title_abstract="one_person")
    a, b, c, d = [
        await make_screening_article(db_session, project_id, ingestion_source="RIS")
        for _ in range(4)
    ]
    await enroll_articles(db_session, project_id, [c, d], by=MANAGER)
    await _verdict(db_session, project_id, a, b)  # A removed, kept B
    await _verdict(db_session, project_id, a, c)  # A again, kept C: still ONE record
    await _verdict(db_session, project_id, b, c)  # B removed, though it is A's survivor
    # D: removed, then re-ruled distinct (the later row supersedes the first)
    await _verdict(db_session, project_id, d, c)
    await _verdict(db_session, project_id, d, c, verdict="distinct")

    counts = await prisma_counts(db_session, project_id)

    assert counts.identified_total == 4
    assert counts.duplicates_removed == 2  # A and B, not 3 verdict rows
    assert counts.other_removed == 0
    assert counts.not_yet_screened == 2
    assert counts.invariant_violations == []


async def test_a_file_with_no_source_named_shows_its_copy(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    records = [
        RisArticleRecord(title="A new record", ris_fields={}),
        RisArticleRecord(title="Already from PubMed", pmid="42908551", ris_fields={}),
        RisArticleRecord(title="", ris_fields={}),
    ]
    body = RisImportRequest(
        records=records,
        first_index=0,
        file=RisImportFile(name="a.ris", sha256="a" * 64, total_records=3, import_id=uuid4()),
    )
    async with throwaway_project(session_factory) as pid:
        async with session_factory() as s:
            await _import(s, pid, ["42908551"])
        async with session_factory() as s:
            result = await ArticleRisImportService(s).import_batch(pid, MANAGER, body)
        assert (result.created, result.skipped, len(result.failed)) == (1, 1, 1)

        async with session_factory() as s:
            counts = await prisma_counts(s, pid)
            assert _identified(counts) == [
                {"source": "pubmed", "count": 1},
                {"source": "ris", "count": 2},
            ]
            assert (counts.duplicates_removed, counts.records_not_found) == (1, 0)
            # the scope in this WHERE is not optional: the database is shared
            await s.execute(
                delete(ArticleSyncRun).where(
                    ArticleSyncRun.project_id == pid, ArticleSyncRun.source == "ris"
                )
            )
            # Without its events the file is only the article it brought.
            assert _identified(await prisma_counts(s, pid))[1] == {"source": "ris", "count": 1}


async def test_prisma_shows_the_register_apart_from_databases(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    for source, channel, ids in (
        ("pubmed", "pubmed", {"pmid": "11"}),
        ("clinicaltrials", "clinicaltrials", {"nct": "NCT00000001"}),
    ):
        article = await make_screening_article(db_session, project_id, ingestion_source=channel)
        search = await add_search(db_session, project_id, source)
        run = await add_run(db_session, project_id, channel, search=search)
        await add_event(db_session, run, article, "inserted", next(iter(ids.values())), **ids)

    counts = await prisma_counts(db_session, project_id)

    lines = [line.model_dump(include={"source", "count", "kind"}) for line in counts.identified]
    assert lines == [
        {"source": "pubmed", "count": 1, "kind": "database"},
        {"source": "clinicaltrials", "count": 1, "kind": "register"},
    ]
    assert counts.identified_total == 2


async def test_a_study_not_returned_does_not_change_records_not_found(
    db_session: AsyncSession,
) -> None:
    """The figure counts PMIDs."""
    project_id = await make_project(db_session)
    pubmed = await add_run(db_session, project_id, "pubmed")
    await add_event(db_session, pubmed, None, "not_found", pmid="9")
    search = await add_search(db_session, project_id, "clinicaltrials")
    register = await add_run(db_session, project_id, "clinicaltrials", search=search)
    await add_event(db_session, register, None, "not_found", "NCT00000009", nct="NCT00000009")

    assert (await prisma_counts(db_session, project_id)).records_not_found == 1
