"""The repository of suggested terms: a run's states, and what people did with its candidates."""

from __future__ import annotations

from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.search_suggestion import SearchSuggestionDecision, SearchSuggestionRun
from app.repositories.search_suggestion_repository import (
    CLAIM_MARGIN_SECONDS,
    ModelUse,
    SearchSuggestionRepository,
    SuggestionWriteError,
)
from app.schemas.search_suggestion import SuggestionDecision
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

PERSON = SEED.primary_profile
CANDIDATES = [
    {"term": {"kind": "word", "text": "sepsis"}, "count": None},
    {"term": {"kind": "word", "text": "septic shock"}, "count": None},
]
SNAPSHOT = {"engine": {"provider": "openai", "model": "m"}, "question_sent": True}


@pytest.fixture
def repo(db_session: AsyncSession) -> SearchSuggestionRepository:
    return SearchSuggestionRepository(db_session)


async def _try_add(
    repo: SearchSuggestionRepository, project_id: UUID, **fields: Any
) -> UUID | None:
    values: dict[str, Any] = {
        "created_by": PERSON,
        "request_id": uuid4(),
        "concept_id": "population",
        "strategy_version": 3,
        "sends_question": False,
        "engine": {"provider": "openai"},
        "prompt": {"name": "p", "version": "v"},
        "queue_seconds": 300,
    } | fields
    return await repo.add(project_id=project_id, **values)


async def _add(repo: SearchSuggestionRepository, project_id: UUID, **fields: Any) -> UUID:
    run_id = await _try_add(repo, project_id, **fields)
    assert run_id is not None
    return run_id


async def _expire(repo: SearchSuggestionRepository, run_id: UUID) -> None:
    await repo.db.execute(
        update(SearchSuggestionRun)
        .where(SearchSuggestionRun.id == run_id)
        .values(deadline=func.clock_timestamp() - timedelta(seconds=1))
        .execution_options(synchronize_session=False)
    )


async def _read(repo: SearchSuggestionRepository, project_id: UUID, run_id: UUID) -> Any:
    found = await repo.one(project_id, run_id)
    assert found is not None
    return found.run


