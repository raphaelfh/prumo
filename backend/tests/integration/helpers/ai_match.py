"""A project ready for the AI match, and what its manager and the worker do with it."""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import datetime
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from pydantic_ai.models import Model
from pydantic_ai.models.test import TestModel
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.screening import ScreeningAssignment
from app.models.screening_ai import (
    ScreeningAiConsent,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.repositories.screening_ai_repository import ScreeningAiRepository
from app.schemas.llm_target import LlmTarget
from app.services import engine_credentials, llm_connection_service
from app.services.screening_ai_reading import asked_now
from app.services.screening_ai_runner import AiReadingRunner, StepResult
from app.worker import queue_health
from tests.fakes.recorded_llm import RecordedLlm
from tests.fakes.usage_sink import RecordingUsageSink
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import add_reading, request
from tests.integration.helpers.screening_fixtures import (
    enroll_articles,
    make_screening_article,
    set_policy,
)
from tests.integration.helpers.shared_fixtures import make_project

MANAGER = SEED.primary_profile
CRITERIA = {"inclusion": ["Adults"], "exclusion": ["Animal study"]}
#: In the catalogue, with another price level than ``OTHER_MODEL``.
MODEL, OTHER_MODEL = "gpt-5.6-luna", "gpt-5.6-sol"
TITLE_ABSTRACT = "title_abstract"


def give_keys(monkeypatch: pytest.MonkeyPatch, rung: str | None = "user") -> None:
    """Whose key every provider has: the person's, the project's, the deployment's or none."""

    async def availability(_db: Any, *, providers: list[str], **_kw: Any) -> dict[str, str | None]:
        return dict.fromkeys(providers, rung)

    monkeypatch.setattr(engine_credentials, "availability_map", availability)
    monkeypatch.setattr(llm_connection_service, "availability_map", availability)


def ready_to_read(monkeypatch: pytest.MonkeyPatch) -> None:
    """An engine of the catalogue, the person's key and a queue that answers."""
    monkeypatch.setattr(settings, "LLM_PROVIDER", "openai")
    monkeypatch.setattr(settings, "LLM_DEFAULT_MODEL", MODEL)
    monkeypatch.setattr(queue_health, "is_queue_available", lambda: True)
    give_keys(monkeypatch)


async def set_criteria(db: AsyncSession, project_id: UUID, criteria: dict[str, Any]) -> None:
    await db.execute(
        text("UPDATE public.projects SET eligibility_criteria = CAST(:c AS jsonb) WHERE id = :id"),
        {"c": json.dumps(criteria), "id": str(project_id)},
    )


async def match_project(
    db: AsyncSession, abstracts: list[str | None], *, decides: str | None = "one_person"
) -> tuple[UUID, list[UUID]]:
    """A committed project with criteria and one record for each abstract: (project, assignments)."""
    project_id = await make_project(db)
    await set_criteria(db, project_id, CRITERIA)
    articles = [
        await make_screening_article(db, project_id, title=f"Paper {i}", abstract=abstract)
        for i, abstract in enumerate(abstracts)
    ]
    assignments = await enroll_articles(db, project_id, articles, by=MANAGER)
    if decides is not None:
        await set_policy(db, project_id, title_abstract=decides)
    await db.commit()
    return project_id, assignments


def url(project_id: UUID, rest: str) -> str:
    return f"/api/v1/projects/{project_id}/screening/{rest}"


def code(response: Response) -> str:
    return response.json()["error"]["code"]


async def offer_read(
    db: AsyncSession, project_id: UUID, *, who: UUID = MANAGER, phase: str = TITLE_ABSTRACT
) -> Response:
    return await request(db, who, "GET", url(project_id, f"ai/offer?phase={phase}"))


async def offer_of(db: AsyncSession, project_id: UUID, *, who: UUID = MANAGER) -> dict[str, Any]:
    response = await offer_read(db, project_id, who=who)
    assert response.status_code == 200, response.text
    return response.json()["data"]["offer"]


async def save_choice(
    db: AsyncSession,
    project_id: UUID,
    ai: dict[str, Any] | None = None,
    *,
    decides: str | None = None,
    who: UUID = MANAGER,
) -> Response:
    """A save of Who decides over what is stored; without ``ai`` as an old page sends it."""
    stored = (await request(db, MANAGER, "GET", url(project_id, "policy"))).json()["data"]
    now = stored["title_abstract"]
    full_text = stored["full_text"]
    body: dict[str, Any] = {
        "title_abstract": decides or (now["decides"] if now else "one_person"),
        "full_text": full_text["decides"] if full_text else "none",
        "expected_title_abstract_id": now["id"] if now else None,
        "expected_full_text_id": full_text["id"] if full_text else None,
    }
    if ai is not None:
        body["title_abstract_ai"] = ai
    return await request(db, who, "PUT", url(project_id, "policy"), body)


async def turn_on(db: AsyncSession, project_id: UUID, *, who: UUID = MANAGER) -> dict[str, Any]:
    """The tick with its consent; the choice as it reads afterwards."""
    consent = await offer_of(db, project_id, who=who)
    response = await save_choice(db, project_id, {"match": True, "consent": consent}, who=who)
    assert response.status_code == 200, response.text
    return response.json()["data"]["title_abstract"]


async def consents(db: AsyncSession, project_id: UUID) -> list[ScreeningAiConsent]:
    """Oldest first, as stored."""
    rows = await db.execute(
        select(ScreeningAiConsent)
        .where(ScreeningAiConsent.project_id == project_id)
        .order_by(ScreeningAiConsent.created_at)
        .execution_options(populate_existing=True)
    )
    return list(rows.scalars())


async def runs(db: AsyncSession, project_id: UUID) -> list[ScreeningAiRun]:
    rows = await db.execute(
        select(ScreeningAiRun)
        .where(ScreeningAiRun.project_id == project_id)
        .execution_options(populate_existing=True)
    )
    return list(rows.scalars())


async def readings(db: AsyncSession, project_id: UUID) -> list[ScreeningAiSuggestion]:
    """Every stored row of the project, oldest first."""
    rows = await db.execute(
        select(ScreeningAiSuggestion)
        .join(ScreeningAiRun, ScreeningAiRun.id == ScreeningAiSuggestion.run_id)
        .where(ScreeningAiRun.project_id == project_id)
        .order_by(ScreeningAiSuggestion.created_at)
    )
    return list(rows.scalars())


# --- the worker --------------------------------------------------------------------------

ABSTRACT = "Adults with suspected sepsis were enrolled in two emergency departments."


def reply(rating: int = 80, **changed: Any) -> dict[str, Any]:
    """What a model answers for one record against ``CRITERIA``."""
    return {
        "findings": [
            {"n": 1, "quotes": ["Adults with suspected sepsis"], "verdict": "met"},
            {"n": 2, "quotes": [], "verdict": "not_mentioned"},
        ],
        "rating": rating,
        "side": "include",
        "sentence": "Adults with sepsis.",
    } | changed


@dataclass
class Worker:
    """The reading task over one session: what it enqueues is run by ``drain``."""

    db: AsyncSession
    llm: RecordedLlm = field(default_factory=lambda: RecordedLlm(screen_default=reply()))
    sink: RecordingUsageSink = field(default_factory=RecordingUsageSink)
    #: Whose key the engine resolves to when the call is prepared, or what it raises.
    key: str | Exception = "user_byok"
    queue: list[UUID] = field(default_factory=list)

    async def _model_for(self, _target: LlmTarget, **_who: UUID) -> tuple[Model, str | None]:
        if isinstance(self.key, Exception):
            raise self.key
        return TestModel(), self.key

    async def step(self, run_id: UUID) -> StepResult:
        async def enqueue(next_run: UUID) -> None:
            self.queue.append(next_run)

        runner = AiReadingRunner(
            self.db, llm=self.llm, sink=self.sink, model_for=self._model_for, enqueue=enqueue
        )
        return await runner.advance(run_id)

    async def drain(self, *run_ids: UUID, most: int = 60) -> list[StepResult]:
        """Run every step until nothing is enqueued; ``most`` catches a reading without end."""
        self.queue.extend(run_ids)
        results: list[StepResult] = []
        while self.queue:
            assert len(results) < most, "the reading does not end"
            results.append(await self.step(self.queue.pop(0)))
        return results

    @property
    def read(self) -> list[str]:
        """The titles sent, in order."""
        return [re.findall(r"^Title: (.*)$", c.user_prompt, re.M)[-1] for c in self.llm.calls]


async def reading_project(
    db: AsyncSession, abstracts: list[str | None], *, decides: str = "one_person"
) -> tuple[UUID, list[UUID], UUID]:
    """A project whose manager turned the AI on: (project, assignments, first run)."""
    project_id, assignments = await match_project(db, abstracts, decides=decides)
    await turn_on(db, project_id)
    (run,) = await runs(db, project_id)
    return project_id, assignments, run.id


async def store_reading(
    db: AsyncSession,
    run_id: UUID,
    assignment_id: UUID,
    *,
    match: int = 71,
    verdicts: Sequence[str] = ("met", "not_mentioned"),
    said: Sequence[str | None] = (None, None),
    quotes: Sequence[Sequence[dict[str, Any]]] = ((), ()),
    sentence: str = "because",
    side: str = "include",
    outcome: str = "read",
    at: datetime | None = None,
) -> UUID:
    """What the worker stores for a record of ``run_id``, with the text the record has now. A
    verdict for each criterion of the run; ``said`` is what a lost one was."""
    run = await db.get_one(ScreeningAiRun, run_id)
    texts = await ScreeningAiRepository(db).phase_texts(run.project_id, "title_abstract")
    values: dict[str, Any] = {
        "outcome": outcome,
        "input_hash": next(t.input_hash for t in texts if t.assignment_id == assignment_id),
        "criteria": [
            {"id": c["id"], "verdict": v, "quotes": list(q), "lost": s is not None, "said": s}
            for c, v, s, q in zip(run.prompt["criteria"], verdicts, said, quotes, strict=True)
        ],
        "match": match,
        "reason": sentence,
        "side": side,
    }
    if outcome != "read":
        values |= dict.fromkeys(("criteria", "match", "reason", "side"))
        values |= {"input_text": None, "generation_snapshot": None}
    if outcome == "failed":
        values["error_code"] = "TIMEOUT"
    if at is not None:
        values["created_at"] = at
    return await add_reading(db, run_id, assignment_id, **values)


async def new_run(db: AsyncSession, project_id: UUID) -> UUID:
    """A run under the newest consent, as the next reading makes one."""
    consent = (await consents(db, project_id))[-1]
    asked = await asked_now(db, project_id)
    assert asked is not None
    first = (await runs(db, project_id))[0]
    run = await ScreeningAiRepository(db).add_run(
        project_id=project_id,
        phase=TITLE_ABSTRACT,
        created_by=consent.created_by,
        consent_id=consent.id,
        identity=consent.identity,
        engine=consent.engine,
        prompt=first.prompt | {"criteria": [c.model_dump(mode="json") for c in asked.criteria]},
        assignment_ids=first.assignment_ids,
    )
    return run.id


async def results(
    db: AsyncSession, who: UUID, project_id: UUID, *assignment_ids: UUID
) -> list[dict[str, Any]]:
    body = {"phase": TITLE_ABSTRACT, "assignment_ids": [str(i) for i in assignment_ids]}
    response = await request(db, who, "POST", url(project_id, "ai/results"), body)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def ask_findings(
    db: AsyncSession, who: UUID, assignment_id: UUID, *, show_now: bool = False
) -> Response:
    path = f"/api/v1/screening/assignments/{assignment_id}/ai-findings"
    return await request(db, who, "POST", path, {"show_now": show_now})


async def findings(
    db: AsyncSession, who: UUID, assignment_id: UUID, *, show_now: bool = False
) -> dict[str, Any]:
    response = await ask_findings(db, who, assignment_id, show_now=show_now)
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def views(db: AsyncSession, project_id: UUID) -> list[ScreeningAiView]:
    """Every mark of the project, oldest first."""
    rows = await db.execute(
        select(ScreeningAiView)
        .join(ScreeningAssignment, ScreeningAssignment.id == ScreeningAiView.assignment_id)
        .where(ScreeningAssignment.project_id == project_id)
        .order_by(ScreeningAiView.first_seen_at)
    )
    return list(rows.scalars())


async def answer(
    db: AsyncSession, who: UUID, assignment_id: UUID, decision: str, **body: Any
) -> dict[str, Any]:
    """The answer through its route; the record as it reads afterwards."""
    path = f"/api/v1/screening/assignments/{assignment_id}/decisions"
    response = await request(db, who, "POST", path, {"decision": decision, **body})
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def progress(db: AsyncSession, project_id: UUID, *, who: UUID = MANAGER) -> dict[str, Any]:
    response = await request(db, who, "GET", url(project_id, f"ai?phase={TITLE_ABSTRACT}"))
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def ask_reading(
    db: AsyncSession,
    project_id: UUID,
    action: str,
    consent: dict[str, Any] | None = None,
    *,
    who: UUID = MANAGER,
) -> Response:
    body: dict[str, Any] = {"action": action}
    if consent is not None:
        body["consent"] = consent
    return await request(db, who, "POST", url(project_id, "ai/reading"), body)
