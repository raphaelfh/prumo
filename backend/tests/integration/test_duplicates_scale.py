"""The duplicates reads and the comparison at 10,000 and 20,000 articles: loose ceilings that catch an
all-pairs blow-up.

The local timing is printed (run with ``-s``) and recorded in the PR body (spec §9).
"""

from __future__ import annotations

import os
import random
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from coverage import Coverage
from httpx import Response
from sqlalchemy import insert, select, text
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession

from app.main import app
from app.models.article import Article
from app.models.article_duplicate import ArticleDuplicatePair, ArticleDuplicateVerdict
from app.models.external_selection import ExternalSelection
from app.models.screening import FULL_TEXT, TITLE_ABSTRACT, ScreeningAssignment, ScreeningDecision
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from app.models.study import Study, StudyOverlapFlag, StudyReport
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.repositories.screening_policy_repository import ScreeningPolicyRepository
from app.repositories.screening_repository import ScreeningRepository
from app.services import external_selection_service, reporting_methods_service, study_service
from app.services.duplicate_rules import find_pairs
from app.services.screening_merged_answers import load_merged_answers
from app.services.screening_outcome import HOLD
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.outdated_statistics import (
    POINTING_TABLES,
    a_few_rows_known,
    outdated_statistics,
    rereads,
)
from tests.integration.helpers.screening_ai_fixtures import make_consent
from tests.integration.helpers.screening_fixtures import set_policy
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.statement_limit import read_within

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
_STUDIES = 300
_AI_RUNS = 50
_READ_PER_RUN = 100
_IDENTITY = "identity"


async def _fill_pairs(db: AsyncSession) -> UUID:
    """10,000 articles, each in a pair that a rule closed after it was stored; some were read
    by several AI runs."""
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
                "phase": FULL_TEXT,
            }
            for pair in sides
        ],
    )
    await db.execute(
        insert(ExternalSelection),
        [
            {
                "id": uuid4(),
                "project_id": project_id,
                "article_id": pair["kept_article_id"],
                "source": "Elsewhere",
                "created_by": SEED.primary_profile,
            }
            for pair in sides
        ],
    )
    studies = [
        {
            "id": uuid4(),
            "project_id": project_id,
            "label": f"Study {i}",
            "created_by": SEED.primary_profile,
        }
        for i in range(_STUDIES)
    ]
    await db.execute(insert(Study), studies)
    # A removed duplicate holds each primary link: hidden, but counted.
    await db.execute(
        insert(StudyReport),
        [
            {
                "id": uuid4(),
                "project_id": project_id,
                "study_id": study["id"],
                "article_id": pair[side],
                "role": role,
                "justification": "Same cohort",
                "created_by": SEED.primary_profile,
            }
            for study, pair in zip(studies, sides[:_STUDIES], strict=True)
            for side, role in (
                ("article_id", "primary"),
                ("kept_article_id", "secondary"),
            )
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
            for a, b in zip(kept_ids[: 2 * _FLAGS : 2], kept_ids[1 : 2 * _FLAGS : 2], strict=True)
        ],
    )
    # Enough runs that reading the suggestions first, and the run of each, does not look cheaper.
    read = list(
        await db.scalars(
            select(ScreeningAssignment.id)
            .where(
                ScreeningAssignment.project_id == project_id,
                ScreeningAssignment.phase == TITLE_ABSTRACT,
            )
            .limit(_READ_PER_RUN)
        )
    )
    consent_id = await make_consent(db, project_id, SEED.primary_profile, identity=_IDENTITY)
    runs = [
        {
            "id": uuid4(),
            "project_id": project_id,
            "created_by": SEED.primary_profile,
            "consent_id": consent_id,
            "identity": _IDENTITY,
            "engine": {"provider": "openai", "model": "gpt-4o-mini"},
            "prompt": {"version": "v1", "protocol_revision": 1, "criteria": []},
            "assignment_ids": read,
        }
        for _ in range(_AI_RUNS)
    ]
    await db.execute(insert(ScreeningAiRun), runs)
    await db.execute(
        insert(ScreeningAiSuggestion),
        [
            {
                "id": uuid4(),
                "run_id": run["id"],
                "assignment_id": i,
                "outcome": "no_abstract",
                "input_hash": "0" * 64,
            }
            for run in runs
            for i in read
        ],
    )
    return project_id


