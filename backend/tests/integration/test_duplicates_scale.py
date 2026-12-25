"""The duplicates read and the comparison at 10,000 articles: loose ceilings that catch an
all-pairs blow-up.

The local timing is printed (run with ``-s``) and recorded in the PR body (spec §9).
"""

from __future__ import annotations

import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import insert, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.main import app
from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicatePair, ArticleDuplicateVerdict
from app.models.screening import TITLE_ABSTRACT, ScreeningAssignment
from app.models.study import StudyOverlapFlag
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.screening_repository import ScreeningRepository
from app.services import reporting_methods_service, study_service
from app.services.duplicate_check_service import DuplicateCheckService
from app.services.duplicate_rules import find_pairs
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.shared_fixtures import make_project

_ARTICLES = 10_000
_PMID_PAIRS = 300
_TITLE_PAIRS = 300


def _rows(project_id: UUID) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for i in range(_ARTICLES):
        row: dict[str, Any] = {
            "id": uuid4(),
            "project_id": project_id,
            "title": f"Unique article number {i} about a distinct topic",
            "publication_year": 2000 + i % 25,
            "pmid": str(1_000_000 + i),
            "doi": f"10.1000/unique.{i}",
        }
        if i < 2 * _PMID_PAIRS:
            row["pmid"] = str(500_000 + i // 2)
            row["doi"] = None
        elif i < 2 * (_PMID_PAIRS + _TITLE_PAIRS):
            row["title"] = f"Shared title of duplicated study {i // 2}"
            row["publication_year"] = 2020
            row["pmid"] = None
            row["doi"] = None
        rows.append(row)
    return rows


@pytest.mark.performance
async def test_duplicates_read_at_10k(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await db.execute(insert(Article), _rows(project_id))
    service = DuplicateCheckService(db)
    await service.request(project_id)
    await db.commit()
    await service.run(project_id)

    try:
        async with client_as(str(SEED.primary_profile), db) as client:
            started = time.perf_counter()
            response = await client.get(f"/api/v1/projects/{project_id}/duplicates")
            ms = (time.perf_counter() - started) * 1000
    finally:
        app.dependency_overrides.clear()

    print(f"duplicates read 10k: {ms:.0f} ms")
    assert response.status_code == 200, response.text
    data = response.json()["data"]
    # Two shared titles whose numbers are near each other also wait, as similar.
    assert [p["match_label"] for p in data["open"]].count("title") == _TITLE_PAIRS
    assert {p["tier"] for p in data["open"]} == {"possible"}
    assert [p["rule"] for p in data["resolved"]] == ["pmid"] * _PMID_PAIRS
    assert ms < 15_000


@pytest.mark.performance
async def test_find_pairs_at_10k(db_session: AsyncSession) -> None:
    db = db_session
    project_id = await make_project(db)
    await db.execute(insert(Article), _rows(project_id))
    await db.flush()
    sources = await DuplicateRepository(db).article_sources(project_id=project_id)

    started = time.perf_counter()
    pairs = find_pairs(sources)
    seconds = time.perf_counter() - started

    print(f"find_pairs 10k: {seconds:.1f} s, {len(pairs)} pairs")
    assert len([p for p in pairs if p.finding.label == "pmid"]) == _PMID_PAIRS
    assert seconds < 30


_PAIRS = _ARTICLES // 2
_FLAGS = 1_000


async def _vacuum(engine: AsyncEngine, options: str = "") -> None:
    async with engine.connect() as conn:
        autocommit = await conn.execution_options(isolation_level="AUTOCOMMIT")
        await autocommit.execute(text(f"VACUUM {options} public.articles"))


@asynccontextmanager
async def _outdated_statistics(engine: AsyncEngine) -> AsyncIterator[tuple[AsyncSession, UUID]]:
    """A project of 10,000 articles that the statistics of ``articles`` know nothing of.

    Another connection vacuums while they are uncommitted: it counts the rows it can see over
    the pages that are there, so the planner expects one article. A vacuum is not undone by a
    rollback, hence the second one, once the rows are gone. Nothing here is ever committed.
    """
    try:
        async with engine.connect() as conn:
            outer = await conn.begin()
            async with AsyncSession(
                conn, expire_on_commit=False, join_transaction_mode="create_savepoint"
            ) as db:
                project_id = await make_project(db)
                articles = _rows(project_id)
                await db.execute(insert(Article), articles)
                ids = [row["id"] for row in articles]
                sides = [
                    {"project_id": project_id, "article_id": copy, "kept_article_id": kept}
                    for copy, kept in zip(ids[::2], ids[1::2], strict=True)
                ]
                removal = {
                    "verdict": "duplicate",
                    "basis": "pmid",
                    "rule": "pmid",
                    "rule_version": 1,
                    "score": 1.0,
                }
                await db.execute(
                    insert(ArticleDuplicateVerdict),
                    [{"id": uuid4(), **pair, **removal} for pair in sides],
                )
                waiting = {"certain": False, "label": "title", "score": 1.0}
                await db.execute(
                    insert(ArticleDuplicatePair),
                    [{"id": uuid4(), **pair, **waiting} for pair in sides],
                )
                await db.execute(
                    insert(ScreeningAssignment),
                    [
                        {
                            "id": uuid4(),
                            "project_id": project_id,
                            "article_id": pair["kept_article_id"],
                            "phase": TITLE_ABSTRACT,
                        }
                        for pair in sides
                    ],
                )
                kept_ids = [pair["kept_article_id"] for pair in sides]
                await db.execute(
                    insert(StudyOverlapFlag),
                    [
                        {
                            "id": uuid4(),
                            "project_id": project_id,
                            "article_a": min(a, b),
                            "article_b": max(a, b),
                            "reason": "Same cohort",
                            "created_by": SEED.primary_profile,
                        }
                        for a, b in zip(
                            kept_ids[: 2 * _FLAGS : 2], kept_ids[1 : 2 * _FLAGS : 2], strict=True
                        )
                    ],
                )
                await _vacuum(engine)
                yield db, project_id
            await outer.rollback()
    finally:
        await _vacuum(engine, "(ANALYZE)")


@pytest.mark.performance
@pytest.mark.parametrize(
    ("read", "expected"),
    [
        ("latest_verdicts", _PAIRS),
        ("stored_pairs", _PAIRS),
        ("removed_into", _PAIRS),
        ("enrolled_among", _PAIRS),
        ("live_article_ids", _ARTICLES - _PAIRS),
        ("flag_reads", _FLAGS),
        ("removals", _PAIRS),
    ],
)
async def test_a_read_does_not_depend_on_the_statistics(
    _engine: AsyncEngine, read: str, expected: int
) -> None:
    """The check reads most of these under the project lock: a bad plan would block the
    project. The overlap flags and the Methods removals are page reads.

    Each takes tens of milliseconds. Joined to the project's articles they take from seconds
    to minutes here, and the timeout stops them.
    """
    async with _outdated_statistics(_engine) as (db, project_id):
        args: dict[str, Any] = {"project_id": project_id}
        if read == "enrolled_among":
            ids = await db.execute(
                text("SELECT id FROM public.articles WHERE project_id = :p"), {"p": project_id}
            )
            args["article_ids"] = list(ids.scalars())
        repo = ScreeningRepository(db) if read == "live_article_ids" else DuplicateRepository(db)
        await db.execute(text("SET LOCAL statement_timeout = '1s'"))
        if read == "flag_reads":
            count = len(await study_service._flag_reads(db, project_id))
        elif read == "removals":
            count = (await reporting_methods_service._removals(db, project_id)).by_rule
        else:
            count = len(await getattr(repo, read)(**args))
    assert count == expected
