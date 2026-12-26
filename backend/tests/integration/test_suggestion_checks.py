"""``check_candidates``: what of a model's reply may be offered. No test reaches NCBI or NLM.

The role is read in a session of its own, so every project here is committed.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any
from uuid import UUID, uuid4

import pytest
from structlog.testing import capture_logs

from app.core.config import settings
from app.core.error_handler import AuthorizationError, NotFoundError
from app.llm.prompts.search_terms import SuggestionReply
from app.schemas.search_strategy import Concept, MeshTerm
from app.services.pubmed_client import PubMedFetchError
from app.services.search import suggestion_checks
from app.services.search.day_cache import DayCache
from app.services.search.preview import OpenPubMed, web_pubmed_client
from app.services.search.quotas import LOOKUPS, TERM_COUNTS, spend
from app.services.search.suggestion_checks import Checked, check_candidates
from tests.integration.helpers.ris_import import Factory
from tests.integration.helpers.search_quota import committed_member, units_left
from tests.integration.helpers.search_terms import MeshStub, PubMedStub, found, memory_cache
from tests.integration.helpers.shared_fixtures import throwaway_project

_KNOWN = {"Heart Failure": "D006333", "Sepsis": "D018805", "Asthma": "D001249"}


class _Checks:
    """The checks for one committed person; PubMed answers 7 unless told otherwise."""

    def __init__(self, factory: Factory, project_id: UUID, user: UUID) -> None:
        self._factory, self._project_id, self.user = factory, project_id, user
        self.mesh = MeshStub(_KNOWN)
        self.pubmed = PubMedStub()
        self.opener: OpenPubMed | None = None
        self.cache: DayCache = memory_cache()

    async def run(
        self,
        words: list[str] | None = None,
        headings: list[str] | None = None,
        *,
        has: list[dict[str, Any]] | None = None,
    ) -> Checked:
        async with self._factory() as session:
            return await check_candidates(
                session,
                project_id=self._project_id,
                user_id=self.user,
                reply=SuggestionReply(words=words or [], headings=headings or []),
                concept=Concept.model_validate({"id": "c1", "name": "x", "terms": has or []}),
                mesh=self.mesh.client,
                open_client=self.opener or self.pubmed.open,
                cache=self.cache,
            )


@asynccontextmanager
async def _checks(factory: Factory, role: str | None = "reviewer") -> AsyncIterator[_Checks]:
    async with throwaway_project(factory) as pid:
        user = uuid4() if role is None else await committed_member(factory, pid, role)
        yield _Checks(factory, pid, user)


def _names(checked: Checked) -> list[str]:
    return [
        c.term.heading if isinstance(c.term, MeshTerm) else c.term.text for c in checked.candidates
    ]


def _counts(checked: Checked) -> list[tuple[str, int | None, bool]]:
    return [(c.count.status, c.count.count, c.count.skipped) for c in checked.candidates]


async def test_a_made_up_heading_is_dropped_and_counted(session_factory: Factory) -> None:
    async with _checks(session_factory) as checks:
        checked = await checks.run(headings=["Heart Failurez", "Sepsis"])

    assert _names(checked) == ["Sepsis"]
    assert (checked.unknown_headings, checked.unchecked_headings) == (1, 0)
    assert checks.pubmed.queries == ['"Sepsis"[mh]']


async def test_what_the_concept_has_is_dropped(session_factory: Factory) -> None:
    has = [
        {"kind": "word", "text": "cardiac failure"},
        {"kind": "nearby", "text": "failing heart"},
        # Saved under a name that is not MeSH's: only the descriptor tells they are one.
        {"kind": "mesh", "heading": "Cardiac Failure", "descriptor": "D006333"},
    ]
    async with _checks(session_factory) as checks:
        checked = await checks.run(
            ["Cardiac  FAILURE", "Failing Heart", "HFrEF", "hfref"],
            ["Heart Failure", "Asthma", "ASTHMA"],
            has=has,
        )

    assert _names(checked) == ["Asthma", "HFrEF"]
    assert (checked.unknown_headings, checked.unchecked_headings) == (0, 0)


async def test_a_heading_takes_the_spelling_of_mesh(session_factory: Factory) -> None:
    async with _checks(session_factory) as checks:
        checked = await checks.run(headings=["heart  FAILURE"])

    assert [c.term for c in checked.candidates] == [
        MeshTerm(kind="mesh", heading="Heart Failure", descriptor="D006333", narrower=True)
    ]


async def test_a_heading_mesh_did_not_answer_for_is_not_a_candidate(
    session_factory: Factory,
) -> None:
    async with _checks(session_factory) as checks:
        checks.mesh = MeshStub(_KNOWN, fails={"Sepsis"})
        checked = await checks.run(["cough"], ["Heart Failure", "Sepsis", "Asthma"])

    assert _names(checked) == ["Heart Failure", "cough"]
    assert (checked.unknown_headings, checked.unchecked_headings) == (0, 2)
    assert checks.mesh.calls == ["Heart Failure", "Sepsis"]


async def test_a_spent_lookup_quota_leaves_headings_unchecked(session_factory: Factory) -> None:
    async with _checks(session_factory) as checks:
        for _ in range(LOOKUPS.amount - 1):
            spend(LOOKUPS, "mesh", checks.user)
        checked = await checks.run(headings=["Heart Failure", "Sepsis", "Asthma"])

    assert _names(checked) == ["Heart Failure"]
    assert checked.unchecked_headings == 2
    assert checks.mesh.calls == ["Heart Failure"]


async def test_the_time_for_headings_ends(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert suggestion_checks.HEADINGS_SECONDS == 30
    monkeypatch.setattr(suggestion_checks, "HEADINGS_SECONDS", 0.5)
    async with _checks(session_factory) as checks:
        checks.mesh = MeshStub(_KNOWN, during=lambda: asyncio.sleep(5))
        checked = await checks.run(["cough"], ["Heart Failure", "Sepsis"])

    assert _names(checked) == ["cough"]
    assert checked.unchecked_headings == 2
    assert len(checks.mesh.calls) <= 1


async def test_after_a_failure_the_rest_is_not_counted(session_factory: Factory) -> None:
    async with _checks(session_factory) as checks:
        checks.pubmed = PubMedStub(
            lambda query: PubMedFetchError("down") if "two" in query else found(count=7)
        )
        checked = await checks.run(["one", "two", "three"])

    assert _names(checked) == ["one", "two", "three"]
    assert _counts(checked) == [
        ("counted", 7, False),
        ("failed", None, False),
        ("not_counted", None, False),
    ]


async def test_a_zero_and_a_phrase_outside_the_index_are_kept_and_marked(
    session_factory: Factory,
) -> None:
    async with _checks(session_factory) as checks:
        checks.pubmed = PubMedStub(
            lambda query: (
                found(count=0)
                if "rare" in query
                else found(count=154074, skipped=("zqxv flurbonic",))
            )
        )
        checked = await checks.run(["rare", "zqxv flurbonic"])

    assert _names(checked) == ["rare", "zqxv flurbonic"]
    assert _counts(checked) == [("counted", 0, False), ("counted", 154074, True)]


async def test_a_term_that_would_break_the_query_is_dropped(session_factory: Factory) -> None:
    broken = ['") OR all', "all[sb]", "one\ntwo", "---", ""]
    async with _checks(session_factory) as checks:
        checked = await checks.run([*broken, "cough"], broken)

    assert _names(checked) == ["cough"]
    # Refused before MeSH, so neither unknown to it nor unchecked.
    assert (checked.unknown_headings, checked.unchecked_headings) == (0, 0)
    assert checks.mesh.calls == []
    assert checks.pubmed.queries == ['"cough"[tiab]']


async def test_a_term_with_an_invisible_character_is_dropped(session_factory: Factory) -> None:
    hidden = ["heart failure\u200b", "heart\u202eeruliaf", "co\u00adugh", "\ufeffcough"]
    async with _checks(session_factory) as checks:
        checked = await checks.run(
            [*hidden, "cough"], hidden, has=[{"kind": "word", "text": "heart failure"}]
        )

    assert _names(checked) == ["cough"]
    assert (checked.unknown_headings, checks.mesh.calls) == (0, [])


@pytest.mark.parametrize(
    ("why", "error_type"),
    [
        ("no_answer", "ExternalServiceError"),
        ("quota", "RateLimitError"),
        ("time", "TimeoutError"),
    ],
)
async def test_why_headings_were_not_checked_is_logged_once(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch, why: str, error_type: str
) -> None:
    async with _checks(session_factory) as checks:
        if why == "no_answer":
            checks.mesh = MeshStub(_KNOWN, fails={"Sepsis"})
        elif why == "quota":
            for _ in range(LOOKUPS.amount):
                spend(LOOKUPS, "mesh", checks.user)
        else:
            monkeypatch.setattr(suggestion_checks, "HEADINGS_SECONDS", 0)
        with capture_logs() as logs:
            checked = await checks.run(headings=["Sepsis", "Asthma"])

    told = [log for log in logs if log["event"] == "search_suggestion.headings_unchecked"]
    assert [(log["error_type"], log["unchecked"]) for log in told] == [(error_type, 2)]
    assert checked.unchecked_headings == 2
    assert "sepsis" not in repr(logs).lower()
    assert "asthma" not in repr(logs).lower()


async def test_nothing_is_logged_when_every_heading_was_checked(session_factory: Factory) -> None:
    async with _checks(session_factory) as checks:
        with capture_logs() as logs:
            await checks.run(headings=["Sepsis", "Made Up"])

    assert "search_suggestion.headings_unchecked" not in [log["event"] for log in logs]


async def test_a_spent_quota_leaves_terms_not_counted(session_factory: Factory) -> None:
    async with _checks(session_factory) as checks:
        for _ in range(TERM_COUNTS.amount - 1):
            spend(TERM_COUNTS, "term", checks.user)
        checked = await checks.run(["one", "two"])

    assert _names(checked) == ["one", "two"]
    assert _counts(checked) == [("counted", 7, False), ("not_counted", None, False)]


async def test_a_term_counted_today_costs_nothing(session_factory: Factory) -> None:
    async with _checks(session_factory) as checks:
        first = await checks.run(["sepsis"])
        again = await checks.run(["sepsis"])

        assert first == again
        assert len(checks.pubmed.calls) == 1
        assert units_left(TERM_COUNTS, "term", checks.user) == TERM_COUNTS.amount - 1


async def test_without_an_ncbi_email_nothing_is_counted(
    session_factory: Factory, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(settings, "NCBI_EMAIL", None)
    async with _checks(session_factory) as checks:
        checks.opener = web_pubmed_client
        checked = await checks.run(["one"], ["Sepsis"])

    assert _names(checked) == ["Sepsis", "one"]
    assert _counts(checked) == [("not_counted", None, False)] * 2


@pytest.mark.parametrize(("role", "error"), [(None, NotFoundError), ("viewer", AuthorizationError)])
@pytest.mark.parametrize("headings", [[], ["Sepsis"]], ids=["words", "headings"])
async def test_who_may_not_search_gets_no_check(
    session_factory: Factory, role: str | None, error: type[Exception], headings: list[str]
) -> None:
    async with _checks(session_factory, role) as checks:
        with pytest.raises(error):
            await checks.run(["one"], headings)

    assert checks.mesh.calls == []
    assert checks.pubmed.calls == []


async def test_no_transaction_is_open_while_mesh_or_pubmed_answers(
    session_factory: Factory,
) -> None:
    pool = session_factory.kw["bind"].pool
    seen: list[int] = []
    async with _checks(session_factory) as checks:
        checks.mesh = MeshStub(_KNOWN, during=lambda: seen.append(pool.checkedout()))
        checks.pubmed = PubMedStub(during=lambda: seen.append(pool.checkedout()))
        await checks.run(["one"], ["Sepsis"])

    assert seen == [0] * 3