@pytest.mark.performance
@pytest.mark.parametrize(
    ("read", "expected"),
    [
        ("latest_verdicts", _PAIRS),
        ("stored_pairs", _PAIRS),
        ("removed_into", _PAIRS),
        ("removed_page", _PAIRS),
        ("count_removed", _PAIRS),
        ("removed_among", _PAIRS),
        ("removed_duplicate_ids", _PAIRS),
        ("live_article_ids", _ARTICLES - _PAIRS),
        ("count_enrolled", _ARTICLES - _PAIRS),
        ("live_assignments", _ARTICLES - _PAIRS),
        ("texts_after", _ARTICLES - _PAIRS),
        ("flag_reads", _FLAGS),
        ("removals", _PAIRS),
        ("records_title_abstract", _ARTICLES - _PAIRS),
        ("records_full_text", _PAIRS),
        ("study_reads", _STUDIES),
        ("external_ids", _PAIRS),
        ("external_count", _PAIRS),
        ("external_unanswered", _PAIRS),
        ("external_scope", _PAIRS),
        ("external_read", _PAIRS),
        ("ai_selection", _PAIRS),
        ("ai_results", _AI_RUNS),
        ("hidden_primary", 1),
    ],
)
async def test_a_read_does_not_depend_on_the_statistics(
    _engine: AsyncEngine, read: str, expected: int
) -> None:
    """The check reads most of these under the project lock: a bad plan would block the
    project. The others are page reads.

    The limit is per statement. The slowest one here takes 90 ms; joined to the articles on
    the id, which reads every article once per row, the fastest takes 7 s. With a few rows
    known and no ``by_index``, most take 2 to 9 s.
    """
    async with outdated_statistics(_engine, _fill_pairs) as (db, project_id):

        async def count() -> int:
            return await _count(db, project_id, read)

        assert await read_within(db, "1s", count) == expected, "no table is known"
        async with a_few_rows_known(_engine):
            assert await read_within(db, "1s", count) == expected, "a few rows are known"
        await db.execute(text(f"ANALYZE {POINTING_TABLES}"))
        assert await read_within(db, "1s", count) == expected, "only the articles are unknown"


async def _count(db: AsyncSession, project_id: UUID, read: str) -> int:
    """How many rows ``read`` finds, as its caller runs it."""
    if read == "flag_reads":
        return len(await study_service._flag_reads(db, project_id))
    if read == "removals":
        return (await reporting_methods_service._removals(db, project_id)).by_rule
    if read.startswith("records_"):
        phase = TITLE_ABSTRACT if read == "records_title_abstract" else FULL_TEXT
        rows = await ScreeningRepository(db).record_rows(project_id=project_id, phase=phase)
        return sum(row.assignment_id is not None for row in rows)
    if read == "study_reads":
        studies = await study_service._study_reads(db, project_id)
        return sum(len(s.reports) == 1 and s.hidden_reports == 1 for s in studies)
    if read == "hidden_primary":
        study_id = await db.scalar(
            text("SELECT id FROM public.studies WHERE project_id = :p LIMIT 1"),
            {"p": project_id},
        )
        return int(await study_service._hidden_primary(db, project_id, study_id) is not None)
    external = external_selection_service
    if read == "external_ids":
        return len(await external.active_ids(db, project_id))
    if read == "external_count":
        return await external.active_count(db, project_id)
    if read == "external_unanswered":
        return await external.unanswered_count(db, project_id)
    if read == "external_scope":
        return len(await external._external_scope(db, project_id))
    if read == "external_read":
        return len((await external.read(db, project_id, include_overlap=False)).items)
    if read == "ai_selection":
        return len(await ScreeningAiRepository(db).phase_texts(project_id, TITLE_ABSTRACT))
    if read == "ai_results":
        ids = await ScreeningRepository(db).live_assignment_ids_by_article(
            project_id=project_id, phase=TITLE_ABSTRACT
        )
        ai = ScreeningAiRepository(db)
        rows = await ai.results(project_id, TITLE_ABSTRACT, list(ids.values()))
        return len({row.run_id for row in rows})
    args: dict[str, Any] = {"project_id": project_id}
    screening = ScreeningRepository(db)
    if read == "count_removed":
        return await screening.count_removed(**args)
    if read == "count_enrolled":
        return await screening.count_enrolled(**args, phase=TITLE_ABSTRACT)
    if read == "live_assignments":
        return len(await screening.live_assignment_ids_by_article(**args, phase=TITLE_ABSTRACT))
    if read == "texts_after":
        return len(await screening.texts_after(**args, after=None, limit=_ARTICLES))
    if read == "removed_among":
        rows = await db.scalars(select(Article.id).where(Article.project_id == project_id))
        return len(await screening.removed_among(**args, article_ids=list(rows)))
    if read in ("live_article_ids", "removed_duplicate_ids"):
        return len(await getattr(screening, read)(**args))
    if read == "removed_page":
        args |= {"offset": 0, "limit": _ARTICLES}
    return len(await getattr(DuplicateRepository(db), read)(**args))


