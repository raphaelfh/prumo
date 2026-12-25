"""POST /duplicates/verdicts over HTTP, on real Postgres (spec §8.3).

A refusal must leave no partial write. ``db_session`` keeps an endpoint's
flushed rows in its SAVEPOINT, so the rollback cases commit their setup first
and roll back after the request, as ``get_db`` closing the session does.
"""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicatePair, ArticleDuplicateVerdict
from app.models.extraction_instance import ExtractionInstance
from app.models.screening import ScreeningAssignment, ScreeningDecision
from app.repositories.duplicate_predicates import removed_duplicate
from app.repositories.duplicate_repository import DuplicateRepository
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_service import DuplicateService
from tests.factories.template_factory import TemplateFactory
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as, run_in_extract_at
from tests.integration.helpers.screening_fixtures import (
    add_decision,
    add_member,
    enroll_articles,
    make_screening_article,
    withdraw_decision,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
JAN_1 = datetime(2026, 1, 1, tzinfo=UTC)
LONG_TITLE = "Machine learning for sepsis prediction in adults"


def _path(project_id: UUID) -> str:
    return f"/api/v1/projects/{project_id}/duplicates/verdicts"


def _item(article_id: UUID, kept_article_id: UUID, verdict: str) -> dict[str, str]:
    return {
        "article_id": str(article_id),
        "kept_article_id": str(kept_article_id),
        "verdict": verdict,
    }


async def _post(
    db: AsyncSession, project_id: UUID, items: list[dict[str, Any]], *, user: UUID = MANAGER
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.post(_path(project_id), json={"items": items})
    finally:
        app.dependency_overrides.clear()


async def _write(db: AsyncSession, project_id: UUID, items: list[dict[str, Any]]) -> dict[str, int]:
    response = await _post(db, project_id, items)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _rows(db: AsyncSession, project_id: UUID) -> list[ArticleDuplicateVerdict]:
    stmt = (
        select(ArticleDuplicateVerdict)
        .where(ArticleDuplicateVerdict.project_id == project_id)
        .order_by(ArticleDuplicateVerdict.created_at, ArticleDuplicateVerdict.id)
    )
    return list((await db.execute(stmt)).scalars())


async def _check(db: AsyncSession, project_id: UUID) -> None:
    service = DuplicateCheckService(db)
    await service.request(project_id)
    await db.commit()
    await service.run(project_id)


async def _waiting(db: AsyncSession, project_id: UUID) -> list[tuple[UUID, UUID, bool, str]]:
    pair = ArticleDuplicatePair
    stmt = select(pair.article_id, pair.kept_article_id, pair.certain, pair.label).where(
        pair.project_id == project_id
    )
    return [tuple(row) for row in (await db.execute(stmt)).all()]


async def _open(db: AsyncSession, project_id: UUID) -> list[tuple[UUID, UUID]]:
    read = await DuplicateService(db).read(project_id)
    return [(p.article_id, p.kept_article_id) for p in read.open]


async def _is_removed(db: AsyncSession, article_id: UUID) -> bool:
    stmt = select(removed_duplicate(Article)).where(Article.id == article_id)
    return bool((await db.execute(stmt)).scalar_one())


async def _pmid_triple(db: AsyncSession, project_id: UUID) -> tuple[UUID, UUID, UUID]:
    return (
        await make_screening_article(db, project_id, title="A", pmid="77"),
        await make_screening_article(db, project_id, title="B", pmid="77"),
        await make_screening_article(db, project_id, title="C", pmid="77"),
    )


async def _start_extraction(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    template_id = await TemplateFactory(db, project_id, MANAGER).create()
    await run_in_extract_at(
        db, project_id=project_id, article_id=article_id, template_id=template_id
    )


async def _add_instance(db: AsyncSession, project_id: UUID, article_id: UUID) -> None:
    factory = TemplateFactory(db, project_id, MANAGER)
    template_id = await factory.create(name=f"t-{uuid4().hex[:8]}")
    entity_type_id = await factory.add_study_section(template_id, name="study")
    db.add(
        ExtractionInstance(
            project_id=project_id,
            article_id=article_id,
            template_id=template_id,
            entity_type_id=entity_type_id,
            label="Study",
            created_by=MANAGER,
        )
    )
    await db.flush()


async def _assignment_of(db: AsyncSession, project_id: UUID, article_id: UUID) -> UUID | None:
    stmt = select(ScreeningAssignment.id).where(
        ScreeningAssignment.project_id == project_id, ScreeningAssignment.article_id == article_id
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def test_non_manager_is_403(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, _ = await _pmid_triple(db, project_id)
    reviewer = await add_member(db, project_id, "reviewer")
    outsider = await add_member(db, await make_project(db), "manager")

    for caller in (reviewer, outsider):
        response = await _post(db, project_id, [_item(b, a, "duplicate")], user=caller)
        assert response.status_code == 403
    assert await _rows(db, project_id) == []


async def test_batch_over_500_is_422(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    items = [_item(uuid4(), uuid4(), "distinct") for _ in range(501)]

    response = await _post(db_session, project_id, items)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"


async def test_basis_field_is_refused_422(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, _ = await _pmid_triple(db, project_id)

    response = await _post(db, project_id, [{**_item(b, a, "duplicate"), "basis": "manual"}])

    assert response.status_code == 422
    assert await _rows(db, project_id) == []


async def test_same_article_on_both_sides_is_422(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, _, _ = await _pmid_triple(db, project_id)

    response = await _post(db, project_id, [_item(a, a, "distinct")])

    assert response.status_code == 422


@pytest.mark.parametrize("side", ["article_id", "kept_article_id"], ids=["removed", "kept"])
async def test_foreign_article_is_404(db_session: AsyncSession, side: str) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, _ = await _pmid_triple(db, project_id)
    foreign = await make_screening_article(db, await make_project(db), title="F", pmid="77")
    item = {**_item(b, a, "duplicate"), side: str(foreign)}

    response = await _post(db, project_id, [item])

    assert response.status_code == 404
    assert await _rows(db, project_id) == []


async def test_duplicate_records_the_recomputed_basis(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    pmid_a = await make_screening_article(db, project_id, title="One", pmid="5")
    pmid_b = await make_screening_article(db, project_id, title="Two", pmid="5")
    plain_a = await make_screening_article(db, project_id, title="Unrelated one")
    plain_b = await make_screening_article(db, project_id, title="Unrelated two")
    title_a = await make_screening_article(db, project_id, title=LONG_TITLE, publication_year=2020)
    title_b = await make_screening_article(
        db, project_id, title=LONG_TITLE.upper(), publication_year=2020
    )

    await _write(
        db,
        project_id,
        [
            _item(pmid_b, pmid_a, "duplicate"),
            _item(plain_b, plain_a, "duplicate"),
            _item(title_b, title_a, "duplicate"),
        ],
    )

    assert [(r.article_id, r.basis) for r in await _rows(db, project_id)] == [
        (pmid_b, "pmid"),
        (plain_b, "manual"),
        (title_b, "title"),
    ]


async def test_duplicate_on_already_removed_is_skipped(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _pmid_triple(db, project_id)
    await _write(db, project_id, [_item(b, a, "duplicate")])

    result = await _write(db, project_id, [_item(b, c, "duplicate")])

    assert result == {"written": 0, "enrolled_kept": 0}
    rows = await _rows(db, project_id)
    assert [(r.article_id, r.kept_article_id, r.verdict) for r in rows] == [(b, a, "duplicate")]


async def test_chain_keeps_the_first_removed(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _pmid_triple(db, project_id)

    await _write(db, project_id, [_item(b, a, "duplicate")])
    await _write(db, project_id, [_item(a, c, "duplicate")])
    assert (await _is_removed(db, a), await _is_removed(db, b)) == (True, True)

    await _write(db, project_id, [_item(a, c, "cleared")])
    assert (await _is_removed(db, a), await _is_removed(db, b)) == (False, True)


async def test_kept_is_removed_is_409(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _pmid_triple(db, project_id)
    await _write(db, project_id, [_item(b, a, "duplicate")])

    response = await _post(db, project_id, [_item(c, b, "duplicate")])

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "DUPLICATE_KEPT_IS_REMOVED"


async def test_batch_with_kept_removed_earlier_rolls_back(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _pmid_triple(db, project_id)
    await db.commit()

    response = await _post(db, project_id, [_item(b, a, "duplicate"), _item(c, b, "duplicate")])
    await db.rollback()

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "DUPLICATE_KEPT_IS_REMOVED"
    assert await _rows(db, project_id) == []


@pytest.mark.parametrize(
    "work", [_start_extraction, _add_instance], ids=["extraction_run", "extraction_instance"]
)
async def test_review_work_is_409_and_rolls_back(db_session: AsyncSession, work: Any) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _pmid_triple(db, project_id)
    worked = await make_screening_article(db, project_id, title="W", pmid="77")
    await work(db, project_id, worked)
    await db.commit()

    response = await _post(
        db, project_id, [_item(b, a, "duplicate"), _item(worked, c, "duplicate")]
    )
    await db.rollback()

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "DUPLICATE_HAS_REVIEW_WORK"
    assert await _rows(db, project_id) == []


@pytest.mark.parametrize(
    ("ft_decision", "status"), [(None, 200), ("include", 409)], ids=["empty", "answered"]
)
async def test_full_text_work_refuses_a_duplicate_verdict(
    db_session: AsyncSession, ft_decision: str | None, status: int
) -> None:
    """A full-text assignment protects the record only once it holds an answer."""
    db = db_session
    project_id = await make_project(db)
    a, b, _ = await _pmid_triple(db, project_id)
    (ta,) = await enroll_articles(db, project_id, [b], by=MANAGER)
    await add_decision(db, ta, MANAGER, "include")
    (ft,) = await enroll_articles(db, project_id, [b], by=MANAGER, phase="full_text")
    if ft_decision is not None:
        await add_decision(db, ft, MANAGER, ft_decision)
    await db.commit()

    response = await _post(db, project_id, [_item(b, a, "duplicate")])
    await db.rollback()

    assert response.status_code == status, response.text
    if status == 409:
        assert response.json()["error"]["code"] == "DUPLICATE_HAS_REVIEW_WORK"
        assert await _rows(db, project_id) == []


async def test_keep_the_other_enrolls_the_kept(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _pmid_triple(db, project_id)
    r1 = await add_member(db, project_id, "reviewer")
    r2 = await add_member(db, project_id, "reviewer")
    (assignment_b,) = await enroll_articles(db, project_id, [b], by=MANAGER, enrolled_at=JAN_1)
    await add_decision(db, assignment_b, r1, "include")
    await add_decision(db, assignment_b, r2, "exclude", reason="population")

    result = await _write(db, project_id, [_item(b, a, "duplicate")])

    assert result == {"written": 1, "enrolled_kept": 1}
    assert await _assignment_of(db, project_id, a) is not None
    decisions = select(func.count()).where(ScreeningDecision.assignment_id == assignment_b)
    assert (await db.execute(decisions)).scalar_one() == 2

    await enroll_articles(db, project_id, [c], by=MANAGER)
    again = await _write(db, project_id, [_item(a, c, "duplicate")])
    assert again == {"written": 1, "enrolled_kept": 0}


async def test_cleared_only_after_a_verdict(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(db, project_id, title=LONG_TITLE, publication_year=2020)
    b = await make_screening_article(db, project_id, title=LONG_TITLE, publication_year=2020)

    assert await _write(db, project_id, [_item(b, a, "cleared")]) == {
        "written": 0,
        "enrolled_kept": 0,
    }
    await _write(db, project_id, [_item(b, a, "distinct")])
    assert (await _write(db, project_id, [_item(b, a, "cleared")]))["written"] == 1

    rows = await _rows(db, project_id)
    assert [(r.verdict, r.basis) for r in rows] == [("distinct", "title"), ("cleared", "title")]


async def test_undo_allowed_after_extraction_started(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, _ = await _pmid_triple(db, project_id)
    await _write(db, project_id, [_item(b, a, "duplicate")])
    # Older work: none can be started on a removed record any more.
    await _add_instance(db, project_id, b)

    assert (await _write(db, project_id, [_item(b, a, "cleared")]))["written"] == 1
    assert not await _is_removed(db, b)

    response = await _post(db, project_id, [_item(b, a, "duplicate")])
    assert response.status_code == 409
    assert response.json()["error"]["code"] == "DUPLICATE_HAS_REVIEW_WORK"


async def test_written_counts_inserted_rows(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, c = await _pmid_triple(db, project_id)
    d = await make_screening_article(db, project_id, title="D")

    result = await _write(
        db,
        project_id,
        [
            _item(b, a, "duplicate"),
            _item(d, a, "distinct"),
            _item(b, c, "duplicate"),  # B already removed: skipped
            _item(d, a, "cleared"),
        ],
    )

    assert result == {"written": 3, "enrolled_kept": 0}


async def test_undo_of_a_rule_removal_reopens_the_pair_and_stands(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(db, project_id, title="A", pmid="77", created_at=JAN_1)
    b = await make_screening_article(db, project_id, title="B", pmid="77")
    await _check(db, project_id)
    assert await _is_removed(db, b)
    assert await _waiting(db, project_id) == []

    result = await _write(db, project_id, [_item(b, a, "cleared")])

    assert result["written"] == 1
    assert not await _is_removed(db, b)
    assert await _waiting(db, project_id) == [(b, a, True, "pmid")]
    rows = await _rows(db, project_id)
    assert [(r.verdict, r.rule, r.decided_by) for r in rows] == [
        ("duplicate", "pmid", None),
        ("cleared", None, MANAGER),
    ]

    await _check(db, project_id)
    assert not await _is_removed(db, b)
    assert await _open(db, project_id) == [(b, a)]
    assert len(await _rows(db, project_id)) == 2


async def test_undo_of_a_rule_removal_reopens_a_pair_whose_records_no_longer_match(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(db, project_id, title="A", pmid="77", created_at=JAN_1)
    b = await make_screening_article(db, project_id, title="B", pmid="77")
    await _check(db, project_id)
    await db.execute(update(Article).where(Article.id == b).values(pmid="78"))

    await _write(db, project_id, [_item(b, a, "cleared")])

    assert not await _is_removed(db, b)
    assert await _waiting(db, project_id) == [(b, a, True, "pmid")]
    assert await _open(db, project_id) == [(b, a)]


async def test_a_ruling_leaves_the_stored_pair_and_the_read_follows_the_ruling(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(db, project_id, title=LONG_TITLE, created_at=JAN_1)
    b = await make_screening_article(db, project_id, title=LONG_TITLE)
    await _check(db, project_id)
    stored = [(b, a, False, "title")]
    assert await _waiting(db, project_id) == stored

    for verdict, listed in (
        ("duplicate", []),
        ("cleared", [(b, a)]),
        ("distinct", []),
        ("cleared", [(b, a)]),
    ):
        await _write(db, project_id, [_item(b, a, verdict)])
        assert await _open(db, project_id) == listed
        assert await _waiting(db, project_id) == stored


async def test_one_batch_may_clear_a_pair_twice(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    a, b, _ = await _pmid_triple(db, project_id)

    result = await _write(
        db,
        project_id,
        [_item(b, a, v) for v in ("distinct", "cleared", "distinct", "cleared")],
    )

    assert result["written"] == 4
    assert len(await _waiting(db, project_id)) == 1


async def test_a_pair_joined_through_a_removed_copy_keeps_its_reason(
    db_session: AsyncSession,
) -> None:
    """A and C share nothing themselves: C waits against A because of B, which a rule removed."""
    db = db_session
    project_id = await make_project(db)
    a = await make_screening_article(
        db, project_id, title="Unrelated", pmid="1", abstract="Text", created_at=JAN_1
    )
    b = await make_screening_article(
        db, project_id, title=LONG_TITLE, pmid="1", doi="10.1000/x", created_at=JAN_1
    )
    c = await make_screening_article(db, project_id, title=LONG_TITLE, doi="10.1000/x")
    await _check(db, project_id)
    assert await _is_removed(db, b)
    assert await _open(db, project_id) == [(c, a)]

    await _write(db, project_id, [_item(c, a, "duplicate")])
    assert (await _rows(db, project_id))[-1].basis == "doi"
    await _check(db, project_id)
    stored = [(c, b, True, "doi_title")]
    assert await _waiting(db, project_id) == stored
    assert await _open(db, project_id) == []

    await _write(db, project_id, [_item(c, a, "cleared")])
    assert await _open(db, project_id) == [(c, a)]
    # C and A were never alike: no pair of their own is stored.
    assert await _waiting(db, project_id) == stored


# --- a waiting pair whose record was removed since ------------------------------------


async def _three_in_a_row(db: AsyncSession, project_id: UUID) -> tuple[UUID, UUID, UUID]:
    """X, A, K after a check: X waits with A (one DOI) and A with K (one title); X and K
    share nothing."""
    k = await make_screening_article(db, project_id, title=LONG_TITLE, abstract="Text")
    a = await make_screening_article(
        db, project_id, title=LONG_TITLE, doi="10.1000/x", created_at=JAN_1
    )
    x = await make_screening_article(db, project_id, title="Unrelated", doi="10.1000/x")
    await _check(db, project_id)
    assert set(await _waiting(db, project_id)) == {
        (a, k, False, "title"),
        (x, a, False, "doi_only"),
    }
    return x, a, k


@pytest.mark.parametrize("verdict", ["duplicate", "distinct"])
async def test_a_pair_follows_a_record_a_person_merged(
    db_session: AsyncSession, verdict: str
) -> None:
    db = db_session
    project_id = await make_project(db)
    x, a, k = await _three_in_a_row(db, project_id)

    await _write(db, project_id, [_item(a, k, "duplicate")])

    (shown,) = (await DuplicateService(db).read(project_id)).open
    assert (shown.article_id, shown.kept_article_id) == (x, k)
    assert (shown.tier, shown.match_label, shown.basis) == ("possible", "doi_only", "doi")
    assert (shown.removed.article_id, shown.kept.article_id) == (x, k)

    assert (await _write(db, project_id, [_item(x, k, verdict)]))["written"] == 1
    assert (await _rows(db, project_id))[-1].basis == "doi"
    assert await _is_removed(db, x) is (verdict == "duplicate")
    assert await _open(db, project_id) == []
    await _check(db, project_id)
    assert await _open(db, project_id) == []

    await _write(db, project_id, [_item(x, k, "cleared")])
    assert await _open(db, project_id) == [(x, k)]


async def test_the_next_check_stores_the_pair_as_found_and_shows_the_same(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    x, a, k = await _three_in_a_row(db, project_id)
    await _write(db, project_id, [_item(a, k, "duplicate")])
    shown = await _open(db, project_id)

    await _check(db, project_id)

    assert await _waiting(db, project_id) == [(x, a, False, "doi_only")]
    assert await _open(db, project_id) == shown


async def test_a_pair_a_person_settled_does_not_come_back_through_a_merge(
    db_session: AsyncSession,
) -> None:
    db = db_session
    project_id = await make_project(db)
    x, a, k = await _three_in_a_row(db, project_id)

    await _write(db, project_id, [_item(x, k, "distinct"), _item(a, k, "duplicate")])

    assert await _open(db, project_id) == []


async def test_a_pair_that_became_one_record_is_not_shown(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    x, a, k = await _three_in_a_row(db, project_id)

    await _write(db, project_id, [_item(a, k, "duplicate"), _item(x, k, "duplicate")])

    assert await _open(db, project_id) == []


async def test_undo_after_the_keeper_was_merged_shows_the_pair_with_the_live_one(
    db_session: AsyncSession,
) -> None:
    """A rule removed B into A, a person merged A into K, then brings B back."""
    db = db_session
    project_id = await make_project(db)
    k = await make_screening_article(
        db, project_id, title=LONG_TITLE, abstract="Text", created_at=JAN_1
    )
    a = await make_screening_article(db, project_id, title=LONG_TITLE, pmid="77", created_at=JAN_1)
    b = await make_screening_article(db, project_id, title="Unrelated", pmid="77")
    await _check(db, project_id)
    assert await _is_removed(db, b)
    await _write(db, project_id, [_item(a, k, "duplicate")])

    await _write(db, project_id, [_item(b, a, "cleared")])

    assert not await _is_removed(db, b)
    assert await _open(db, project_id) == [(b, k)]
    assert (await _write(db, project_id, [_item(b, k, "duplicate")]))["written"] == 1
    assert (await _rows(db, project_id))[-1].basis == "pmid"
    assert await _is_removed(db, b)
    assert await _open(db, project_id) == []


async def test_a_withdrawn_answer_is_no_review_work(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    article = await make_screening_article(db, project_id)
    (assignment,) = await enroll_articles(db, project_id, [article], by=MANAGER)
    answer = await add_decision(db, assignment, MANAGER, "include")
    await withdraw_decision(db, assignment, MANAGER, answer)

    sides = await DuplicateRepository(db).compare_fields(
        project_id=project_id, article_ids=[article]
    )

    assert sides[article].has_review_work is False
