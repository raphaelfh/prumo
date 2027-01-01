"""Audit log: manager only, project-scoped, attributed, payload-free."""

from __future__ import annotations

import csv
import io
import json
from uuid import UUID

import pytest
from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.audit_repository import AuditRepository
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


async def _ledger_row(
    db: AsyncSession, project_id: UUID, token_id: UUID | None = None, pass_kind: str = "screen"
) -> None:
    await db.execute(
        text(
            "INSERT INTO public.ai_usage_ledger "
            "(project_id, owner_id, agent_token_id, provider, model, pass_kind, prompt_version, "
            "prompt_tokens, completion_tokens, outcome, request_id) "
            "VALUES (:p, :o, :t, 'openai', 'probe-model', :kind, 'v1', 11, 7, 'ok', :req)"
        ),
        {
            "p": str(project_id),
            "o": str(SEED.primary_profile),
            "t": str(token_id) if token_id else None,
            "kind": pass_kind,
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


async def _export(db: AsyncSession, project_id: UUID, profile: UUID, fmt: str):
    async with client_as(str(profile), db) as client:
        return await client.get(f"/api/v1/projects/{project_id}/audit/export?format={fmt}")


async def test_export_is_manager_only_and_payload_free(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    await _agent_row(db_session, project_id, token_id, "propose_extraction")
    await _ledger_row(db_session, project_id, token_id)
    reviewer = await add_member(db_session, project_id, "reviewer")
    assert (await _export(db_session, project_id, reviewer, "csv")).status_code == 403

    ok = await _export(db_session, project_id, SEED.primary_profile, "csv")
    as_json = await _export(db_session, project_id, SEED.primary_profile, "json")

    assert ok.status_code == 200 and ok.headers["content-type"].startswith("text/csv")
    assert 'filename="audit-log.csv"' in ok.headers["content-disposition"]
    assert ok.content.startswith(b"\xef\xbb\xbf")  # so that Excel reads the accents
    assert not as_json.content.startswith(b"\xef\xbb\xbf")
    assert "propose_extraction" in ok.text and "probe-model" in ok.text
    assert SECRET not in ok.text and SECRET not in as_json.text
    assert as_json.status_code == 200
    assert as_json.headers["content-type"] == "application/octet-stream"
    assert {row["action"] for row in json.loads(as_json.text)} == {"propose_extraction", "screen"}


async def test_a_suggest_call_is_listed_in_the_audit_log(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _ledger_row(db_session, project_id, pass_kind="suggest")

    page = await _get(db_session, project_id, SEED.primary_profile)
    as_csv = await _export(db_session, project_id, SEED.primary_profile, "csv")
    as_json = await _export(db_session, project_id, SEED.primary_profile, "json")

    for rows in (
        page.json()["data"]["items"],
        list(csv.DictReader(io.StringIO(as_csv.text))),
        json.loads(as_json.text),
    ):
        assert [(row["source"], row["action"], row["model"]) for row in rows] == [
            ("ai", "suggest", "probe-model")
        ]
    assert not any(SECRET in answer.text for answer in (page, as_csv, as_json))


async def test_export_never_carries_another_projects_rows(db_session: AsyncSession) -> None:
    mine = await make_project(db_session)
    other = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    await _agent_row(db_session, other, token_id, "propose_extraction")
    resp = await _export(db_session, mine, SEED.primary_profile, "json")
    assert json.loads(resp.text) == []


async def test_export_over_the_cap_is_refused_not_truncated(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.v1.endpoints import audit as audit_endpoint

    project_id = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    for i in range(3):
        await _agent_row(db_session, project_id, token_id, f"tool_{i}")
    monkeypatch.setattr(audit_endpoint, "AUDIT_EXPORT_CAP", 2)
    resp = await _export(db_session, project_id, SEED.primary_profile, "csv")
    assert resp.status_code == 422
    assert "AUDIT_EXPORT_TOO_LARGE" in resp.text
    assert "x-audit-truncated" not in resp.headers


async def test_export_of_exactly_the_cap_is_complete_and_one_over_is_refused(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app.api.v1.endpoints import audit as audit_endpoint

    project_id = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    for i in range(3):
        await _agent_row(db_session, project_id, token_id, f"tool_{i}")
    monkeypatch.setattr(audit_endpoint, "AUDIT_EXPORT_CAP", 3)
    full = await _export(db_session, project_id, SEED.primary_profile, "json")
    assert full.status_code == 200 and len(json.loads(full.text)) == 3

    await _agent_row(db_session, project_id, token_id, "tool_3")
    over = await _export(db_session, project_id, SEED.primary_profile, "json")
    assert over.status_code == 422 and "AUDIT_EXPORT_TOO_LARGE" in over.text


async def test_export_csv_neutralizes_formulas_and_round_trips_newlines_and_quotes(
    db_session: AsyncSession,
) -> None:
    """Profile and target names come from user-editable rows: the real export keeps them safe."""
    project_id = SEED.primary_project
    token_id = await insert_pat_row(db_session, "Claude")
    await _agent_row(db_session, project_id, token_id, "propose_extraction", SEED.primary_template)
    await db_session.execute(
        text("UPDATE public.profiles SET full_name = :n WHERE id = :id"),
        {"n": "=HYPERLINK(1)", "id": str(SEED.primary_profile)},
    )
    nasty = 'Say "hi"\nsecond line'
    await db_session.execute(
        text("UPDATE public.project_extraction_templates SET name = :n WHERE id = :id"),
        {"n": nasty, "id": str(SEED.primary_template)},
    )
    resp = await _export(db_session, project_id, SEED.primary_profile, "csv")
    assert resp.status_code == 200
    rows = [
        r
        for r in csv.DictReader(io.StringIO(resp.text))
        if r["action"] == "propose_extraction" and r["target_label"].endswith("second line")
    ]
    assert len(rows) == 1
    assert rows[0]["actor_name"] == "'=HYPERLINK(1)"
    assert rows[0]["target_label"] == nasty


async def test_export_rejects_an_unknown_format(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    assert (await _export(db_session, project_id, SEED.primary_profile, "xml")).status_code == 422


async def test_page_and_total_come_from_one_statement(db_session: AsyncSession) -> None:
    """Rows and total in one statement share a snapshot, so a concurrent insert cannot
    make them disagree; the total survives an empty page past the end."""
    project_id = await make_project(db_session)
    token_id = await insert_pat_row(db_session, "Claude")
    for i in range(3):
        await _agent_row(db_session, project_id, token_id, f"tool_{i}")
    statements: list[str] = []

    def record(_conn, _cursor, statement, _parameters, _context, _many):
        statements.append(statement)

    event.listen(db_session.bind.sync_engine, "before_cursor_execute", record)
    try:
        rows, total = await AuditRepository(db_session).page(project_id, limit=2, offset=0)
        past_rows, past_total = await AuditRepository(db_session).page(
            project_id, limit=2, offset=10
        )
    finally:
        event.remove(db_session.bind.sync_engine, "before_cursor_execute", record)

    assert (len(rows), total) == (2, 3)
    assert (len(past_rows), past_total) == (0, 3)
    assert len(statements) == 2  # one per page() call
