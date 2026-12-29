"""Seed helpers for the screening AI suites. Flush only; tests commit when the code under test does."""

from __future__ import annotations

from datetime import datetime
from typing import Any
from uuid import UUID

from httpx import Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.main import app
from app.models.screening_ai import (
    ScreeningAiConsent,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.schemas.screening_ai import CriterionSnapshot, RunPrompt
from tests.integration.helpers.engine_setup import client_as

DEFAULT_CRITERIA = (
    CriterionSnapshot(n=1, kind="inclusion", text="Adults"),
    CriterionSnapshot(n=2, kind="exclusion", text="Animal study"),
)
ENGINE: dict[str, Any] = {
    "provider": "openai",
    "model": "gpt-4o-mini",
    "mode_requested": "fast",
    "mode_executed": "fast",
    "connection_id": None,
    "deviation": False,
}
SNAPSHOT: dict[str, Any] = {
    "engine": {"provider": "openai", "model": "gpt-4o-mini"},
    "prompt": {"name": "screening_title_abstract", "version": "v1"},
    "params": {"temperature": 0.1},
    "inputs_sha256": "0" * 64,
    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "request_ids": []},
}


def run_prompt(
    *,
    version: str = "v1",
    protocol_revision: int = 1,
    criteria: tuple[CriterionSnapshot, ...] = DEFAULT_CRITERIA,
) -> RunPrompt:
    return RunPrompt(
        name="screening_title_abstract",
        version=version,
        protocol_revision=protocol_revision,
        review_question="Does early warning reduce mortality in adults?",
        criteria=list(criteria),
        system_prompt="You propose; humans decide.",
    )


async def make_run(
    db: AsyncSession,
    project_id: UUID,
    created_by: UUID,
    assignment_ids: list[UUID],
    *,
    engine: dict[str, Any] | None = None,
    prompt: RunPrompt | None = None,
    cancelled_at: datetime | None = None,
    created_at: datetime | None = None,
) -> UUID:
    run = ScreeningAiRun(
        project_id=project_id,
        created_by=created_by,
        engine=engine or dict(ENGINE),
        prompt=(prompt or run_prompt()).model_dump(mode="json"),
        assignment_ids=assignment_ids,
        cancelled_at=cancelled_at,
    )
    if created_at is not None:
        run.created_at = created_at
    db.add(run)
    await db.flush()
    return run.id


async def add_suggestion(
    db: AsyncSession,
    run_id: UUID,
    assignment_id: UUID,
    *,
    outcome: str = "ok",
    suggestion: str = "include",
    verdicts: dict[int, str] | None = None,
    quote_verified: bool = True,
    created_at: datetime | None = None,
) -> UUID:
    values: dict[str, Any] = {"run_id": run_id, "assignment_id": assignment_id, "outcome": outcome}
    if outcome == "ok":
        chosen = verdicts or {1: "met", 2: "not_met"}
        values |= {
            "suggestion": suggestion,
            "criteria": [
                {"n": n, "verdict": v, "quote": "quote", "quote_verified": quote_verified}
                for n, v in sorted(chosen.items())
            ],
            "confidence": 0.8,
            "reason": "because",
            "input_text": "title\n\nabstract",
            "request_id": "req",
            "generation_snapshot": dict(SNAPSHOT),
        }
    elif outcome == "failed":
        values |= {"error_code": "EXTRACTION_FAILED", "input_text": "title\n\nabstract"}
    if created_at is not None:
        values["created_at"] = created_at
    row = ScreeningAiSuggestion(**values)
    db.add(row)
    await db.flush()
    return row.id


async def make_consent(db: AsyncSession, project_id: UUID, created_by: UUID, **values: Any) -> UUID:
    fields: dict[str, Any] = {
        "phase": "title_abstract",
        "engine": dict(ENGINE),
        "key_owner": "user",
        "identity": "identity",
        "record_limit": 500,
    } | values
    row = ScreeningAiConsent(project_id=project_id, created_by=created_by, **fields)
    db.add(row)
    await db.flush()
    return row.id


async def add_reading(db: AsyncSession, run_id: UUID, assignment_id: UUID, **values: Any) -> UUID:
    """One scored record: a ``read`` row as the AI match stores it."""
    fields: dict[str, Any] = {
        "outcome": "read",
        "criteria": [
            {"id": "1", "verdict": "met", "quotes": [], "lost": False, "said": None},
        ],
        "reason": "because",
        "side": "include",
        "match": 71,
        "input_text": "title\n\nabstract",
        "input_hash": "0" * 64,
        "generation_snapshot": dict(SNAPSHOT),
    } | values
    row = ScreeningAiSuggestion(run_id=run_id, assignment_id=assignment_id, **fields)
    db.add(row)
    await db.flush()
    return row.id


async def add_view(
    db: AsyncSession,
    suggestion_id: UUID,
    assignment_id: UUID,
    person_id: UUID,
    *,
    what: str = "match",
    at: datetime | None = None,
) -> None:
    dated = {} if at is None else {"first_seen_at": at}
    db.add(
        ScreeningAiView(
            suggestion_id=suggestion_id,
            assignment_id=assignment_id,
            person_id=person_id,
            what=what,
            **dated,
        )
    )
    await db.flush()


async def request(
    db: AsyncSession, user: UUID, method: str, path: str, body: dict[str, Any] | None = None
) -> Response:
    try:
        async with client_as(str(user), db) as client:
            return await client.request(method, path, json=body)
    finally:
        app.dependency_overrides.clear()
