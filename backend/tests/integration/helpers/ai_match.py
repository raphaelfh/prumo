"""A project ready for the AI match, and what its manager and the worker do with it."""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

import pytest
from httpx import Response
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.models.screening_ai import ScreeningAiConsent, ScreeningAiRun, ScreeningAiSuggestion
from app.services import engine_credentials, llm_connection_service
from app.worker import queue_health
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import request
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
