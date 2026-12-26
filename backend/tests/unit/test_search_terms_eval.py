"""The evaluation set: each hand-written reply through the real checks, no model called.

MeSH and PubMed are stubs; only the role, which is in the database, is taken as given.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from pydantic import TypeAdapter
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

from app.llm.prompts import search_terms
from app.schemas.search_strategy import Concept, Term, TermCount
from app.services.search import mesh, term_counts
from app.services.search.suggestion_checks import check_candidates
from tests.fakes.recorded_llm import RecordedLlm
from tests.integration.helpers.search_terms import MeshStub, PubMedStub, memory_cache

_FOLDER = Path(__file__).parents[1] / "fixtures" / "search_terms"
_NAMES = (
    "heart_failure",
    "portuguese_names",
    "repeats_only",
    "made_up_headings",
    "hostile",
    "empty",
)
_TERMS: TypeAdapter[list[Term]] = TypeAdapter(list[Term])


def _load(name: str) -> dict[str, Any]:
    return json.loads((_FOLDER / f"{name}.json").read_text(encoding="utf-8"))


def test_the_set_is_the_files_on_disk() -> None:
    assert sorted(path.stem for path in _FOLDER.glob("*.json")) == sorted(_NAMES)


@pytest.mark.parametrize("name", _NAMES)
async def test_the_recorded_reply_gives_exactly_the_expected_terms(
    name: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def a_reviewer(*_args: object) -> None:
        return None

    monkeypatch.setattr(mesh, "ensure_can_search", a_reviewer)
    monkeypatch.setattr(term_counts, "ensure_can_search", a_reviewer)
    fixture = _load(name)
    assert fixture["name"] == name
    concept = Concept.model_validate(fixture["concept"])
    prompt = search_terms.render_user_prompt(concept, fixture["others"], fixture["question"])
    assert prompt.count("</researcher_text>") == prompt.count("<researcher_text>") == 1

    llm = RecordedLlm(suggestions=fixture["reply"])
    reply, _usage = await llm(
        output_model=search_terms.SuggestionReply,
        system_prompt=search_terms.SYSTEM_PROMPT,
        user_prompt=prompt,
        model=None,
        prompt_name=search_terms.NAME,
        prompt_version=search_terms.VERSION,
    )
    assert llm.field_calls() == []

    # Never connected: no database is on that address.
    nowhere = create_async_engine("postgresql+asyncpg://nobody@127.0.0.1:1/none")
    async with AsyncSession(nowhere) as db:
        checked = await check_candidates(
            db,
            project_id=uuid4(),
            user_id=uuid4(),
            reply=reply,
            concept=concept,
            mesh=MeshStub(fixture["mesh"]).client,
            open_client=PubMedStub().open,
            cache=memory_cache(),
        )

    expect = fixture["expect"]
    assert [c.term for c in checked.candidates] == _TERMS.validate_python(expect["terms"])
    counted = TermCount(status="counted", count=7, skipped=False)
    assert all(c.count == counted for c in checked.candidates)
    assert (checked.unknown_headings, checked.unchecked_headings) == (expect["unknown_headings"], 0)
