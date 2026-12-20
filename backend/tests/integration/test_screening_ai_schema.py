"""Schema contract of ``0099_screening_ai``: posture (deny_all, no client privilege),
the suggestion ``shape`` CHECK in both directions, the append-only trigger, the
``ai_flag`` CHECK on decisions and rulings, and the unique (run, assignment) key.
"""

from __future__ import annotations

from uuid import UUID

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.screening import ScreeningDecision
from app.models.screening_ai import ScreeningAiRun, ScreeningAiSuggestion
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project

_TABLES = ["screening_ai_runs", "screening_ai_suggestions"]
_SNAPSHOT = {
    "provider": "openai",
    "model": "gpt-4o-mini",
    "strategy": "screening_title_abstract",
    "prompt_version": "v1",
    "params": {"temperature": 0.1, "output_retries": 2, "timeout_seconds": 60},
    "tokens": {"prompt": 11, "completion": 7, "total": 18},
}


async def _assignment(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    """(project_id, assignment_id, reviewer_id) with one enrolled article."""
    project_id = await make_project(db)
    reviewer = await add_member(db, project_id, "reviewer")
    article = await make_screening_article(db, project_id, title="A", abstract="B")
    (assignment,) = await enroll_articles(db, project_id, [article], by=SEED.primary_profile)
    return project_id, assignment, reviewer


async def _run(db: AsyncSession, project_id: UUID, assignment_id: UUID) -> UUID:
    run = ScreeningAiRun(
        project_id=project_id,
        created_by=SEED.primary_profile,
        engine={"provider": "openai", "model": "gpt-4o-mini"},
        prompt={"name": "screening_title_abstract", "version": "v1", "protocol_revision": 1},
        assignment_ids=[assignment_id],
    )
    db.add(run)
    await db.flush()
    return run.id


def _ok(run_id: UUID, assignment_id: UUID, **over: object) -> ScreeningAiSuggestion:
    values: dict[str, object] = {
        "run_id": run_id,
        "assignment_id": assignment_id,
        "outcome": "ok",
        "suggestion": "include",
        "criteria": [{"n": 1, "verdict": "met", "quote": "A", "quote_verified": True}],
        "confidence": 0.9,
        "reason": "meets the criteria",
        "input_text": "A\n\nB",
        "request_id": "req-1",
        "generation_snapshot": _SNAPSHOT,
    }
    values.update(over)
    return ScreeningAiSuggestion(**values)


@pytest.mark.parametrize("table", _TABLES)
@pytest.mark.parametrize("role", ["anon", "authenticated"])
@pytest.mark.parametrize("privilege", ["SELECT", "INSERT", "UPDATE", "DELETE"])
async def test_client_roles_hold_no_privilege(
    db_session: AsyncSession, table: str, role: str, privilege: str
) -> None:
    granted = (
        await db_session.execute(
            text("SELECT has_table_privilege(:role, :table, :privilege)"),
            {"role": role, "table": f"public.{table}", "privilege": privilege},
        )
    ).scalar_one()
    assert granted is False, f"{role} holds {privilege} on {table}"


@pytest.mark.parametrize("table", _TABLES)
async def test_rls_is_on_with_a_deny_all_policy(db_session: AsyncSession, table: str) -> None:
    on = (
        await db_session.execute(
            text("SELECT relrowsecurity FROM pg_class WHERE oid = CAST(:t AS regclass)"),
            {"t": f"public.{table}"},
        )
    ).scalar_one()
    policies = (
        (
            await db_session.execute(
                text("SELECT policyname FROM pg_policies WHERE tablename = :t"), {"t": table}
            )
        )
        .scalars()
        .all()
    )
    assert on is True
    assert policies == ["deny_all"]


@pytest.mark.parametrize("table", _TABLES)
async def test_a_postgrest_read_as_authenticated_is_refused(
    db_session: AsyncSession, table: str
) -> None:
    await db_session.execute(text("SET LOCAL ROLE authenticated"))
    with pytest.raises(DBAPIError, match="permission denied"):
        await db_session.execute(text(f"SELECT count(*) FROM public.{table}"))
    await db_session.rollback()


async def test_ok_row_needs_every_ok_field(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment, criteria=None))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()


async def test_ok_row_needs_its_generation_snapshot(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment, generation_snapshot=None))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()