async def test_nothing_is_read_whole_for_each_row(_engine: AsyncEngine) -> None:
    """The reads above are fast by their shape, not by the rows other tests left behind.

    Where the tables are empty but for this project, a join inside a lookup reads every answer
    for every article: the page takes minutes. Here, over a few committed rows, the same query
    takes 0.1 s, so the plan is asked and not the clock.
    """
    async with outdated_statistics(_engine, _fill_pairs) as (db, project_id):
        ids = list(
            await db.scalars(
                text("SELECT id FROM public.articles WHERE project_id = :p LIMIT 1000"),
                {"p": project_id},
            )
        )
        repo, screening = DuplicateRepository(db), ScreeningRepository(db)
        policies, whole = ScreeningPolicyRepository(db), {"project_id": project_id}
        ai = ScreeningAiRepository(db)
        some = {**whole, "article_ids": ids}
        first = {**whole, "phase": TITLE_ABSTRACT}
        assignments = list((await screening.live_assignment_ids_by_article(**first)).values())
        at_full_text = {**whole, "phase": FULL_TEXT}
        reports = list((await screening.live_assignment_ids_by_article(**at_full_text)).values())
        run = await db.scalar(select(ScreeningAiRun).where(ScreeningAiRun.project_id == project_id))
        run.assignment_ids = assignments
        await db.flush()
        reads: dict[str, Callable[[], Awaitable[Any]]] = {
            "article_sources": lambda: repo.article_sources(**whole),
            "article_sources of some": lambda: repo.article_sources(**some),
            "group_fields": lambda: repo.group_fields(**some),
            "any_answered": lambda: repo.any_answered(**some),
            "gained_work_since": lambda: repo.gained_work_since(
                **whole, article_id=ids[0], since=datetime(2020, 1, 1, tzinfo=UTC)
            ),
            "removed_without_work": lambda: repo.removed_without_extraction_work(**some),
            "latest_verdicts": lambda: repo.latest_verdicts(**whole),
            "removed_into": lambda: repo.removed_into(**whole),
            "removed_by_person": lambda: repo.removed_by_person(**whole),
            "removed_page": lambda: repo.removed_page(**whole, offset=0, limit=50),
            "stored_pairs": lambda: repo.stored_pairs(**whole),
            "present": lambda: repo.present(**some),
            "count_enrolled": lambda: screening.count_enrolled(**first),
            "count_removed": lambda: screening.count_removed(**whole),
            "removed_among": lambda: screening.removed_among(**some),
            "removed_duplicate_ids": lambda: screening.removed_duplicate_ids(**whole),
            "texts_after": lambda: screening.texts_after(**whole, after=None, limit=1000),
            "records_with_articles": lambda: screening.assignments_with_articles(
                **first, assignment_ids=assignments
            ),
            "live_article_ids": lambda: screening.live_article_ids(**whole),
            "live_assignments": lambda: screening.live_assignment_ids_by_article(**first),
            "answered_assignments": lambda: screening.answered_assignments(**some),
            "current_decisions": lambda: screening.current_decisions(**whole, hold=HOLD),
            "latest_rulings": lambda: screening.latest_rulings(**whole),
            "newest_answer": lambda: screening.newest_answer(
                **first, reviewer_id=SEED.primary_profile
            ),
            "record_rows": lambda: screening.record_rows(**first),
            "missing_pdfs": lambda: screening.full_text_without_main(
                **whole, assignment_ids=reports
            ),
            "selected_elsewhere_ids": lambda: screening.selected_elsewhere_ids(**whole),
            "ai_selection": lambda: ai.phase_texts(project_id, TITLE_ABSTRACT),
            "ai_progress": lambda: ai.progress(project_id, TITLE_ABSTRACT, None),
            "ai_readings": lambda: ai.stored_readings(project_id, TITLE_ABSTRACT),
            "ai_results": lambda: ai.results(project_id, TITLE_ABSTRACT, assignments),
            "ai_texts": lambda: ai.input_hashes(project_id, TITLE_ABSTRACT, assignments),
            "ai_views": lambda: ai.views(project_id, TITLE_ABSTRACT, assignments),
            "ai_kept": lambda: ai.kept_candidates(project_id, TITLE_ABSTRACT, _IDENTITY),
            "ai_answers": lambda: ai.given_answers(project_id, TITLE_ABSTRACT, assignments),
            "ai_earlier": lambda: ai.earlier_runs(project_id),
            "ai_place": lambda: ai.place(project_id, TITLE_ABSTRACT, _IDENTITY, 50),
            "ai_next": lambda: ai.next_unread(run),
            "ever_answered": lambda: screening.ever_answered(
                **whole, reviewer_id=SEED.primary_profile, assignment_ids=assignments
            ),
            "first_answer_at": lambda: policies.first_answer_at(**whole),
            "full_text_work": lambda: policies.has_full_text_work(**whole),
            "leaving_at_start": lambda: policies.leaving_at_start(**whole),
            "external_ids": lambda: external_selection_service.active_ids(db, project_id),
            "external_unanswered": lambda: external_selection_service.unanswered_count(
                db, project_id
            ),
            "external_scope": lambda: external_selection_service._external_scope(db, project_id),
            "external_count": lambda: external_selection_service.active_count(db, project_id),
            "external_read": lambda: external_selection_service.read(
                db, project_id, include_overlap=False
            ),
            "study_reads": lambda: study_service._study_reads(db, project_id),
            "flag_reads": lambda: study_service._flag_reads(db, project_id),
            "removals": lambda: reporting_methods_service._removals(db, project_id),
            "merged_answers": lambda: load_merged_answers(db, project_id),
        }
        # These see to the index themselves. Of the others only the shape is asked: whether a
        # lookup goes by its index still depends on the statistics (row_lookup.by_index).
        alone = {
            "article_sources",
            "article_sources of some",
            "group_fields",
            "leaving_at_start",
            "removed_without_work",
            "latest_verdicts",
            "stored_pairs",
            "present",
            "removed_into",
            "removed_page",
            "count_enrolled",
            "count_removed",
            "removed_among",
            "removed_duplicate_ids",
            "texts_after",
            "records_with_articles",
            "identity_rows",
            "live_article_ids",
            "live_assignments",
            "newest_answer",
            "record_rows",
            "missing_pdfs",
            "ai_selection",
            "ai_progress",
            "ai_results",
            "ai_texts",
            "ai_views",
            "ai_kept",
            "ai_answers",
            "ai_place",
            "ai_next",
            "external_ids",
            "external_unanswered",
            "external_scope",
            "external_count",
            "external_read",
            "study_reads",
            "flag_reads",
            "removals",
            "merged_answers",
            "current_decisions",
            "latest_rulings",
            "answered_assignments",
            "ever_answered",
        }
        found = {}

        async def ask(known: str) -> None:
            for name, read in reads.items():
                choice = "DEFAULT" if name in alone else "off"
                await db.execute(text(f"SET LOCAL enable_seqscan TO {choice}"))
                if steps := await rereads(db, read):
                    found[f"{name}, {known}"] = steps

        await ask("no table is known")
        async with a_few_rows_known(_engine):
            await ask("a few rows are known")
    assert found == {}


