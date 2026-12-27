"""Reading and saving the search strategy (``app.services.search.strategy``).

A save commits, so every project here is committed.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from typing import Any
from uuid import UUID

import pytest
import pytest_asyncio
from sqlalchemy import select, text

from app.core.error_handler import ValidationError
from app.models.search_strategy import SearchStrategy
from app.schemas.search_strategy import (
    ProtocolLimitFields,
    StrategyPageRead,
    StrategyRead,
)
from app.services.search.strategy import (
    CurrentStrategy,
    StrategyChangedError,
    StrategyUnreadableError,
    current_strategy,
    read_page,
    save_strategy,
    strategy_at,
)
from tests.integration.conftest import SEED
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.search_strategy import blocks, document, text_mode
from tests.integration.helpers.shared_fixtures import throwaway_project

MANAGER = SEED.primary_profile
_POPULATION = "Adults with suspected sepsis"
_INDEX = "Blood lactate measured at admission"
_OUTCOMES = "Death within 30 days"


@pytest_asyncio.fixture
async def project(session_factory: Factory) -> AsyncIterator[UUID]:
    async with throwaway_project(session_factory) as pid:
        yield pid


async def _save(
    factory: Factory,
    pid: UUID,
    raw: dict[str, Any],
    *,
    row_version: int | None = None,
    user_id: UUID = MANAGER,
) -> StrategyRead:
    async with factory() as session:
        return await save_strategy(
            session,
            project_id=pid,
            user_id=user_id,
            row_version=row_version,
            document=document(raw),
        )


async def _page(factory: Factory, pid: UUID, user_id: UUID = MANAGER) -> StrategyPageRead:
    async with factory() as session:
        return await read_page(session, project_id=pid, user_id=user_id)


async def _stored(factory: Factory, pid: UUID) -> SearchStrategy:
    async with factory() as session:
        query = select(SearchStrategy).where(SearchStrategy.project_id == pid)
        return (await session.execute(query)).scalar_one()


async def _write_protocol(
    factory: Factory, pid: UUID, picots: dict[str, str], keywords: list[str]
) -> None:
    slots = {key: {"description": value} for key, value in picots.items()}
    async with factory() as session:
        await session.execute(
            text(
                "UPDATE public.projects SET review_type = 'diagnostic', "
                "picots_config_ai_review = CAST(:picots AS jsonb), "
                "review_keywords = CAST(:keywords AS jsonb) WHERE id = :pid"
            ),
            {"picots": json.dumps(slots), "keywords": json.dumps(keywords), "pid": str(pid)},
        )
        await session.commit()


# =================== proposals ===================


@pytest.mark.parametrize(
    ("picots", "keywords", "expected"),
    [
        (
            {"outcomes": _OUTCOMES, "index_models": _INDEX, "population": _POPULATION},
            ["sepsis", "lactate"],
            [
                ("population", "Population", _POPULATION, True),
                ("index_models", "Index test", _INDEX, True),
                ("outcomes", "Outcome(s)", _OUTCOMES, False),
            ],
        ),
        (
            {"population": _POPULATION},
            [],
            [("population", "Population", _POPULATION, True)],
        ),
        ({}, [], []),
    ],
    ids=["full", "partial", "empty"],
)
async def test_proposals_with_full_partial_and_empty_facts(
    session_factory: Factory,
    project: UUID,
    picots: dict[str, str],
    keywords: list[str],
    expected: list[tuple[str, str, str, bool]],
) -> None:
    await _write_protocol(session_factory, project, picots, keywords)

    page = await _page(session_factory, project)

    found = [(c.element, c.name, c.description, c.suggested) for c in page.concepts]
    assert found == expected
    assert page.keywords == keywords


async def test_no_protocol_text_becomes_a_term(session_factory: Factory, project: UUID) -> None:
    await _write_protocol(
        session_factory, project, {"population": _POPULATION, "index_models": _INDEX}, []
    )

    page = await _page(session_factory, project)

    assert page.strategy is None
    assert [c.description for c in page.concepts] == [_POPULATION, _INDEX]
    rest = page.model_dump(mode="json")
    for concept in rest["concepts"]:
        del concept["description"]
    assert _POPULATION not in json.dumps(rest)
    assert _INDEX not in json.dumps(rest)


@pytest.mark.parametrize(("role", "can_review"), [("reviewer", True), ("viewer", False)])
async def test_the_page_says_who_may_save(
    session_factory: Factory, project: UUID, role: str, can_review: bool
) -> None:
    async with session_factory() as session:
        member = await add_member(session, project, role)
        await session.commit()

    assert (await _page(session_factory, project, member)).can_review is can_review


# =================== saving ===================


async def test_the_first_save_makes_version_1(session_factory: Factory, project: UUID) -> None:
    saved = await _save(session_factory, project, blocks("sepsis", "septic shock"))

    assert saved.row_version == 1
    assert saved.query_text == '("sepsis"[tiab] OR "septic shock"[tiab])'
    assert saved.updated_by_name is not None
    page = await _page(session_factory, project)
    assert page.strategy == saved
    row = await _stored(session_factory, project)
    assert (row.created_by, row.updated_by) == (MANAGER, MANAGER)


async def test_a_save_makes_the_next_version(session_factory: Factory, project: UUID) -> None:
    async with session_factory() as session:
        second = await add_member(session, project, "reviewer")
        await session.commit()
    first = await _save(session_factory, project, blocks("sepsis"))

    saved = await _save(session_factory, project, blocks("lactate"), row_version=1, user_id=second)

    assert (saved.row_version, saved.query_text) == (2, '("lactate"[tiab])')
    assert saved.updated_by_name == "Screening Test User"
    assert saved.updated_at > first.updated_at
    row = await _stored(session_factory, project)
    assert (row.row_version, row.created_by, row.updated_by) == (2, MANAGER, second)


async def test_two_first_saves_at_once_make_one_strategy(
    session_factory: Factory, project: UUID
) -> None:
    results = await asyncio.gather(
        _save(session_factory, project, blocks("sepsis")),
        _save(session_factory, project, blocks("lactate")),
        return_exceptions=True,
    )

    (saved,) = [r for r in results if isinstance(r, StrategyRead)]
    (refused,) = [r for r in results if isinstance(r, StrategyChangedError)]
    assert saved.row_version == 1
    assert refused.details is not None
    assert refused.details["current"]["document"] == saved.document.model_dump(mode="json")
    assert (await _stored(session_factory, project)).row_version == 1


async def test_the_second_save_of_two_people_is_a_conflict(
    session_factory: Factory, project: UUID
) -> None:
    async with session_factory() as session:
        second = await add_member(session, project, "reviewer")
        await session.commit()
    await _save(session_factory, project, blocks("sepsis"))
    first = await _save(session_factory, project, blocks("lactate"), row_version=1)

    with pytest.raises(StrategyChangedError) as caught:
        await _save(
            session_factory, project, blocks("procalcitonin"), row_version=1, user_id=second
        )

    error = caught.value
    assert (error.status_code, error.code, error.message) == (
        409,
        "STRATEGY_CHANGED",
        "This strategy was changed elsewhere.",
    )
    assert error.details == {
        "current": first.model_dump(mode="json"),
        "your_query_text": '("procalcitonin"[tiab])',
    }
    row = await _stored(session_factory, project)
    assert (row.row_version, row.updated_by) == (2, MANAGER)
    assert row.document == first.document.model_dump(mode="json")


async def test_the_same_document_sent_again_is_not_a_conflict(
    session_factory: Factory, project: UUID
) -> None:
    await _save(session_factory, project, blocks("sepsis"))
    first = await _save(session_factory, project, blocks("lactate"), row_version=1)
    before = await _stored(session_factory, project)

    again = await _save(session_factory, project, blocks("lactate"), row_version=1)

    assert again == first
    assert again.row_version == 2
    after = await _stored(session_factory, project)
    assert (after.row_version, after.updated_at) == (2, before.updated_at)


async def test_a_version_of_a_strategy_nobody_saved_is_a_conflict(
    session_factory: Factory, project: UUID
) -> None:
    with pytest.raises(StrategyChangedError) as caught:
        await _save(session_factory, project, blocks("sepsis"), row_version=3)

    assert caught.value.details is None
    assert (await _page(session_factory, project)).strategy is None


async def test_reused_and_limits_come_back_as_saved(
    session_factory: Factory, project: UUID
) -> None:
    raw = blocks(
        "sepsis",
        limits={
            "dates": {"from_date": "2010-01-01", "to_date": None, "reason": "Assay introduced"},
            "languages": {"languages": ["english", "portuguese"], "reason": "Team reads them"},
            "types": {"types": ["Review"], "reason": "Umbrella review"},
            "humans": {"reason": "Clinical question"},
        },
        reused=[
            {"kind": "strategy", "note": "Population block", "reference": "Doe 2020"},
            {"kind": "filter", "note": "Diagnostic filter", "reference": "Haynes 2004"},
        ],
    )

    await _save(session_factory, project, raw)

    strategy = (await _page(session_factory, project)).strategy
    assert strategy is not None
    stored = strategy.document.model_dump(mode="json")
    assert stored["limits"] == raw["limits"]
    assert stored["reused"] == raw["reused"]


async def test_the_read_carries_the_protocol_fields(
    session_factory: Factory, project: UUID
) -> None:
    raw = blocks(
        "sepsis",
        limits={
            "dates": {"from_date": "2010-01-01", "reason": "Assay introduced"},
            "languages": {"languages": ["english", "portuguese"], "reason": "Team reads them"},
        },
    )

    saved = await _save(session_factory, project, raw)

    expected = ProtocolLimitFields(
        search_date_from="2010-01-01", language_restrictions="English, Portuguese"
    )
    assert saved.protocol_fields == expected
    strategy = (await _page(session_factory, project)).strategy
    assert strategy is not None
    assert strategy.protocol_fields == expected


async def test_a_document_with_a_review_is_stored_and_returned(
    session_factory: Factory, project: UUID
) -> None:
    review = {
        "name": "Ana Souza",
        "reviewed_on": "2026-01-10",
        "note": None,
        "query_text": '("sepsis"[tiab])',
    }

    saved = await _save(session_factory, project, blocks("sepsis", version=2, peer_review=review))

    assert saved.document.model_dump(mode="json")["peer_review"] == review
    assert (await _stored(session_factory, project)).document["peer_review"] == review
    assert (await _page(session_factory, project)).strategy == saved


async def test_a_query_above_50000_characters_is_refused(
    session_factory: Factory, project: UUID
) -> None:
    # Ten concepts of 100 terms print far past the bound of a query text.
    concepts = [
        {
            "id": f"c{n}",
            "name": "Concept",
            "terms": [{"kind": "word", "text": f"{n}-{m}-" + "x" * 60} for m in range(100)],
        }
        for n in range(10)
    ]

    with pytest.raises(ValidationError, match="The query is longer than 50,000 characters."):
        await _save(session_factory, project, blocks(concepts=concepts))

    assert (await _page(session_factory, project)).strategy is None


# =================== for other modules ===================


#: The document takes no part in the equality of a ``CurrentStrategy``.
_ANY = document(blocks())


async def _current(factory: Factory, pid: UUID) -> CurrentStrategy | None:
    async with factory() as session:
        return await current_strategy(session, pid)


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (blocks("sepsis"), CurrentStrategy('("sepsis"[tiab])', 1, "blocks", _ANY)),
        (text_mode("sepsis[tiab]"), CurrentStrategy("sepsis[tiab]", 1, "text", _ANY)),
        (None, None),
        (blocks(), None),
    ],
    ids=["blocks", "text", "no-row", "empty-concepts"],
)
async def test_current_strategy_in_both_modes(
    session_factory: Factory,
    project: UUID,
    raw: dict[str, Any] | None,
    expected: CurrentStrategy | None,
) -> None:
    if raw is not None:
        await _save(session_factory, project, raw)

    assert await _current(session_factory, project) == expected


async def test_strategy_at_gives_only_the_stored_version(
    session_factory: Factory, project: UUID
) -> None:
    async with session_factory() as session:
        with pytest.raises(StrategyChangedError):
            await strategy_at(session, project, 1)
    saved = await _save(session_factory, project, blocks("sepsis"))

    async with session_factory() as session:
        assert await strategy_at(session, project, 1) == saved.document
        with pytest.raises(StrategyChangedError) as caught:
            await strategy_at(session, project, 2)

    assert caught.value.details is None


async def _write_newer_document(factory: Factory, project: UUID) -> None:
    """Version 3, in a shape this code does not know."""
    async with factory() as session:
        await session.execute(
            text(
                "UPDATE public.search_strategies SET document = '{\"version\": 3}', "
                "row_version = 2 WHERE project_id = :pid"
            ),
            {"pid": str(project)},
        )
        await session.commit()


async def test_an_old_version_of_a_newer_document_is_changed_not_unreadable(
    session_factory: Factory, project: UUID
) -> None:
    await _save(session_factory, project, blocks("sepsis"))
    await _write_newer_document(session_factory, project)

    async with session_factory() as session:
        with pytest.raises(StrategyChangedError):
            await strategy_at(session, project, 1)


@pytest.mark.parametrize("call", ["page", "current", "at", "save"])
async def test_a_document_of_a_newer_version_is_told(
    session_factory: Factory, project: UUID, call: str
) -> None:
    await _save(session_factory, project, blocks("sepsis"))
    await _write_newer_document(session_factory, project)

    with pytest.raises(StrategyUnreadableError) as caught:
        if call == "page":
            await _page(session_factory, project)
        elif call == "current":
            await _current(session_factory, project)
        elif call == "at":
            async with session_factory() as session:
                await strategy_at(session, project, 2)
        else:
            await _save(session_factory, project, blocks("lactate"), row_version=1)

    assert (caught.value.status_code, caught.value.code) == (503, "SERVICE_UNAVAILABLE")
    assert caught.value.message == (
        "This strategy was saved by a newer version of prumo. Reload the page in a few minutes."
    )
    assert (await _stored(session_factory, project)).document == {"version": 3}
