"""No tool tells what the AI found about a record, whatever the caller's role."""

from __future__ import annotations

import json
import re
from typing import Any
from unittest.mock import AsyncMock

import pytest
from mcp.types import CallToolResult
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import ScreeningAssignment
from app.worker.tasks import screening_ai_tasks
from tests.integration.helpers.ai_match import (
    ABSTRACT,
    MANAGER,
    reading_project,
    ready_to_read,
    store_reading,
)
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.mcp.conftest import _seed_pat
from tests.integration.mcp.tool_calls import call_tool


def _told(result: CallToolResult) -> str:
    assert not result.is_error, result
    told = json.dumps([result.structured_content, [c.model_dump() for c in result.content]])
    return re.sub(r"nonce=[0-9a-f]+", "nonce", told)


async def test_no_tool_tells_what_the_ai_found(
    db_session: AsyncSession, mcp_client: Any, monkeypatch: pytest.MonkeyPatch
) -> None:
    db = db_session
    ready_to_read(monkeypatch)
    monkeypatch.setattr(screening_ai_tasks, "kick_ai_reading", AsyncMock())
    project, (record,), run = await reading_project(db, [ABSTRACT])
    reviewer = await add_member(db, project, "reviewer")
    article = await db.scalar(
        select(ScreeningAssignment.article_id).where(ScreeningAssignment.id == record)
    )
    tokens = [await _seed_pat(db, who, "read") for who in (MANAGER, reviewer)]
    in_project, in_article = {"project_id": str(project)}, {"article_id": str(article)}
    calls: list[tuple[str, dict[str, Any]]] = [
        ("list_projects", {}),
        ("get_project", in_project),
        ("list_articles", in_project),
        ("get_article", in_article),
        ("get_article_text", in_article),
        ("search_project_text", in_project | {"query": "Zanzibar"}),
        ("get_review_question", in_project),
        ("get_ai_runs", in_project),
    ]

    async def replies() -> list[str]:
        return [
            _told(await call_tool(mcp_client, token, name, args))
            for token in tokens
            for name, args in calls
        ]

    before = await replies()
    await store_reading(db, run, record, match=37, sentence="Zanzibar sentence")
    await db.commit()

    assert await replies() == before
