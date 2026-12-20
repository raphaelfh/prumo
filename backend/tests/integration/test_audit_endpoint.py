"""Audit log: manager only, project-scoped, attributed, payload-free."""

from __future__ import annotations

import json
from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.integration.conftest import SEED
from tests.integration.helpers.engine_setup import client_as
from tests.integration.helpers.pat_rows import insert_pat_row
from tests.integration.helpers.screening_fixtures import add_member
from tests.integration.helpers.shared_fixtures import make_project

pytestmark = pytest.mark.asyncio

SECRET = "SECRET-PROMPT-PAYLOAD"


async def _agent_row(
    db: AsyncSession, project_id: UUID, token_id: UUID, tool: str, template_id: UUID | None = None
) -> None:
    await db.execute(
        text(
            "INSERT INTO public.agent_actions "
            "(id, token_id, user_id, project_id, template_id, tool, input, before, after, outcome) "
            "VALUES (gen_random_uuid(), :t, :u, :p, :tpl, :tool, CAST(:i AS jsonb), "
            "CAST(:b AS jsonb), CAST(:a AS jsonb), 'applied')"
        ),
        {
            "t": str(token_id),
            "u": str(SEED.primary_profile),
            "p": str(project_id),
            "tpl": str(template_id) if template_id else None,
            "tool": tool,
            "i": json.dumps({"prompt": SECRET}),
            "b": json.dumps({"x": SECRET}),
            "a": json.dumps({"y": SECRET}),
        },
    )


async def _ledger_row(db: AsyncSession, project_id: UUID, token_id: UUID | None = None) -> None:
    await db.execute(
        text(
            "INSERT INTO public.ai_usage_ledger "
            "(project_id, owner_id, agent_token_id, provider, model, pass_kind, prompt_version, "
            "prompt_tokens, completion_tokens, outcome, request_id) "
            "VALUES (:p, :o, :t, 'openai', 'probe-model', 'screen', 'v1', 11, 7, 'ok', :req)"
        ),
        {
            "p": str(project_id),
            "o": str(SEED.primary_profile),
            "t": str(token_id) if token_id else None,
            "req": SECRET,
        },
    )


async def _get(db: AsyncSession, project_id: UUID, profile: UUID, qs: str = ""):
    async with client_as(str(profile), db) as client:
        return await client.get(f"/api/v1/projects/{project_id}/audit{qs}")


async def test_manager_sees_attributed_rows_without_any_payload(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    await _agent_row(db_session, project_id, token_id, "propose_extraction")
    resp = await _get(db_session, project_id, SEED.primary_profile)
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["total"] == 1
    item = data["items"][0]
    assert item["source"] == "agent"
    assert item["action"] == "propose_extraction"
    assert item["via"] == "Claude"
    assert item["outcome"] == "applied"
    assert item["actor_name"] is not None and "@" not in item["actor_name"]
    assert SECRET not in resp.text
    assert not {"input", "before", "after"} & set(item)


async def test_ai_usage_rows_are_listed_without_the_request_id(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    await _ledger_row(db_session, project_id, token_id)
    resp = await _get(db_session, project_id, SEED.primary_profile)
    item = resp.json()["data"]["items"][0]
    assert item["source"] == "ai"
    assert item["action"] == "screen"
    assert (item["provider"], item["model"]) == ("openai", "probe-model")
    assert (item["prompt_tokens"], item["completion_tokens"]) == (11, 7)
    assert item["via"] == "Claude"
    assert item["target_label"] is None
    assert SECRET not in resp.text


async def test_non_manager_member_gets_403(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    reviewer = await add_member(db_session, project_id, "reviewer")
    resp = await _get(db_session, project_id, reviewer)
    assert resp.status_code == 403


async def test_non_member_is_refused(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    resp = await _get(db_session, project_id, SEED.outsider_profile)
    assert resp.status_code in (403, 404)


async def test_rows_of_another_project_never_appear(db_session: AsyncSession) -> None:
    mine = await make_project(db_session)
    other = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    await _agent_row(db_session, other, token_id, "propose_extraction")
    await _ledger_row(db_session, other, token_id)
    resp = await _get(db_session, mine, SEED.primary_profile)
    assert resp.json()["data"] == {"items": [], "total": 0, "limit": 50, "offset": 0}


async def test_template_of_another_project_gives_no_target_label(db_session: AsyncSession) -> None:
    mine = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    # SEED.primary_template belongs to the seed project, not to ``mine``.
    await _agent_row(db_session, mine, token_id, "propose_extraction", SEED.primary_template)
    item = (await _get(db_session, mine, SEED.primary_profile)).json()["data"]["items"][0]
    assert item["target_label"] is None


async def test_pagination_orders_newest_first_and_reports_total(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    for i in range(3):
        await _agent_row(db_session, project_id, token_id, f"tool_{i}")
    page = (await _get(db_session, project_id, SEED.primary_profile, "?limit=2&offset=0")).json()[
        "data"
    ]
    rest = (await _get(db_session, project_id, SEED.primary_profile, "?limit=2&offset=2")).json()[
        "data"
    ]
    assert page["total"] == 3 and len(page["items"]) == 2 and len(rest["items"]) == 1
    ids = [i["id"] for i in page["items"] + rest["items"]]
    assert len(set(ids)) == 3
    stamps = [i["occurred_at"] for i in page["items"]]
    assert stamps == sorted(stamps, reverse=True)


async def test_limit_is_bounded(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    resp = await _get(db_session, project_id, SEED.primary_profile, "?limit=1000")
    assert resp.status_code == 422