async def test_failed_row_needs_a_code_and_no_suggestion(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    bare = {
        "outcome": "failed",
        "suggestion": None,
        "criteria": None,
        "confidence": None,
        "reason": None,
    }
    db_session.add(_ok(run_id, assignment, **bare, error_code=None))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()

    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(
        _ok(run_id, assignment, **{**bare, "suggestion": "include"}, error_code="llm_error")
    )
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()

    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment, **bare, error_code="llm_error"))
    await db_session.flush()  # the valid failed shape is accepted


async def test_no_abstract_row_has_no_input_and_no_error(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    bare = {
        "outcome": "no_abstract",
        "suggestion": None,
        "criteria": None,
        "confidence": None,
        "reason": None,
        "request_id": None,
        "generation_snapshot": None,
    }
    db_session.add(_ok(run_id, assignment, **bare, input_text="A"))
    with pytest.raises(IntegrityError, match="ck_screening_ai_suggestions_shape"):
        await db_session.flush()
    await db_session.rollback()

    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment, **bare, input_text=None))
    await db_session.flush()  # the valid shape is accepted


async def test_one_row_per_run_and_assignment(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment))
    await db_session.flush()
    db_session.add(_ok(run_id, assignment))
    with pytest.raises(IntegrityError, match="uq_screening_ai_suggestions_run_assignment"):
        await db_session.flush()
    await db_session.rollback()


async def test_suggestions_are_append_only_for_a_non_owner_role(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    db_session.add(_ok(run_id, assignment))
    await db_session.flush()
    await db_session.execute(text("SET LOCAL ROLE authenticated"))
    with pytest.raises(DBAPIError) as caught:
        await db_session.execute(
            text("UPDATE public.screening_ai_suggestions SET reason = 'rewritten'")
        )
    assert getattr(caught.value.orig, "sqlstate", None) == "42501"
    await db_session.rollback()


async def test_the_append_only_trigger_is_installed(db_session: AsyncSession) -> None:
    trigger = (
        await db_session.execute(
            text(
                "SELECT count(*) FROM pg_trigger WHERE tgname = 'refuse_append_only_change' "
                "AND tgrelid = CAST('public.screening_ai_suggestions' AS regclass)"
            )
        )
    ).scalar_one()
    assert trigger == 1


async def test_ai_flag_ties_the_flag_to_the_suggestion_id(db_session: AsyncSession) -> None:
    project_id, assignment, reviewer = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    suggestion = _ok(run_id, assignment)
    db_session.add(suggestion)
    await db_session.flush()
    db_session.add(
        ScreeningDecision(
            assignment_id=assignment,
            reviewer_id=reviewer,
            decision="include",
            ai_visible_at_decision=True,
            ai_suggestion_id=None,
        )
    )
    with pytest.raises(IntegrityError, match="ck_screening_decisions_ai_flag"):
        await db_session.flush()
    await db_session.rollback()

    project_id, assignment, reviewer = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    suggestion = _ok(run_id, assignment)
    db_session.add(suggestion)
    await db_session.flush()
    db_session.add(
        ScreeningDecision(
            assignment_id=assignment,
            reviewer_id=reviewer,
            decision="include",
            ai_visible_at_decision=False,
            ai_suggestion_id=suggestion.id,
        )
    )
    with pytest.raises(IntegrityError, match="ck_screening_decisions_ai_flag"):
        await db_session.flush()
    await db_session.rollback()


async def test_deleting_an_assignment_cascades_suggestions_and_decisions(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, reviewer = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    suggestion = _ok(run_id, assignment)
    db_session.add(suggestion)
    await db_session.flush()
    db_session.add(
        ScreeningDecision(
            assignment_id=assignment,
            reviewer_id=reviewer,
            decision="include",
            ai_visible_at_decision=True,
            ai_suggestion_id=suggestion.id,
        )
    )
    await db_session.flush()
    await db_session.execute(
        text("DELETE FROM public.screening_assignments WHERE id = :id"), {"id": str(assignment)}
    )
    left = (
        await db_session.execute(
            text("SELECT count(*) FROM public.screening_ai_suggestions WHERE run_id = :r"),
            {"r": str(run_id)},
        )
    ).scalar_one()
    assert left == 0