_RECORDS = 20_000
_CROWD = 3_000
_TITLED = 1_000
_NAMED = "A translated title that thousands of the records name"
_WAITING = 2_000
_REMOVED = 4_000
_ABSTRACT = "Sepsis is a leading cause of death in adults, and its early signs are not clear. " * 25
_AUTHORS = [f"Surname{n} AB" for n in range(8)]


def _translated_rows(project_id: UUID, case: str) -> list[dict[str, Any]]:
    """20,000 records of one year, each with a title of its own and a TT; one author has all of
    them, or those that share a TT. Each is younger than the one before, so the first is kept."""
    first = datetime(2026, 1, 1, tzinfo=UTC)
    rng = random.Random(1)
    words = ["".join(rng.choices("abcdefghijklmnopqrstuvwxyz", k=8)) for _ in range(5_000)]
    titles = [" ".join(rng.choices(words, k=9)) for _ in range(_RECORDS)]
    # In pairs: the TT of the first is the title of the second. All other TT match nothing.
    named = [titles[n + 1] if n % 2 == 0 else f"{titles[n]} translated" for n in range(_RECORDS)]
    authors = ["Silva, Ana"] * _RECORDS
    if case != "every_record_has_one":
        authors[_CROWD + _TITLED :] = [
            f"Author{n // 2 % 50}, B" for n in range(_CROWD + _TITLED, _RECORDS)
        ]
        named[:_CROWD] = [_NAMED] * _CROWD
        crowd = 1 if case == "one_is_shared_by_thousands" else _TITLED
        titles[_CROWD : _CROWD + crowd] = [_NAMED] * crowd
    with_doi = _CROWD + _TITLED if case == "and_every_doi_differs" else 0
    return [
        {
            "id": uuid4(),
            "project_id": project_id,
            "title": title,
            "authors": [author],
            "publication_year": 2020,
            "created_at": first + timedelta(seconds=n),
            "doi": f"10.1/{n}" if n < with_doi else None,
            "source_payload": {"ris_fields": {"TI": [title], "TT": [other], "AB": [_ABSTRACT]}},
        }
        for n, (title, other, author) in enumerate(zip(titles, named, authors, strict=True))
    ]


