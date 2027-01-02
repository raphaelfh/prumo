"""The report's read: what was searched, where, when and how. No source and no model is called."""

from __future__ import annotations

import logging
import re
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from httpx import Response
from sqlalchemy import event, func, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.models.article_author import ArticleSyncRun
from app.models.search_run import SearchRun
from app.models.search_strategy import SearchStrategy
from app.models.search_suggestion import SearchSuggestionRun
from app.repositories.search_suggestion_repository import SearchSuggestionRepository
from app.schemas.search_suggestion import SuggestionDecision
from app.services.search.listing import list_searches
from app.services.search.report import search_report
from app.services.search.strategy import save_strategy
from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.protocol_search import commit_to_protocol, set_fields, set_text
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import add_member, make_screening_article
from tests.integration.helpers.search_events import (
    add_event,
    add_run,
    add_search,
    withdraw_search,
)
from tests.integration.helpers.search_listing import RunHere, run_here
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.search_terms import saved_strategy
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
_REGISTER = {
    "api_version": "2.0.5",
    "data_timestamp": "2026-12-22T10:00:05",
    "synonyms_added": True,
    "concepts": [{"id": "c1", "name": "Population"}],
    "left_out": [],
    "as_phrase": [],
}
_DATES = {"dates": {"from_date": "2010-01-01", "to_date": None, "reason": "New criteria"}}
_FILTER = {"kind": "filter", "note": "Diagnosis", "reference": "Haynes 2005"}
_OLDER = {"kind": "strategy", "note": "Sepsis block", "reference": "Fleuren 2020"}


def _on(db: AsyncSession) -> Factory:
    """The helpers that open a session of their own, on the test's one, so all is rolled back."""

    @asynccontextmanager
    async def same() -> AsyncIterator[AsyncSession]:
        yield db

    return cast(Factory, same)


async def _get(db: AsyncSession, pid: UUID, person: UUID = MANAGER, of: str = "search") -> Response:
    db.expire_all()  # some helpers write past the ORM
    async with client_as(str(person), db) as client:
        path = "prisma" if of == "prisma" else f"reporting/{of}"
        return await client.get(f"/api/v1/projects/{pid}/{path}")


async def _report(db: AsyncSession, pid: UUID, person: UUID = MANAGER) -> dict[str, Any]:
    response = await _get(db, pid, person)
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json()["data"])


async def _change(db: AsyncSession, search: UUID, **values: Any) -> None:
    await db.execute(update(SearchRun).where(SearchRun.id == search).values(**values))


async def _file(
    db: AsyncSession, pid: UUID, search: UUID, imported: int, *, status: str = "completed"
) -> None:
    """One file of ``search``; every file has a hash of its own."""
    run = await add_run(db, pid, "ris", search=search)
    await db.execute(
        update(ArticleSyncRun)
        .where(ArticleSyncRun.id == run)
        .values(file_name="a.ris", file_sha256=uuid4().hex * 2, persisted=imported, status=status)
    )


def _snapshot(raw: dict[str, Any], *, protocol_version: int | None = None) -> dict[str, Any]:
    """What a run keeps of its strategy, as ``run_snapshot`` writes it."""
    return {
        "row_version": 1,
        "document": document(raw).model_dump(mode="json"),
        "protocol_version": protocol_version,
    }


async def _pubmed(db: AsyncSession, pid: UUID, query: str, **values: Any) -> UUID:
    search = await add_search(db, pid, "pubmed", query=query)
    if values:
        await _change(db, search, **values)
    return search


async def _save(db: AsyncSession, pid: UUID, version: int, raw: dict[str, Any]) -> int:
    saved = await save_strategy(
        db, project_id=pid, user_id=MANAGER, row_version=version, document=document(raw)
    )
    return saved.row_version


async def _break_strategy(db: AsyncSession, pid: UUID) -> None:
    await db.execute(
        update(SearchStrategy)
        .where(SearchStrategy.project_id == pid)
        .values(document={"version": 99})
    )


# ---- searches