async def test_a_run_is_stored_as_it_was_asked(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    request_id = uuid4()
    run = await _read(repo, project_id, await _add(repo, project_id, request_id=request_id))
    assert (run.created_by, run.request_id, run.concept_id) == (PERSON, request_id, "population")
    assert (run.strategy_version, run.sends_question) == (3, False)
    assert (run.engine, run.prompt) == ({"provider": "openai"}, {"name": "p", "version": "v"})
    assert (run.claimed_at, run.finished_at, run.outcome, run.generation_snapshot) == (None,) * 4
    assert (run.candidates, run.unknown_headings, run.unchecked_headings) == ([], 0, 0)
    assert abs(run.deadline - run.created_at - timedelta(seconds=300)) < timedelta(seconds=5)


async def test_a_run_is_claimed_once(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    claimed = await repo.claim(run_id, 150)
    assert claimed is not None and claimed.id == run_id and claimed.claimed_at is not None
    open_for = claimed.deadline - claimed.claimed_at
    assert abs(open_for - timedelta(seconds=150 + CLAIM_MARGIN_SECONDS)) < timedelta(seconds=5)
    assert await repo.claim(run_id, 150) is None


async def test_a_run_past_its_deadline_is_not_claimed(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    await _expire(repo, run_id)
    assert await repo.claim(run_id, 150) is None
    assert (await _read(repo, project_id, run_id)).claimed_at is None


async def test_a_closed_run_is_not_claimed(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    assert await repo.finish(project_id, run_id, outcome="nothing")
    assert await repo.claim(run_id, 150) is None


async def test_finish_refuses_a_closed_or_late_run(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    closed = await _add(repo, project_id)
    assert await repo.finish(
        project_id,
        closed,
        outcome="done",
        candidates=CANDIDATES,
        unknown_headings=2,
        unchecked_headings=1,
        snapshot=SNAPSHOT,
    )
    assert not await repo.finish(project_id, closed, outcome="failed", error_code="TIMEOUT")
    run = await _read(repo, project_id, closed)
    assert (run.outcome, run.error_code, run.candidates) == ("done", None, CANDIDATES)
    assert (run.unknown_headings, run.unchecked_headings) == (2, 1)
    assert run.generation_snapshot == SNAPSHOT and run.finished_at is not None

    late = await _add(repo, project_id)
    await _expire(repo, late)
    assert not await repo.finish(project_id, late, outcome="done", candidates=CANDIDATES)
    run = await _read(repo, project_id, late)
    assert (run.finished_at, run.candidates) == (None, [])


async def test_finish_unclaimed_leaves_a_claimed_run_open(
    repo: SearchSuggestionRepository,
) -> None:
    project_id = await make_project(repo.db)
    failed: dict[str, Any] = {"outcome": "failed", "error_code": "STOPPED", "unclaimed": True}
    claimed = await _add(repo, project_id)
    await repo.claim(claimed, 150)
    assert not await repo.finish(project_id, claimed, **failed)
    assert (await _read(repo, project_id, claimed)).finished_at is None

    waiting = await _add(repo, project_id, concept_id="intervention")
    assert await repo.finish(project_id, waiting, **failed)
    assert (await _read(repo, project_id, waiting)).error_code == "STOPPED"


async def test_a_snapshot_is_kept_only_in_an_open_run(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    assert await repo.keep_snapshot(project_id, run_id, SNAPSHOT)
    assert (await _read(repo, project_id, run_id)).generation_snapshot == SNAPSHOT

    await repo.finish(project_id, run_id, outcome="nothing")
    assert not await repo.keep_snapshot(project_id, run_id, {"other": 1})
    assert (await _read(repo, project_id, run_id)).generation_snapshot == SNAPSHOT

    late = await _add(repo, project_id)
    await _expire(repo, late)
    assert not await repo.keep_snapshot(project_id, late, SNAPSHOT)
    assert (await _read(repo, project_id, late)).generation_snapshot is None


async def test_finish_without_a_snapshot_leaves_the_stored_one(
    repo: SearchSuggestionRepository,
) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    await repo.keep_snapshot(project_id, run_id, SNAPSHOT)
    assert await repo.finish(project_id, run_id, outcome="failed", error_code="TIMEOUT")
    assert (await _read(repo, project_id, run_id)).generation_snapshot == SNAPSHOT


async def test_closing_an_expired_run_leaves_its_snapshot(
    repo: SearchSuggestionRepository,
) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    await repo.keep_snapshot(project_id, run_id, SNAPSHOT)
    await _expire(repo, run_id)
    await repo.close_expired(project_id, "population")
    run = await _read(repo, project_id, run_id)
    assert (run.outcome, run.error_code) == ("failed", "STOPPED")
    assert run.finished_at is not None and run.generation_snapshot == SNAPSHOT


async def test_find_prefers_the_request_then_the_open_run(
    repo: SearchSuggestionRepository,
) -> None:
    project_id = await make_project(repo.db)
    request_id = uuid4()

    async def found(request: UUID, concept: str = "population") -> UUID | None:
        run = await repo.find(project_id, request_id=request, concept_id=concept)
        return None if run is None else run.id

    ended = await _add(repo, project_id, request_id=request_id)
    await repo.finish(project_id, ended, outcome="nothing")
    assert await found(uuid4()) is None  # an ended run answers only its own request

    under_way = await _add(repo, project_id)
    assert await found(request_id) == ended
    assert await found(uuid4()) == under_way
    assert await found(uuid4(), "intervention") is None

    await _expire(repo, under_way)
    assert await found(uuid4()) is None


async def test_newest_gives_one_run_per_concept(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    old = await _add(repo, project_id)
    await repo.finish(project_id, old, outcome="nothing")
    new = await _add(repo, project_id)
    late = await _add(repo, project_id, concept_id="intervention")
    await _expire(repo, late)
    await _add(repo, await make_project(repo.db), concept_id="outcome")

    found = await repo.newest(project_id)
    assert [(item.run.id, item.expired) for item in found] == [(late, True), (new, False)]
    assert [item.run.id for item in await repo.newest(project_id, limit=1)] == [late]


async def test_an_ended_run_is_not_expired(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    await repo.finish(project_id, run_id, outcome="nothing")
    await _expire(repo, run_id)
    found = await repo.one(project_id, run_id)
    assert found is not None and found.expired is False


async def test_an_expired_open_run_makes_room(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    first = await _add(repo, project_id)
    other = await _add(repo, project_id, concept_id="intervention")
    await _expire(repo, other)

    await repo.close_expired(project_id, "population")
    assert await _try_add(repo, project_id) is None  # still in time, so it stays

    await _expire(repo, first)
    assert await _try_add(repo, project_id) is None  # expired, but not closed yet
    await repo.close_expired(project_id, "population")
    assert await _try_add(repo, project_id) is not None
    assert (await _read(repo, project_id, other)).finished_at is None


async def test_the_same_request_is_not_added_twice(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    request_id = uuid4()
    run_id = await _add(repo, project_id, request_id=request_id)
    await repo.finish(project_id, run_id, outcome="nothing")
    assert await _try_add(repo, project_id, request_id=request_id) is None


def _decisions(*items: tuple[int, str]) -> list[SuggestionDecision]:
    return [
        SuggestionDecision.model_validate({"candidate": candidate, "verdict": verdict})
        for candidate, verdict in items
    ]


async def test_accepted_wins_over_dismissed(repo: SearchSuggestionRepository) -> None:
    project_id = await make_project(repo.db)
    other = await add_member(repo.db, project_id, "reviewer")
    run_id = await _add(repo, project_id)
    await repo.decide(
        project_id,
        run_id,
        decided_by=PERSON,
        decisions=_decisions((0, "accepted"), (1, "dismissed")),
    )
    # The same verdict again, by somebody else, changes nothing.
    await repo.decide(
        project_id,
        run_id,
        decided_by=other,
        decisions=_decisions((0, "dismissed"), (1, "dismissed")),
    )
    assert await repo.verdicts([run_id]) == {(run_id, 0): "accepted", (run_id, 1): "dismissed"}
    rows = await repo.db.execute(
        select(
            SearchSuggestionDecision.candidate,
            SearchSuggestionDecision.verdict,
            SearchSuggestionDecision.decided_by,
        )
        .where(SearchSuggestionDecision.run_id == run_id)
        .order_by(SearchSuggestionDecision.candidate, SearchSuggestionDecision.verdict)
    )
    assert [tuple(row) for row in rows] == [
        (0, "accepted", PERSON),
        (0, "dismissed", other),
        (1, "dismissed", PERSON),
    ]
    assert await repo.verdicts([]) == {}


async def test_use_by_model_counts_a_candidate_once(repo: SearchSuggestionRepository) -> None:
    """Over the runs of one model; what two people decided differently counts as accepted."""
    project_id = await make_project(repo.db)
    other = await add_member(repo.db, project_id, "reviewer")
    for _ in range(2):
        run_id = await _add(repo, project_id)
        await repo.finish(
            project_id, run_id, outcome="done", candidates=CANDIDATES, snapshot=SNAPSHOT
        )
        for person, verdict in ((PERSON, "accepted"), (other, "dismissed")):
            await repo.decide(
                project_id, run_id, decided_by=person, decisions=_decisions((0, verdict))
            )
    unsent = await _add(repo, project_id)
    await repo.finish(project_id, unsent, outcome="failed", error_code="TIMEOUT")

    assert await repo.use_by_model(project_id) == [
        ModelUse("openai", "m", question_sent=True, offered=4, accepted=2, dismissed=0)
    ]
    assert await repo.use_by_model(await make_project(repo.db)) == []


async def test_a_run_of_another_project_is_not_found(repo: SearchSuggestionRepository) -> None:
    mine, other = await make_project(repo.db), await make_project(repo.db)
    request_id = uuid4()
    run_id = await _add(repo, mine, request_id=request_id)

    assert await repo.one(other, run_id) is None
    assert await repo.find(other, request_id=request_id, concept_id="population") is None
    assert not await repo.keep_snapshot(other, run_id, SNAPSHOT)
    assert not await repo.finish(other, run_id, outcome="nothing")
    await repo.decide(other, run_id, decided_by=PERSON, decisions=_decisions((0, "accepted")))

    assert await repo.verdicts([run_id]) == {}
    assert (await _read(repo, mine, run_id)).finished_at is None


@pytest.mark.parametrize("write", ["add", "keep_snapshot", "finish"])
async def test_a_write_error_does_not_quote_the_row(
    repo: SearchSuggestionRepository, write: str
) -> None:
    project_id = await make_project(repo.db)
    run_id = await _add(repo, project_id)
    secret = "SECRET-TERM"
    unstorable = {"text": f"{secret}\x00"}  # Postgres refuses a NUL in jsonb
    with pytest.raises(SuggestionWriteError) as refused:
        async with repo.db.begin_nested():
            if write == "add":
                await _add(repo, project_id, concept_id="intervention", engine=unstorable)
            elif write == "keep_snapshot":
                await repo.keep_snapshot(project_id, run_id, unstorable)
            else:
                await repo.finish(project_id, run_id, outcome="done", candidates=[unstorable])
    assert secret not in str(refused.value)
    assert refused.value.__cause__ is None and refused.value.__context__ is None