async def _answer(db: AsyncSession, articles: list[UUID]) -> None:
    """One include for each of ``articles``, on title and abstract."""
    assignments = await db.scalars(
        select(ScreeningAssignment.id).where(
            ScreeningAssignment.article_id.in_(articles),
            ScreeningAssignment.phase == TITLE_ABSTRACT,
        )
    )
    await db.execute(
        insert(ScreeningDecision),
        [
            {
                "id": uuid4(),
                "assignment_id": assignment,
                "reviewer_id": SEED.primary_profile,
                "decision": "include",
            }
            for assignment in assignments
        ],
    )


@pytest.mark.performance
@pytest.mark.parametrize(
    ("case", "expected"),
    [
        ("every_record_has_one", {"translated_title": _RECORDS // 2}),
        (
            "one_is_shared_by_thousands",
            {"translated_title": _CROWD + (_RECORDS - _CROWD) // 2},
        ),
        (
            "and_is_the_title_of_a_thousand",
            {
                "title": _TITLED * (_TITLED - 1) // 2,
                "translated_title": _CROWD + _TITLED - 1 + (_RECORDS - _CROWD - _TITLED) // 2,
            },
        ),
        (
            # Each keep order gives its own pairs; the two that join both first records are shared.
            "and_the_last_of_each_side_is_answered",
            {
                "title": _TITLED * (_TITLED - 1) // 2,
                "translated_title": 2 * (_CROWD + _TITLED - 1)
                - 2
                + (_RECORDS - _CROWD - _TITLED) // 2,
            },
        ),
        (
            "and_every_doi_differs",
            {
                "title": _TITLED * (_TITLED - 1) // 2,
                "translated_title": (_RECORDS - _CROWD - _TITLED) // 2,
            },
        ),
    ],
)
async def test_translated_titles_at_20k(
    db_session: AsyncSession, case: str, expected: dict[str, int]
) -> None:
    """Time and memory grow with the records, not with the pairs of those that share a TT.

    In the last three cases 3 million pairs share the title: one or two for each record are given
    (two when an answer changes which record is kept), or none when each has a DOI of its own, as
    in most files. The thousand equal titles are half a million pairs of the title rule, which has
    no limit: they take the time.
    In the first the title rule compares 20,000 records of one author: 9 tenths of the time.
    """
    slowed = 3 if os.environ.get("CI") or Coverage.current() else 1
    db = db_session
    project_id = await make_project(db)
    rows = _translated_rows(project_id, case)
    await db.execute(insert(Article), rows)
    if case == "and_the_last_of_each_side_is_answered":
        await _answer(db, [rows[_CROWD - 1]["id"], rows[_CROWD + _TITLED - 1]["id"]])
    await db.flush()
    started = time.perf_counter()
    sources = await DuplicateRepository(db).article_sources(project_id=project_id)
    read = time.perf_counter() - started

    started = time.perf_counter()
    pairs = find_pairs(sources)
    seconds = time.perf_counter() - started

    print(f"translated 20k, {case}: read {read:.1f} s, {seconds:.1f} s, {len(pairs)}")
    assert Counter(pair.finding.label for pair in pairs) == expected
    assert seconds < 30 * slowed


async def _fill_groups(db: AsyncSession, group_size: int) -> UUID:
    """20,000 records, all to be screened, 5,000 answered and kept, and 2,500 answered at full
    text; 2,000 pairs wait, in groups of
    ``group_size`` around their first record; 4,000 records are removed, a quarter of them into
    a record that waits."""
    project_id = await make_project(db)
    first = datetime(2026, 1, 1, tzinfo=UTC)
    articles = [
        {
            "id": uuid4(),
            "project_id": project_id,
            "title": f"Machine learning to predict sepsis in adults: a cohort study, part {n}",
            "abstract": _ABSTRACT,
            "authors": _AUTHORS,
            "journal_title": "Journal of critical care",
            "publication_year": 2020,
            "doi": f"10.1000/unique.{n}",
            "created_at": first + timedelta(seconds=n),
        }
        for n in range(_RECORDS)
    ]
    await db.execute(insert(Article), articles)
    ids = [row["id"] for row in articles]
    copies = group_size - 1
    waiting = [
        (ids[n // copies * group_size + n % copies + 1], ids[n // copies * group_size])
        for n in range(_WAITING)
    ]
    await db.execute(
        insert(ArticleDuplicatePair),
        [
            {
                "id": uuid4(),
                "project_id": project_id,
                "article_id": copy,
                "kept_article_id": kept,
                "certain": False,
                "label": "title",
                "score": 1.0,
            }
            for copy, kept in waiting
        ],
    )
    keepers = ids[: _REMOVED // 4] + ids[_REMOVED : 2 * _REMOVED - _REMOVED // 4]
    await db.execute(
        insert(ArticleDuplicateVerdict),
        [
            {
                "id": uuid4(),
                "project_id": project_id,
                "article_id": copy,
                "kept_article_id": kept,
                "verdict": "duplicate",
                "basis": "pmid",
                "rule": "pmid",
                "rule_version": 2,
                "score": 1.0,
            }
            for copy, kept in zip(ids[-_REMOVED:], keepers, strict=True)
        ],
    )
    await set_policy(db, project_id, title_abstract="one_person", full_text="one_person")
    for phase, answered in ((TITLE_ABSTRACT, ids[::4]), (FULL_TEXT, ids[::8])):
        entered = select(ScreeningAssignment.article_id, ScreeningAssignment.id).where(
            ScreeningAssignment.project_id == project_id, ScreeningAssignment.phase == phase
        )
        assignments = dict((await db.execute(entered)).tuples().all())
        await db.execute(
            insert(ScreeningDecision),
            [
                {
                    "id": uuid4(),
                    "assignment_id": assignments[article],
                    "reviewer_id": SEED.primary_profile,
                    "decision": "include",
                }
                for article in answered
            ],
        )
    return project_id


async def _whole_reads(db: AsyncSession) -> int:
    """How often this transaction read all of the answers, or of what they belong to."""
    scans = await db.scalar(
        text(
            "SELECT sum(seq_scan) FROM pg_stat_xact_user_tables WHERE schemaname = 'public'"
            " AND relname IN ('screening_assignments', 'screening_decisions')"
        )
    )
    return int(scans)


@pytest.mark.performance
@pytest.mark.parametrize("group_size", [2, 25])
async def test_the_page_reads_at_20k(_engine: AsyncEngine, group_size: int) -> None:
    """What a manager opens is fast and small, whatever the statistics know.

    Measured lines and a shared runner slow the Python, not the plan: there a read may take
    three times as long, and every other bound stays.
    """
    slowed = 3 if os.environ.get("CI") or Coverage.current() else 1
    ceilings_ms = {
        path: ms * slowed
        for path, ms in {
            "check": 300,
            "groups": 1000,
            "removed": 1000,
            "removed/ids": 1000,
            "chosen": 1000,
        }.items()
    }
    waiting = -(-_WAITING // (group_size - 1))

    async def read(db: AsyncSession, project_id: UUID, path: str) -> tuple[dict[str, Any], str]:
        """The fastest of three: a full garbage collection of the test process takes 140 ms."""
        ms = float("inf")
        url = f"/api/v1/projects/{project_id}/duplicates/{path}"
        if path == "chosen":
            ids = await db.scalars(
                text(
                    "SELECT id FROM public.articles WHERE project_id = :p ORDER BY created_at LIMIT 5"
                ),
                {"p": project_id},
            )
            url = f"/api/v1/projects/{project_id}/duplicates/groups?" + "&".join(
                f"chosen={article_id}" for article_id in ids
            )
        whole = await _whole_reads(db)
        async with client_as(str(SEED.primary_profile), db) as client:

            async def timed() -> tuple[Response, float]:
                started = time.perf_counter()
                got = await client.get(url)
                return got, (time.perf_counter() - started) * 1000

            for _ in range(3):
                response, took = await read_within(db, "1s", timed)
                ms = min(ms, took)
        kb = len(response.content) / 1024
        assert await _whole_reads(db) == whole, f"{path} reads the answers of every project"
        assert response.status_code == 200, response.text
        slow = f" OVER {ceilings_ms[path]} ms" if ms >= ceilings_ms[path] else ""
        big = " OVER 200 KB" if path in ("groups", "removed") and kb >= 200 else ""
        return response.json()["data"], f"{path}: {ms:.0f} ms, {kb:.0f} KB{slow}{big}"

    async def reads(db: AsyncSession, project_id: UUID, statistics: str) -> list[str]:
        got = {path: await read(db, project_id, path) for path in ceilings_ms}
        lines = [f"groups of {group_size}, {statistics}, {line}" for _, line in got.values()]
        print("", *lines, sep="\n")
        assert (got["check"][0]["groups"], got["check"][0]["removed"]) == (waiting, _REMOVED)
        assert got["groups"][0]["total"] == waiting
        assert len(got["groups"][0]["groups"]) == (20 if group_size == 2 else 3)
        assert (got["removed"][0]["total"], len(got["removed"][0]["items"])) == (_REMOVED, 50)
        assert len(got["removed/ids"][0]["article_ids"]) == _REMOVED
        (chosen,) = got["chosen"][0]["groups"]
        worked = [copy["work"] for copy in chosen["copies"]]
        assert sorted(worked, key=str) == [None, None, None, "full_text", "title_abstract"]
        return [line for line in lines if "OVER" in line]

    try:
        async with outdated_statistics(_engine, lambda db: _fill_groups(db, group_size)) as (
            db,
            project_id,
        ):
            over = await reads(db, project_id, "no table is known")
            async with a_few_rows_known(_engine):
                over += await reads(db, project_id, "a few rows are known")
            await db.execute(text(f"ANALYZE {POINTING_TABLES}"))
            over += await reads(db, project_id, "only the articles are unknown")
    finally:
        app.dependency_overrides.clear()
    assert over == []