async def test_identified_is_the_diagrams(db_session: AsyncSession) -> None:
    db = db_session
    pid = await make_project(db)
    embase = await add_search(db, pid, "embase", searched_on=date(2026, 3, 1))
    run = await add_run(db, pid, "ris", search=embase)
    for n in range(2):
        article = await make_screening_article(db, pid, ingestion_source="RIS")
        await add_event(db, run, article, "inserted", f"L{n}")
    pubmed = await add_run(db, pid, "pubmed", search=await add_search(db, pid, "pubmed"))
    found = await make_screening_article(db, pid, ingestion_source="PUBMED")
    await add_event(db, pubmed, found, "inserted", "1", "1")
    unsearched = await make_screening_article(db, pid, ingestion_source="PUBMED")
    await add_event(db, await add_run(db, pid, "pubmed"), unsearched, "inserted", "2", "2")

    report = await _report(db, pid)
    prisma = (await _get(db, pid, of="prisma")).json()["data"]

    assert [(s["source"], s["count"], s["unsearched_count"]) for s in report["identified"]] == [
        ("pubmed", 2, 1),
        ("embase", 2, 0),
    ]
    assert report["identified"] == prisma["identified"]
    assert report["identified_total"] == prisma["identified_total"] == 4


async def test_found_and_imported_stand_per_search(db_session: AsyncSession) -> None:
    db = db_session
    pid = await make_project(db)
    embase = await add_search(db, pid, "embase", searched_on=date(2026, 3, 1), reported_count=812)
    await _change(db, embase, platform="Ovid")
    await _file(db, pid, embase, 500)
    await _file(db, pid, embase, 310)
    scopus = await add_search(db, pid, "scopus", searched_on=date(2026, 3, 2))
    await _file(db, pid, scopus, 7)

    first, second = (await _report(db, pid))["searches"]

    assert first == {
        "id": str(embase),
        "source": "embase",
        "source_label": None,
        "kind": "database",
        "platform": "Ovid",
        "searched_on": "2026-03-01",
        "query_text": None,
        "query_origin": "not_recorded",
        "reading": None,
        "skipped": [],
        "register_run": None,
        "found": 812,
        "imported": 810,
        "repeated": 0,
        "refused": 0,
        "not_found": 0,
        "unreadable": 0,
        "not_imported_reason": None,
        "unfinished": False,
        "limits_state": "not_recorded",
        "limits": None,
        "limits_note": None,
        "protocol_version": None,
    }
    assert (second["id"], second["found"], second["imported"]) == (str(scopus), None, 7)


async def test_withdrawn_searches_are_left_out(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    live = await add_search(db_session, pid, "embase")
    await add_search(db_session, pid, "scopus", withdrawn=True)

    assert [s["id"] for s in (await _report(db_session, pid))["searches"]] == [str(live)]


async def test_searches_are_oldest_first(db_session: AsyncSession) -> None:
    """By the day searched, then by when each was recorded, then by id."""
    db = db_session
    pid = await make_project(db)
    now = datetime.now(UTC)
    june = await add_search(db, pid, "embase", searched_on=date(2026, 6, 1))
    twins = [await add_search(db, pid, "scopus", searched_on=date(2026, 3, 1)) for _ in range(2)]
    recorded_before = await add_search(db, pid, "wos", searched_on=date(2026, 3, 1))
    await _change(db, june, created_at=now - timedelta(days=9))
    for twin in twins:
        await _change(db, twin, created_at=now)
    await _change(db, recorded_before, created_at=now - timedelta(days=1))

    ids = [s["id"] for s in (await _report(db, pid))["searches"]]

    assert ids == [str(one) for one in (recorded_before, *sorted(twins), june)]


async def test_a_split_search_is_two_searches(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    for years in ("2000:2010[dp]", "2011:2026[dp]"):
        await _pubmed(db_session, pid, f"asthma AND {years}")

    searches = (await _report(db_session, pid))["searches"]

    assert sorted(s["query_text"] for s in searches) == [
        "asthma AND 2000:2010[dp]",
        "asthma AND 2011:2026[dp]",
    ]


@pytest.mark.parametrize(
    ("third", "error_code", "status", "expected"),
    [
        ("failed", "PARSE_ERROR", "completed", (False, 1)),
        ("failed", None, "completed", (True, 0)),
        ("failed", None, "failed", (True, 0)),
        ("failed", None, "running", (True, 0)),
        # Every record has its answer: the worker died before it wrote that it had ended.
        ("inserted", None, "failed", (False, 0)),
        ("inserted", None, "completed", (False, 0)),
        ("not_found", None, "completed", (False, 0)),
    ],
    ids=["unreadable", "one-failed", "failed", "running", "all-answered", "whole", "not-found"],
)
async def test_unfinished(
    db_session: AsyncSession,
    third: str,
    error_code: str | None,
    status: str,
    expected: tuple[bool, int],
) -> None:
    pid = await make_project(db_session)
    here: RunHere = await run_here(
        _on(db_session), pid, status=status, events={"1": "inserted", "2": "inserted"}
    )
    await add_event(db_session, here.run_id, None, third, rid="3", pmid="3", error_code=error_code)

    [search] = (await _report(db_session, pid))["searches"]

    assert (search["unfinished"], search["unreadable"]) == expected
    assert search["not_found"] == (third == "not_found")


@pytest.mark.parametrize("status", ["completed", "failed"])
async def test_a_file_that_is_not_complete_is_unfinished(
    db_session: AsyncSession, status: str
) -> None:
    pid = await make_project(db_session)
    embase = await add_search(db_session, pid, "embase")
    await _file(db_session, pid, embase, 5)
    await _file(db_session, pid, embase, 5, status=status)

    [search] = (await _report(db_session, pid))["searches"]

    assert search["unfinished"] is (status == "failed")


# ---- limits


def _written(raw: dict[str, Any], **changes: Any) -> dict[str, Any]:
    """The stored form of ``raw``, with ``changes`` this code would refuse to save."""
    kept = _snapshot(raw)
    kept["document"] |= changes
    return kept


_NOTED = text_mode("asthma") | {"limits_note": "English only"}


@pytest.mark.parametrize(
    ("source", "values", "expected"),
    [
        (
            "pubmed",
            {"strategy_snapshot": _snapshot(blocks("a", limits=_DATES), protocol_version=4)},
            ("listed", None, 4),
        ),
        ("pubmed", {"strategy_snapshot": _snapshot(blocks("a"))}, ("none", None, None)),
        ("pubmed", {"strategy_snapshot": _snapshot(_NOTED)}, ("note", "English only", None)),
        (
            "pubmed",
            {"strategy_snapshot": _snapshot(text_mode("a"))},
            ("in_query", None, None),
        ),
        ("pubmed", {}, ("in_query", None, None)),
        (
            "embase",
            {"query_origin": "pasted", "limits_note": "Humans"},
            ("note", "Humans", None),
        ),
        ("embase", {"query_origin": "pasted"}, ("not_recorded", None, None)),
        (
            "pubmed",
            {"strategy_snapshot": _written(blocks("a"), version=3)},
            ("unreadable", None, None),
        ),
        (
            "pubmed",
            {"strategy_snapshot": _written(blocks("a"), limits={"zznew": {"reason": "x"}})},
            ("unreadable", None, None),
        ),
        (
            "pubmed",
            {"strategy_snapshot": _written(blocks("a"), mode="zznew")},
            ("unreadable", None, None),
        ),
        (
            "clinicaltrials",
            {
                "strategy_snapshot": _snapshot(blocks("a", limits=_DATES)),
                "source_detail": _REGISTER,
            },
            ("not_sent", None, None),
        ),
    ],
    ids=[
        "listed",
        "none",
        "text-note",
        "text",
        "pasted-here",
        "outside-note",
        "outside",
        "version-3",
        "unknown-limit",
        "unknown-mode",
        "register",
    ],
)
async def test_limits_are_those_the_search_kept(
    db_session: AsyncSession,
    source: str,
    values: dict[str, Any],
    expected: tuple[str, str | None, int | None],
) -> None:
    pid = await make_project(db_session)
    search = await add_search(db_session, pid, source, query="asthma")
    if values:
        await _change(db_session, search, **values)

    [row] = (await _report(db_session, pid))["searches"]

    assert (row["limits_state"], row["limits_note"], row["protocol_version"]) == expected
    if expected[0] == "listed":
        assert row["limits"] == {**_DATES, "languages": None, "types": None, "humans": None}
    else:
        assert row["limits"] is None
    assert (row["register_run"] is not None) is (source == "clinicaltrials")


async def test_changing_the_strategy_does_not_change_a_past_search(
    db_session: AsyncSession,
) -> None:
    pid = await make_project(db_session)
    raw = blocks("asthma", limits=_DATES)
    version = await saved_strategy(_on(db_session), pid, MANAGER, raw)
    await _pubmed(db_session, pid, "asthma[tiab]", strategy_snapshot=_snapshot(raw))
    before = (await _report(db_session, pid))["searches"]

    await _save(db_session, pid, version, blocks("stroke"))

    assert before[0]["limits_state"] == "listed"
    assert (await _report(db_session, pid))["searches"] == before


async def test_a_search_withdrawn_during_the_read_keeps_its_limits(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The searches and their limits are two statements: one report never mixes two moments."""
    pid = await make_project(db_session)
    kept = _snapshot(blocks("a", limits=_DATES))
    search = await _pubmed(db_session, pid, "asthma", strategy_snapshot=kept)

    async def then_withdrawn(*args: Any, **kwargs: Any) -> Any:
        listed = await list_searches(*args, **kwargs)
        await withdraw_search(db_session, search)
        return listed

    monkeypatch.setattr("app.services.search.report.list_searches", then_withdrawn)
    [row] = (await _report(db_session, pid))["searches"]

    assert (row["id"], row["limits_state"]) == (str(search), "listed")


# ---- the strategy

_Setup = Callable[[AsyncSession, UUID], Awaitable[None]]


async def _no_strategy(_db: AsyncSession, _pid: UUID) -> None:
    return None


async def _held_by_the_protocol(db: AsyncSession, pid: UUID) -> None:
    """The working strategy moved on after the save: another filter, and an article more."""
    version = await saved_strategy(
        _on(db), pid, MANAGER, blocks("asthma", reused=[_OLDER, _FILTER])
    )
    await commit_to_protocol(_on(db), pid, MANAGER, version)
    article = {"kind": "pmid", "value": "11"}
    await _save(db, pid, version, blocks("stroke", known_articles=[article], reused=[_FILTER]))


async def _typed(db: AsyncSession, pid: UUID) -> None:
    await saved_strategy(_on(db), pid, MANAGER, blocks("asthma", reused=[_FILTER]))
    await set_text(db, pid, "We will search four databases.")


async def _twice(db: AsyncSession, pid: UUID) -> None:
    raw = text_mode("asthma") | {"reused": [_FILTER]}
    await saved_strategy(_on(db), pid, MANAGER, raw)
    await set_text(db, pid, "asthma\nand again\nasthma")


async def _nothing_to_search(db: AsyncSession, pid: UUID) -> None:
    article = {"kind": "doi", "value": "10.1000/xyz"}
    await saved_strategy(_on(db), pid, MANAGER, blocks(known_articles=[article], reused=[_FILTER]))


@pytest.mark.parametrize(
    ("setup", "expected"),
    [
        (_held_by_the_protocol, (1, [_OLDER, _FILTER], "protocol")),
        (_typed, (0, [_FILTER], "working")),
        (_twice, (0, [_FILTER], "working")),
        (_nothing_to_search, (1, [_FILTER], "working")),
        (_no_strategy, None),
    ],
    ids=["protocol", "typed", "twice", "no-concept", "none"],
)
async def test_strategy_facts(
    db_session: AsyncSession, setup: _Setup, expected: tuple[int, list[Any], str] | None
) -> None:
    pid = await make_project(db_session)
    await setup(db_session, pid)

    report = await _report(db_session, pid)

    assert report["strategy_unreadable"] is False
    if expected is None:
        assert report["strategy"] is None
        return
    known, reused, reused_from = expected
    assert report["strategy"] == {
        "known_articles": known,
        "reused": reused,
        "reused_from": reused_from,
        "peer_review": None,
    }


def _reviewed(query: str) -> dict[str, Any]:
    review = {"name": "Ana Lima", "reviewed_on": "2026-02-03", "query_text": query}
    return {"version": 2, "peer_review": review}


async def test_peer_review(db_session: AsyncSession) -> None:
    """Recorded after the save to the protocol. A line break around the query changes nothing."""
    db = db_session
    pid = await make_project(db)
    raw = text_mode("asthma AND child")
    version = await saved_strategy(_on(db), pid, MANAGER, raw)
    await commit_to_protocol(_on(db), pid, MANAGER, version)
    await _save(db, pid, version, raw | _reviewed("asthma AND child"))
    ran = await _pubmed(db, pid, "asthma AND child\n")
    await _pubmed(db, pid, "asthma")
    await withdraw_search(db, await _pubmed(db, pid, "asthma AND child"))
    await add_search(db, pid, "pubmed")  # its query was not kept
    embase = await add_search(db, pid, "embase")
    await _change(db, embase, query_text="asthma AND child", query_origin="pasted")

    strategy = (await _report(db, pid))["strategy"]

    assert strategy["peer_review"] == {
        "name": "Ana Lima",
        "reviewed_on": "2026-02-03",
        "ran_in": [str(ran)],
    }


async def test_a_reviewed_query_that_was_not_run(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    raw = text_mode("asthma") | _reviewed("asthma")
    version = await saved_strategy(_on(db_session), pid, MANAGER, raw)
    await commit_to_protocol(_on(db_session), pid, MANAGER, version)
    await _pubmed(db_session, pid, "stroke")

    strategy = (await _report(db_session, pid))["strategy"]

    assert strategy["peer_review"]["ran_in"] == []


async def test_a_review_only_the_protocols_strategy_has(db_session: AsyncSession) -> None:
    """As the Search view keeps it when the protocol's strategy takes the place."""
    pid = await make_project(db_session)
    raw = text_mode("asthma") | _reviewed("asthma")
    version = await saved_strategy(_on(db_session), pid, MANAGER, raw)
    await commit_to_protocol(_on(db_session), pid, MANAGER, version)
    await _save(db_session, pid, version, text_mode("stroke"))

    strategy = (await _report(db_session, pid))["strategy"]

    assert strategy["peer_review"]["name"] == "Ana Lima"


@pytest.mark.parametrize("title", ["Sepsis models", "  "], ids=["written", "blank"])
async def test_the_title(db_session: AsyncSession, title: str) -> None:
    pid = await make_project(db_session)
    await db_session.execute(
        text("UPDATE public.projects SET review_title = :title WHERE id = :pid"),
        {"title": title, "pid": pid},
    )

    report = await _report(db_session, pid)

    assert report["title"] == ("Sepsis models" if title.strip() else f"throwaway {pid}")


_PLANNED = {
    "databases": ["PubMed", "Embase (Ovid)"],
    "other_id_methods": "Citation searching",
    "unpublished_studies": "  ",
}


async def test_the_protocols_fields_are_told_as_written(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await set_fields(db_session, pid, {"protocol_metadata": _PLANNED})

    report = await _report(db_session, pid)

    assert report["databases"] == ["PubMed", "Embase (Ovid)"]
    assert report["other_methods"] == "Citation searching"
    assert report["unpublished_studies"] is None


async def test_an_unreadable_strategy_does_not_close_the_report(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await set_fields(db_session, pid, {"protocol_metadata": _PLANNED})
    await saved_strategy(_on(db_session), pid, MANAGER, blocks("asthma"))
    await _break_strategy(db_session, pid)
    await add_search(db_session, pid, "embase")

    report = await _report(db_session, pid)

    assert (report["strategy"], report["strategy_unreadable"]) == (None, True)
    assert len(report["searches"]) == 1
    assert report["databases"] == ["PubMed", "Embase (Ovid)"]


# ---- the use of AI


async def _suggestion(
    db: AsyncSession,
    pid: UUID,
    *,
    words: int = 0,
    outcome: str | None = "done",
    kept: bool = True,
    model: str = "zz-model",
    question: bool = True,
    concept: str = "c1",
    unknown_headings: int = 0,
) -> UUID:
    """A run of suggested terms; ``outcome`` ``None`` leaves it open, ``kept`` its snapshot."""
    runs = SearchSuggestionRepository(db)
    engine = {"provider": "openai", "model": model, "connection_id": str(uuid4())}
    run_id = await runs.add(
        project_id=pid,
        created_by=MANAGER,
        request_id=uuid4(),
        concept_id=concept,
        strategy_version=1,
        sends_question=question,
        engine=engine,
        prompt={"name": "p", "version": "v"},
        queue_seconds=300,
    )
    assert run_id is not None
    if kept:
        snapshot = {
            "engine": engine,
            "question_sent": question,
            "key_scope": "user",
            "usage": {"prompt_tokens": 9},
        }
        assert await runs.keep_snapshot(pid, run_id, snapshot)
    if outcome is not None:
        assert await runs.finish(
            pid,
            run_id,
            outcome=cast(Any, outcome),
            error_code="TIMEOUT" if outcome == "failed" else None,
            candidates=[
                {"term": {"kind": "word", "text": f"zzterm{n}"}, "count": None}
                for n in range(words)
            ],
            unknown_headings=unknown_headings,
        )
    return run_id


async def _decide(
    db: AsyncSession, pid: UUID, run_id: UUID, by: UUID, *given: tuple[int, str]
) -> None:
    decisions = [
        SuggestionDecision.model_validate({"candidate": c, "verdict": v}) for c, v in given
    ]
    await SearchSuggestionRepository(db).decide(pid, run_id, decided_by=by, decisions=decisions)


def _use(offered: int = 0, accepted: int = 0, dismissed: int = 0, **fields: Any) -> dict[str, Any]:
    return {
        "model": "zz-model",
        "question_sent": True,
        "offered": offered,
        "accepted": accepted,
        "dismissed": dismissed,
        "undecided": offered - accepted - dismissed,
    } | fields


async def test_ai_use_counts_runs_with_a_snapshot(db_session: AsyncSession) -> None:
    db = db_session
    pid = await make_project(db)
    other = await add_member(db, pid, "reviewer")
    done = await _suggestion(db, pid, words=5)
    await _decide(db, pid, done, MANAGER, (0, "accepted"), (1, "accepted"), (2, "dismissed"))
    await _decide(db, pid, done, other, (0, "dismissed"))
    await _suggestion(db, pid, outcome="failed")
    await _suggestion(db, pid, outcome="failed", kept=False)

    use = (await _report(db, pid))["ai_use"]

    assert use == [
        {
            "model": "zz-model",
            "question_sent": True,
            "offered": 5,
            "accepted": 2,
            "dismissed": 1,
            "undecided": 2,
        }
    ]


@pytest.mark.parametrize(
    "run",
    [{"outcome": "failed"}, {"outcome": "nothing", "unknown_headings": 3}],
    ids=["failed", "nothing"],
)
async def test_a_run_that_offered_nothing_is_told(
    db_session: AsyncSession, run: dict[str, Any]
) -> None:
    pid = await make_project(db_session)
    await _suggestion(db_session, pid, **run)

    assert (await _report(db_session, pid))["ai_use"] == [_use()]


async def test_an_open_run_is_told_from_its_deadline_on(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    run_id = await _suggestion(db_session, pid, outcome=None)
    assert (await _report(db_session, pid))["ai_use"] == []

    await db_session.execute(
        update(SearchSuggestionRun)
        .where(SearchSuggestionRun.id == run_id)
        .values(deadline=func.clock_timestamp() - timedelta(seconds=1))
    )

    assert (await _report(db_session, pid))["ai_use"] == [_use()]


async def test_ai_use_is_one_row_per_label_and_question(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    for model, question, words in (
        ("zz-model", True, 1),
        ("gpt-5.6-luna", False, 2),
        ("zz-model", False, 3),
        ("zz-model", True, 4),
    ):
        await _suggestion(db_session, pid, model=model, question=question, words=words)

    use = (await _report(db_session, pid))["ai_use"]

    assert [(u["model"], u["question_sent"], u["offered"]) for u in use] == [
        ("GPT-5.6 Luna", False, 2),
        ("zz-model", False, 3),
        ("zz-model", True, 5),
    ]


# ---- who reads it, and what it costs


async def _filled(db: AsyncSession, pid: UUID, *, searches: int = 1) -> None:
    """A project with something in every part of the report; its texts begin with ``zz``."""
    raw = text_mode("zzquery") | _reviewed("zzquery")
    raw["peer_review"]["name"] = "zzreviewer"
    version = await saved_strategy(_on(db), pid, MANAGER, raw)
    await commit_to_protocol(_on(db), pid, MANAGER, version)
    await set_fields(db, pid, {"protocol_metadata": _PLANNED | {"other_id_methods": "zzmethods"}})
    for n in range(searches):
        here = await run_here(_on(db), pid, status="failed", events={"1": "inserted"})
        await _change(db, here.search_id, query_text="zzquery", strategy_snapshot=_snapshot(raw))
        await _file(db, pid, await add_search(db, pid, "embase"), n)
        run_id = await _suggestion(db, pid, words=2, concept=f"c{n}")
        await _decide(db, pid, run_id, MANAGER, (0, "accepted"))


async def test_ai_use_names_no_person(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    viewer = await add_member(db_session, pid, "viewer")
    await _filled(db_session, pid)

    response = await _get(db_session, pid, viewer)

    assert response.json()["data"]["ai_use"] == [_use(2, 1)]
    for hidden in (
        "created_by",
        "decided_by",
        "connection_id",
        "key_scope",
        "prompt_tokens",
        "request_id",
        "zzterm",
        str(MANAGER),
        "Integration Primary",
    ):
        assert hidden not in response.text, hidden


async def test_a_viewer_reads_what_a_manager_reads(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    viewer = await add_member(db_session, pid, "viewer")
    await _filled(db_session, pid)

    assert await _report(db_session, pid, viewer) == await _report(db_session, pid)


async def test_a_stranger_is_refused(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)
    await _filled(db_session, pid)

    response = await _get(db_session, pid, SEED.outsider_profile)

    assert response.status_code == 403
    assert "zz" not in response.text


def _empty(pid: UUID) -> dict[str, Any]:
    return {
        "title": f"throwaway {pid}",
        "identified": [],
        "identified_total": 0,
        "searches": [],
        "strategy": None,
        "strategy_unreadable": False,
        "databases": [],
        "other_methods": None,
        "unpublished_studies": None,
        "ai_use": [],
    }


async def test_another_project_never_leaks(db_session: AsyncSession) -> None:
    pid, other = await make_project(db_session), await make_project(db_session)
    await _filled(db_session, other)

    assert (await _report(db_session, other))["searches"]
    assert await _report(db_session, pid) == _empty(pid)


async def test_an_empty_project(db_session: AsyncSession) -> None:
    pid = await make_project(db_session)

    assert await _report(db_session, pid) == _empty(pid)


async def test_the_number_of_statements_is_fixed(db_session: AsyncSession) -> None:
    async def of(count: int) -> list[tuple[str, Any]]:
        pid = await make_project(db_session)
        await _filled(db_session, pid, searches=count)
        db_session.expire_all()
        ran: list[tuple[str, Any]] = []

        def keep(_conn: Any, _cursor: Any, statement: str, values: Any, *_: Any) -> None:
            ran.append((statement, values))

        bound = db_session.get_bind()
        event.listen(bound, "before_cursor_execute", keep)
        try:
            report = await search_report(db_session, project_id=pid, user_id=MANAGER)
        finally:
            event.remove(bound, "before_cursor_execute", keep)
        assert len(report.searches) == 2 * count
        return ran

    one, many = await of(1), await of(12)

    assert one and len(one) == len(many)
    # The document can be 1.1 MB: only these parts of the snapshot leave the database.
    read = re.compile(r"\bstrategy_snapshot\b(?! IS NOT NULL)((?:\[\$\d+::TEXT\])*)")
    assert {
        tuple(values[int(key) - 1] for key in re.findall(r"\$(\d+)", path))
        for statement, values in many
        for path in read.findall(statement)
    } == {
        ("document", "version"),
        ("document", "mode"),
        ("document", "limits"),
        ("document", "limits_note"),
        ("protocol_version",),
    }


async def test_no_text_is_logged(
    db_session: AsyncSession, caplog: pytest.LogCaptureFixture
) -> None:
    pid = await make_project(db_session)
    await _filled(db_session, pid)
    broken = await add_search(db_session, pid, "pubmed", query="zzquery")
    kept = _written(blocks("a"), limits={"zzlimit": 1})
    await _change(db_session, broken, strategy_snapshot=kept)

    with caplog.at_level(logging.DEBUG), capture_logs() as logs:
        report = await _report(db_session, pid)
        await _break_strategy(db_session, pid)
        await _report(db_session, pid)

    assert report["other_methods"] == "zzmethods"
    assert report["strategy"]["peer_review"]["name"] == "zzreviewer"
    assert "unreadable" in {search["limits_state"] for search in report["searches"]}
    told = f"{logs!r} {caplog.text}"
    assert told.strip() and "zz" not in told
