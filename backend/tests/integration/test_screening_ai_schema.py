"""Schema contract of the screening AI tables (``0099_screening_ai``, ``0121_screening_ai_match``,
``0123_ai_random_check``, ``0124_ai_only``): posture (deny_all, no client privilege), the ``shape`` CHECK of each outcome, the consent that a
reading needs, what a policy may say about the AI, the append-only triggers and the deletes.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.models.screening import ScreeningAssignment, ScreeningDecision, ScreeningPolicy
from app.models.screening_ai import (
    ScreeningAiCheck,
    ScreeningAiCheckRecord,
    ScreeningAiConsent,
    ScreeningAiDecision,
    ScreeningAiRun,
    ScreeningAiSuggestion,
    ScreeningAiView,
)
from app.services.project_delete_service import delete_project_row
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_ai_fixtures import add_reading, add_view, make_consent
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
)
from tests.integration.helpers.shared_fixtures import make_project, throwaway_project

_TABLES = [
    "screening_ai_runs",
    "screening_ai_suggestions",
    "screening_ai_consents",
    "screening_ai_views",
    "screening_ai_checks",
    "screening_ai_check_records",
    "screening_ai_decisions",
]
_APPEND_ONLY = ["screening_ai_suggestions", "screening_ai_views"]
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


@pytest.mark.parametrize("table", _APPEND_ONLY)
async def test_the_append_only_trigger_is_installed(db_session: AsyncSession, table: str) -> None:
    trigger = (
        await db_session.execute(
            text(
                "SELECT count(*) FROM pg_trigger WHERE tgname = 'refuse_append_only_change' "
                "AND tgrelid = CAST(:t AS regclass)"
            ),
            {"t": f"public.{table}"},
        )
    ).scalar_one()
    assert trigger == 1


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


# --- a reading (0121) -----------------------------------------------------------------


async def _reading_place(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    """(project_id, assignment_id, run_id) of a run that a consent lets read."""
    project_id, assignment, _ = await _assignment(db)
    consent = await make_consent(db, project_id, SEED.primary_profile)
    run = ScreeningAiRun(
        project_id=project_id,
        created_by=SEED.primary_profile,
        engine={"provider": "openai", "model": "gpt-4o-mini"},
        prompt={"name": "screening_match", "version": "v1", "protocol_revision": 1},
        assignment_ids=[assignment],
        identity="identity",
        consent_id=consent,
    )
    db.add(run)
    await db.flush()
    return project_id, assignment, run.id


_READ: dict[str, Any] = {
    "outcome": "read",
    "suggestion": None,
    "confidence": None,
    "side": "exclude",
    "match": 18,
    "input_hash": "0" * 64,
}
_NO_RESULT: dict[str, Any] = {
    "suggestion": None,
    "criteria": None,
    "confidence": None,
    "reason": None,
    "generation_snapshot": None,
    "input_text": None,
    "request_id": None,
}
_RESULT_FIELDS: dict[str, Any] = {
    "suggestion": "include",
    "criteria": [],
    "confidence": 0.5,
    "reason": "because",
    "side": "include",
    "match": 50,
}


async def _refused(db: AsyncSession, row: object, constraint: str) -> None:
    with pytest.raises(IntegrityError, match=constraint):
        async with db.begin_nested():
            db.add(row)
            await db.flush()


async def test_a_read_row_needs_side_match_and_hash(db_session: AsyncSession) -> None:
    _, assignment, run_id = await _reading_place(db_session)
    shape = "ck_screening_ai_suggestions_shape"
    for field in ("side", "match", "input_hash", "criteria", "reason", "generation_snapshot"):
        row = _ok(run_id, assignment, **{**_READ, field: None})
        await _refused(db_session, row, shape)
    for field, value in (("suggestion", "include"), ("confidence", 0.5), ("error_code", "X")):
        row = _ok(run_id, assignment, **{**_READ, field: value})
        await _refused(db_session, row, shape)
    await _refused(
        db_session,
        _ok(run_id, assignment, **{**_READ, "side": "maybe"}),
        "ck_screening_ai_suggestions_side_value",
    )
    for match in (-1, 101):
        await _refused(
            db_session,
            _ok(run_id, assignment, **{**_READ, "match": match}),
            "ck_screening_ai_suggestions_match_range",
        )
    db_session.add(_ok(run_id, assignment, **_READ))
    await db_session.flush()


async def test_an_ok_row_keeps_the_old_rule(db_session: AsyncSession) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    run_id = await _run(db_session, project_id, assignment)
    shape = "ck_screening_ai_suggestions_shape"
    for field in ("suggestion", "criteria", "confidence", "reason", "generation_snapshot"):
        await _refused(db_session, _ok(run_id, assignment, **{field: None}), shape)
    await _refused(db_session, _ok(run_id, assignment, error_code="X"), shape)
    for field, value in (("side", "include"), ("match", 50), ("input_hash", "0")):
        await _refused(db_session, _ok(run_id, assignment, **{field: value}), shape)
    db_session.add(_ok(run_id, assignment))
    await db_session.flush()


@pytest.mark.parametrize("outcome", ["no_abstract", "no_pdf", "unreadable", "too_long"])
async def test_a_not_scored_row_holds_no_result(db_session: AsyncSession, outcome: str) -> None:
    _, assignment, run_id = await _reading_place(db_session)
    bare = {**_NO_RESULT, "outcome": outcome, "input_hash": "0" * 64}
    extra = {**_RESULT_FIELDS, "error_code": "X", "input_text": "A", "generation_snapshot": {}}
    for field, value in extra.items():
        row = _ok(run_id, assignment, **{**bare, field: value})
        await _refused(db_session, row, "ck_screening_ai_suggestions_shape")
    db_session.add(_ok(run_id, assignment, **bare))
    await db_session.flush()


async def test_a_failed_reading_holds_its_hash_and_no_result(db_session: AsyncSession) -> None:
    _, assignment, run_id = await _reading_place(db_session)
    bare = {**_NO_RESULT, "outcome": "failed", "input_hash": "0" * 64}
    shape = "ck_screening_ai_suggestions_shape"
    await _refused(db_session, _ok(run_id, assignment, **bare), shape)
    for field, value in _RESULT_FIELDS.items():
        row = _ok(run_id, assignment, **{**bare, "error_code": "X", field: value})
        await _refused(db_session, row, shape)
    db_session.add(_ok(run_id, assignment, **bare, error_code="INVALID_OUTPUT"))
    await db_session.flush()


# ``ScreeningAiRepository.current_suggestion`` as the server before 0121 sends it: that
# server runs beside the new worker during a deploy, and again after a rollback.
_OLD_CURRENT_SUGGESTION = text(
    "SELECT s.id FROM public.screening_ai_suggestions s "
    "JOIN public.screening_ai_runs r ON r.id = s.run_id "
    "JOIN public.screening_assignments a ON a.id = s.assignment_id "
    "WHERE a.id = :a AND a.project_id = :p AND r.project_id = :p AND s.outcome = 'ok' "
    "ORDER BY s.created_at DESC, s.id DESC LIMIT 1"
)


async def test_the_old_current_suggestion_query_never_selects_a_read_row(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, run_id = await _reading_place(db_session)
    params = {"a": str(assignment), "p": str(project_id)}
    await add_reading(db_session, run_id, assignment)
    assert (await db_session.execute(_OLD_CURRENT_SUGGESTION, params)).first() is None

    old = _ok(await _run(db_session, project_id, assignment), assignment)
    db_session.add(old)
    await db_session.flush()
    later = await _reading_run_again(db_session, project_id, assignment)
    await add_reading(db_session, later, assignment)
    assert (await db_session.execute(_OLD_CURRENT_SUGGESTION, params)).scalar_one() == old.id


async def _reading_run_again(db: AsyncSession, project_id: UUID, assignment_id: UUID) -> UUID:
    consent = (
        await db.execute(
            select(ScreeningAiConsent.id).where(ScreeningAiConsent.project_id == project_id)
        )
    ).scalar_one()
    run_id = await _run(db, project_id, assignment_id)
    await db.execute(
        text("UPDATE public.screening_ai_runs SET identity = 'i', consent_id = :c WHERE id = :r"),
        {"c": str(consent), "r": str(run_id)},
    )
    return run_id


# --- consent (0121) -------------------------------------------------------------------


async def test_a_run_names_its_consent_and_its_identity_together(
    db_session: AsyncSession,
) -> None:
    project_id, assignment, _ = await _assignment(db_session)
    consent = await make_consent(db_session, project_id, SEED.primary_profile)
    for half in ({"identity": "identity"}, {"consent_id": consent}):
        run = ScreeningAiRun(
            project_id=project_id,
            created_by=SEED.primary_profile,
            engine={},
            prompt={},
            assignment_ids=[assignment],
            **half,
        )
        await _refused(db_session, run, "ck_screening_ai_runs_consented")


async def test_an_old_run_reads_title_and_abstract(db_session: AsyncSession) -> None:
    """The server before 0121 names no phase when it stores a run."""
    project_id, assignment, _ = await _assignment(db_session)
    phase = await db_session.scalar(
        text(
            "INSERT INTO public.screening_ai_runs (project_id, created_by, engine, prompt, "
            "assignment_ids) VALUES (:p, :u, '{}', '{}', ARRAY[CAST(:a AS uuid)]) RETURNING phase"
        ),
        {"p": str(project_id), "u": str(SEED.primary_profile), "a": str(assignment)},
    )
    assert phase == "title_abstract"


async def test_a_second_open_consent_is_refused(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    first = await make_consent(db_session, project_id, SEED.primary_profile)
    with pytest.raises(IntegrityError, match="uq_screening_ai_consents_open"):
        async with db_session.begin_nested():
            await make_consent(db_session, project_id, SEED.primary_profile)
    await make_consent(db_session, project_id, SEED.primary_profile, phase="full_text")

    row = await db_session.get_one(ScreeningAiConsent, first)
    row.ended_at, row.ended_why = func.clock_timestamp(), "replaced"
    await db_session.flush()
    await make_consent(db_session, project_id, SEED.primary_profile)


@pytest.mark.parametrize(
    ("field", "value", "constraint"),
    [
        ("phase", "other", "phase"),
        ("key_owner", "deployment", "key_owner"),
        ("record_limit", 0, "record_limit"),
        ("ended_why", "turned_off", "ended_together"),
    ],
)
async def test_a_consent_names_a_known_phase_key_and_limit(
    db_session: AsyncSession, field: str, value: object, constraint: str
) -> None:
    project_id = await make_project(db_session)
    with pytest.raises(IntegrityError, match=f"ck_screening_ai_consents_{constraint}"):
        async with db_session.begin_nested():
            await make_consent(db_session, project_id, SEED.primary_profile, **{field: value})


async def test_a_consent_changes_only_when_it_ends(db_session: AsyncSession) -> None:
    """The backend writes as the owner, so this trigger holds for the owner too."""
    project_id = await make_project(db_session)
    consent = await make_consent(db_session, project_id, SEED.primary_profile)

    async def refused(change: str) -> None:
        with pytest.raises(DBAPIError, match="screening_ai_consents") as caught:
            async with db_session.begin_nested():
                await db_session.execute(
                    text(f"{change} WHERE id = :id"),  # noqa: S608 - fixed text of this test
                    {"id": str(consent)},
                )
        assert getattr(caught.value.orig, "sqlstate", None) == "42501"

    table = "public.screening_ai_consents"
    await refused(f"UPDATE {table} SET record_limit = 1000000")
    await refused(
        f"UPDATE {table} SET identity = 'other', ended_at = now(), ended_why = 'replaced'"
    )
    await refused(f"DELETE FROM {table}")
    await db_session.execute(
        text(f"UPDATE {table} SET ended_at = now(), ended_why = 'turned_off' WHERE id = :id"),
        {"id": str(consent)},
    )
    await refused(f"UPDATE {table} SET ended_at = NULL, ended_why = NULL")


async def test_the_consent_key_is_deferred_no_action(db_session: AsyncSession) -> None:
    """Read from the catalogue: the order in which Postgres deletes the tables of a project
    can hide a key that would refuse it."""
    key = await db_session.execute(
        text(
            "SELECT confdeltype::text, condeferrable, condeferred FROM pg_constraint "
            "WHERE conname = 'fk_screening_ai_runs_consent_id'"
        )
    )
    assert tuple(key.one()) == ("a", True, True)


# --- who decides (0121, 0122) ---------------------------------------------------------------


def _policy(project_id: UUID, **values: Any) -> ScreeningPolicy:
    fields = {"phase": "title_abstract", "decides": "one_person"} | values
    return ScreeningPolicy(project_id=project_id, **fields)


async def test_a_line_needs_ai_and_one_person(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    rule = "ck_screening_policies_line_needs_ai"
    await _refused(db_session, _policy(project_id, line=45), rule)
    await _refused(
        db_session, _policy(project_id, decides="two_people", ai_match=True, line=45), rule
    )
    for line in (-1, 101):
        await _refused(
            db_session,
            _policy(project_id, ai_match=True, line=line),
            "ck_screening_policies_line_range",
        )
    db_session.add(_policy(project_id, ai_match=True, line=0))
    db_session.add(_policy(project_id, decides="two_people", ai_match=True))
    await db_session.flush()


async def test_the_match_before_the_answer_needs_ai_and_one_person(
    db_session: AsyncSession,
) -> None:
    project_id = await make_project(db_session)
    rule = "ck_screening_policies_before_needs_ai"
    before = {"match_shows": "before"}
    await _refused(db_session, _policy(project_id, **before), rule)
    await _refused(
        db_session, _policy(project_id, decides="two_people", ai_match=True, **before), rule
    )
    await _refused(
        db_session,
        _policy(project_id, ai_match=True, match_shows="never"),
        "ck_screening_policies_match_shows",
    )
    row = _policy(project_id, ai_match=True)
    db_session.add_all([row, _policy(project_id, ai_match=True, line=0, **before)])
    await db_session.flush()
    await db_session.refresh(row)
    assert row.match_shows == "after"


async def test_no_full_text_step_has_no_ai(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    none = {"phase": "full_text", "decides": "none"}
    await _refused(
        db_session,
        _policy(project_id, **none, ai_match=True),
        "ck_screening_policies_none_has_no_ai",
    )
    row = _policy(project_id, **none)
    db_session.add(row)
    await db_session.flush()
    await db_session.refresh(row)
    assert (row.ai_match, row.line) == (False, None)


# --- seen marks (0121, 0122) ----------------------------------------------------------------


async def test_one_view_for_a_person_a_result_and_what_was_shown(
    db_session: AsyncSession,
) -> None:
    _, assignment, run_id = await _reading_place(db_session)
    suggestion = await add_reading(db_session, run_id, assignment)
    person = SEED.primary_profile
    for what in ("match", "findings", "second_look", "earlier", "order", "suggestion"):
        await add_view(db_session, suggestion, assignment, person, what=what)
    with pytest.raises(IntegrityError, match="uq_screening_ai_views_person_result_what"):
        async with db_session.begin_nested():
            await add_view(db_session, suggestion, assignment, person, what="match")
    with pytest.raises(IntegrityError, match="ck_screening_ai_views_what"):
        async with db_session.begin_nested():
            await add_view(db_session, suggestion, assignment, person, what="line")


@pytest.mark.parametrize("change", ["UPDATE", "DELETE"])
async def test_views_cannot_be_changed_or_deleted_by_a_client_role(
    db_session: AsyncSession, change: str
) -> None:
    _, assignment, run_id = await _reading_place(db_session)
    suggestion = await add_reading(db_session, run_id, assignment)
    await add_view(db_session, suggestion, assignment, SEED.primary_profile)
    statement = {
        "UPDATE": "UPDATE public.screening_ai_views SET what = 'earlier'",
        "DELETE": "DELETE FROM public.screening_ai_views",
    }[change]
    with pytest.raises(DBAPIError, match="permission denied"):
        async with db_session.begin_nested():
            await db_session.execute(text("SET LOCAL ROLE authenticated"))
            await db_session.execute(text(statement))
    # ``service_role`` passes RLS and gets the grant here, so only the trigger is left.
    with pytest.raises(DBAPIError, match="append-only table"):
        async with db_session.begin_nested():
            await db_session.execute(
                text("GRANT SELECT, UPDATE, DELETE ON public.screening_ai_views TO service_role")
            )
            await db_session.execute(text("SET LOCAL ROLE service_role"))
            await db_session.execute(text(statement))


async def test_deleting_an_article_or_project_takes_its_views(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Committed, so that the deferred consent key is checked."""
    async with throwaway_project(session_factory) as pid, session_factory() as db:
        articles = [await make_screening_article(db, pid) for _ in range(2)]
        assignments = await enroll_articles(db, pid, articles, by=SEED.primary_profile)
        consent = await make_consent(db, pid, SEED.primary_profile)
        run = ScreeningAiRun(
            project_id=pid,
            created_by=SEED.primary_profile,
            engine={},
            prompt={},
            assignment_ids=assignments,
            identity="identity",
            consent_id=consent,
        )
        db.add(run)
        await db.flush()
        for assignment in assignments:
            suggestion = await add_reading(db, run.id, assignment)
            await add_view(db, suggestion, assignment, SEED.primary_profile)
        await db.commit()

        async def left() -> tuple[int, ...]:
            counts = [
                select(func.count()).where(ScreeningAiConsent.project_id == pid),
                select(func.count()).where(ScreeningAiRun.project_id == pid),
                select(func.count()).where(ScreeningAiSuggestion.assignment_id.in_(assignments)),
                select(func.count()).where(ScreeningAiView.assignment_id.in_(assignments)),
                select(func.count()).where(ScreeningAssignment.project_id == pid),
            ]
            return tuple([await db.scalar(count) or 0 for count in counts])

        assert await left() == (1, 1, 2, 2, 2)
        await db.execute(text("DELETE FROM public.articles WHERE id = :a"), {"a": str(articles[0])})
        await db.commit()
        assert await left() == (1, 1, 1, 1, 1)

        await delete_project_row(db, pid)
        await db.commit()
        assert await left() == (0, 0, 0, 0, 0)


# --- the random check (0123) ----------------------------------------------------------------

_CHECKS = "public.screening_ai_checks"
_DRAWN = "public.screening_ai_check_records"
_FINISHED = (
    "ended_at = now(), ended_by = started_by, ended_how = 'finished', answered = 12, kept = 10, "
    "left_review = 0, dropped = 1, placed_before = 0, seen_before = 0"
)


def _check(project_id: UUID, **values: Any) -> ScreeningAiCheck:
    fields: dict[str, Any] = {
        "phase": "title_abstract",
        "number": 1,
        "identity": "identity",
        "needed": 1,
        "drawn": 1,
        "started_by": SEED.primary_profile,
    } | values
    return ScreeningAiCheck(project_id=project_id, **fields)


async def _open_check(db: AsyncSession) -> tuple[UUID, UUID, UUID, UUID]:
    """(project_id, assignment_id, check_id, record_id) of a check with one drawn record."""
    project_id, assignment, run_id = await _reading_place(db)
    check = _check(project_id)
    db.add(check)
    await db.flush()
    record = ScreeningAiCheckRecord(
        check_id=check.id,
        position=1,
        assignment_id=assignment,
        suggestion_id=await add_reading(db, run_id, assignment),
    )
    db.add(record)
    await db.flush()
    return project_id, assignment, check.id, record.id


async def _change(db: AsyncSession, statement: str, row_id: UUID) -> None:
    await db.execute(text(f"{statement} WHERE id = :id"), {"id": str(row_id)})  # noqa: S608


async def _change_refused(db: AsyncSession, statement: str, row_id: UUID) -> None:
    with pytest.raises(DBAPIError, match="screening_ai_(check|decision)") as caught:
        async with db.begin_nested():
            await _change(db, statement, row_id)
    assert getattr(caught.value.orig, "sqlstate", None) == "42501", statement


async def test_a_second_open_check_is_refused(db_session: AsyncSession) -> None:
    project_id, _, check, _ = await _open_check(db_session)
    await _refused(db_session, _check(project_id, number=2), "uq_screening_ai_checks_open")
    await _change(db_session, f"UPDATE {_CHECKS} SET {_FINISHED}", check)
    await _refused(db_session, _check(project_id), "uq_screening_ai_checks_number")
    db_session.add(_check(project_id, number=2))
    await db_session.flush()


async def test_full_text_is_refused(db_session: AsyncSession) -> None:
    project_id = await make_project(db_session)
    await _refused(
        db_session, _check(project_id, phase="full_text"), "ck_screening_ai_checks_phase"
    )


@pytest.mark.parametrize(
    ("change", "constraint"),
    [
        ("ended_at = now()", "ended_together"),
        (_FINISHED.replace("answered = 12", "answered = 3"), "result"),
        (_FINISHED.replace("kept = 10", "kept = 9"), "result"),
        (_FINISHED.replace("dropped = 1", "dropped = 11"), "result"),
        (_FINISHED.replace("'finished'", "'too_few'"), "result"),
        (_FINISHED.replace("'finished'", "'given_up'"), "result"),
        (_FINISHED.replace("'finished'", "'stopped'"), "ended_how"),
    ],
)
async def test_a_check_ends_with_the_figures_of_its_kind(
    db_session: AsyncSession, change: str, constraint: str
) -> None:
    _, _, check, _ = await _open_check(db_session)
    with pytest.raises(IntegrityError, match=f"ck_screening_ai_checks_{constraint}"):
        await _change(db_session, f"UPDATE {_CHECKS} SET {change}", check)


async def test_a_stored_result_cannot_be_changed(db_session: AsyncSession) -> None:
    """The backend writes as the owner, so these triggers hold for the owner too."""
    _, _, check, record = await _open_check(db_session)
    for change in ("identity = 'other'", "drawn = 9", "started_at = now()", "number = 7"):
        await _change_refused(db_session, f"UPDATE {_CHECKS} SET {change}", check)
    await _change_refused(db_session, f"DELETE FROM {_CHECKS}", check)

    await _change(db_session, f"UPDATE {_CHECKS} SET {_FINISHED}", check)
    outcome = "person_outcome = 'include', would_drop = true"
    await _change(db_session, f"UPDATE {_DRAWN} SET {outcome}", record)
    for change in ("dropped = 0", "ended_at = NULL", "ended_how = 'given_up'", "seen_before = 1"):
        await _change_refused(db_session, f"UPDATE {_CHECKS} SET {change}", check)
    for change in ("would_drop = false", "person_outcome = 'exclude'", "person_outcome = NULL"):
        await _change_refused(db_session, f"UPDATE {_DRAWN} SET {change}", record)

    accepted = "accepted_by = started_by, accepted_at = now()"
    await _change(db_session, f"UPDATE {_CHECKS} SET {accepted}", check)
    for change in (accepted, "accepted_by = NULL, accepted_at = NULL"):
        await _change_refused(db_session, f"UPDATE {_CHECKS} SET {change}", check)


async def test_a_check_stops_once_and_only_after_its_acceptance(db_session: AsyncSession) -> None:
    _, _, check, _ = await _open_check(db_session)
    stopped = "stopped_at = now(), stopped_why = 'choice'"
    await _change_refused(db_session, f"UPDATE {_CHECKS} SET {stopped}", check)
    await _change(db_session, f"UPDATE {_CHECKS} SET {_FINISHED}", check)
    await _change_refused(db_session, f"UPDATE {_CHECKS} SET {stopped}", check)
    accepted = "accepted_by = started_by, accepted_at = now()"
    await _change(db_session, f"UPDATE {_CHECKS} SET {accepted}", check)
    await _change_refused(db_session, f"UPDATE {_CHECKS} SET {stopped}, dropped = 0", check)
    await _change(db_session, f"UPDATE {_CHECKS} SET {stopped}", check)
    for change in ("stopped_why = 'taken_back'", "stopped_at = NULL, stopped_why = NULL"):
        await _change_refused(db_session, f"UPDATE {_CHECKS} SET {change}", check)


async def test_a_drawn_record_is_handled_once(db_session: AsyncSession) -> None:
    _, _, _, record = await _open_check(db_session)
    outcome = "person_outcome = 'include', would_drop = true"
    await _change(db_session, f"UPDATE {_DRAWN} SET {outcome}", record)
    await _change_refused(db_session, f"UPDATE {_DRAWN} SET left_because = 'rule'", record)
    handled = "handled_at = now(), left_because = 'rule'"
    await _change(db_session, f"UPDATE {_DRAWN} SET {handled}", record)
    for change in (handled, "left_because = NULL", "handled_at = NULL, left_because = NULL"):
        await _change_refused(db_session, f"UPDATE {_DRAWN} SET {change}", record)


async def test_a_position_cannot_be_changed(db_session: AsyncSession) -> None:
    _, _, check, record = await _open_check(db_session)
    for change in (
        "position = 2",
        "suggestion_id = NULL",
        "assignment_id = gen_random_uuid()",
        "position = 2, person_outcome = 'include', would_drop = false",
    ):
        await _change_refused(db_session, f"UPDATE {_DRAWN} SET {change}", record)
    await _change_refused(db_session, f"DELETE FROM {_DRAWN}", record)


async def test_a_record_and_a_position_stand_once_in_a_check(db_session: AsyncSession) -> None:
    project_id, assignment, check, _ = await _open_check(db_session)
    again = ScreeningAiCheckRecord(check_id=check, position=2, assignment_id=assignment)
    await _refused(db_session, again, "uq_screening_ai_check_records_assignment")
    article = await make_screening_article(db_session, project_id, title="C", abstract="D")
    (other,) = await enroll_articles(db_session, project_id, [article], by=SEED.primary_profile)
    same_place = ScreeningAiCheckRecord(check_id=check, position=1, assignment_id=other)
    await _refused(db_session, same_place, "uq_screening_ai_check_records_position")


async def test_the_reading_of_a_drawn_record_is_deferred_no_action(
    db_session: AsyncSession,
) -> None:
    key = await db_session.execute(
        text(
            "SELECT confdeltype::text, condeferrable, condeferred FROM pg_constraint "
            "WHERE conname = 'fk_screening_ai_check_records_suggestion_id'"
        )
    )
    assert tuple(key.one()) == ("a", True, True)


async def test_deleting_an_article_or_project_with_a_check(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Committed, so that the deferred key of the reading is checked."""
    async with throwaway_project(session_factory) as pid, session_factory() as db:
        articles = [await make_screening_article(db, pid) for _ in range(2)]
        assignments = await enroll_articles(db, pid, articles, by=SEED.primary_profile)
        run = ScreeningAiRun(
            project_id=pid,
            created_by=SEED.primary_profile,
            engine={},
            prompt={},
            assignment_ids=assignments,
            identity="identity",
            consent_id=await make_consent(db, pid, SEED.primary_profile),
        )
        check = _check(pid, drawn=2)
        db.add_all([run, check])
        await db.flush()
        for position, assignment in enumerate(assignments, start=1):
            suggestion = await add_reading(db, run.id, assignment)
            db.add(
                ScreeningAiCheckRecord(
                    check_id=check.id,
                    position=position,
                    assignment_id=assignment,
                    suggestion_id=suggestion,
                )
            )
        await db.commit()

        async def left() -> tuple[int, int]:
            checks = select(func.count()).where(ScreeningAiCheck.project_id == pid)
            drawn = select(func.count()).where(
                ScreeningAiCheckRecord.assignment_id.in_(assignments)
            )
            return await db.scalar(checks) or 0, await db.scalar(drawn) or 0

        assert await left() == (1, 2)
        await db.execute(text("DELETE FROM public.articles WHERE id = :a"), {"a": str(articles[0])})
        await db.commit()
        assert await left() == (1, 1)

        await delete_project_row(db, pid)
        await db.commit()
        assert await left() == (0, 0)


# --- what the AI decided (0124) ---------------------------------------------------------------

_AI_DECISIONS = "public.screening_ai_decisions"


async def _judged(db: AsyncSession, decision: str = "include") -> tuple[UUID, ScreeningAiDecision]:
    """(project_id, the stored decision of the AI) on the one record of a check."""
    project_id, assignment, check, record = await _open_check(db)
    drawn = await db.get_one(ScreeningAiCheckRecord, record)
    row = ScreeningAiDecision(
        check_id=check,
        assignment_id=assignment,
        suggestion_id=drawn.suggestion_id,
        decision=decision,
        **({"criterion": "Adults", "quote": "in mice"} if decision == "exclude" else {}),
    )
    db.add(row)
    await db.flush()
    return project_id, row


def _taking_back(row: ScreeningAiDecision, **values: Any) -> ScreeningAiDecision:
    fields: dict[str, Any] = {
        "check_id": row.check_id,
        "assignment_id": row.assignment_id,
        "suggestion_id": row.suggestion_id,
        "decision": "withdrawn",
        "withdraws_id": row.id,
        "withdrawn_by": SEED.primary_profile,
    } | values
    return ScreeningAiDecision(**fields)


async def _at_full_text(db: AsyncSession, project_id: UUID) -> int:
    count = select(func.count()).where(
        ScreeningAssignment.project_id == project_id, ScreeningAssignment.phase == "full_text"
    )
    return await db.scalar(count) or 0


async def test_an_ai_include_makes_one_full_text_assignment(db_session: AsyncSession) -> None:
    project_id, row = await _judged(db_session)
    assert await _at_full_text(db_session, project_id) == 1
    second = _check(project_id, number=2)
    await _change(db_session, f"UPDATE {_CHECKS} SET {_FINISHED}", row.check_id)
    db_session.add(second)
    await db_session.flush()
    again = _taking_back(
        row, check_id=second.id, decision="include", withdraws_id=None, withdrawn_by=None
    )
    db_session.add(again)
    await db_session.flush()
    assert await _at_full_text(db_session, project_id) == 1, "one that exists is enough"


async def test_an_ai_exclude_and_a_withdrawal_make_none(db_session: AsyncSession) -> None:
    project_id, row = await _judged(db_session, "exclude")
    db_session.add(_taking_back(row))
    await db_session.flush()
    assert await _at_full_text(db_session, project_id) == 0


async def test_ai_decisions_cannot_be_changed_or_deleted(db_session: AsyncSession) -> None:
    _, row = await _judged(db_session, "exclude")
    await _change_refused(db_session, f"UPDATE {_AI_DECISIONS} SET quote = 'x'", row.id)
    await _change_refused(db_session, f"DELETE FROM {_AI_DECISIONS}", row.id)


async def test_one_decision_per_check_and_record(db_session: AsyncSession) -> None:
    """A taken back one is not decided again on the strength of the same check either."""
    _, row = await _judged(db_session)
    db_session.add(_taking_back(row))
    await db_session.flush()
    again = _taking_back(row, decision="include", withdraws_id=None, withdrawn_by=None)
    await _refused(db_session, again, "uq_screening_ai_decisions_check_record")


async def test_a_decision_can_be_withdrawn_once_and_only_once(db_session: AsyncSession) -> None:
    _, row = await _judged(db_session, "exclude")
    db_session.add(_taking_back(row))
    await db_session.flush()
    await _refused(db_session, _taking_back(row), "uq_screening_ai_decisions_withdraws")


async def test_a_withdrawal_names_a_decision_of_the_same_record(db_session: AsyncSession) -> None:
    project_id, row = await _judged(db_session)
    article = await make_screening_article(db_session, project_id)
    (other,) = await enroll_articles(db_session, project_id, [article], by=SEED.primary_profile)
    wrong = _taking_back(row, assignment_id=other)
    await _refused(db_session, wrong, "fk_screening_ai_decisions_withdraws_match")
    for missing in ("withdraws_id", "withdrawn_by"):
        nameless = _taking_back(row, **{missing: None})
        await _refused(db_session, nameless, "ck_screening_ai_decisions_withdrawn_names_one")


@pytest.mark.parametrize("missing", ["criterion", "quote"])
async def test_an_exclude_needs_its_criterion_and_quote(
    db_session: AsyncSession, missing: str
) -> None:
    _, assignment, check, record = await _open_check(db_session)
    drawn = await db_session.get_one(ScreeningAiCheckRecord, record)
    grounds = {"criterion": "Adults", "quote": "in mice", missing: None}
    row = ScreeningAiDecision(
        check_id=check,
        assignment_id=assignment,
        suggestion_id=drawn.suggestion_id,
        decision="exclude",
        **grounds,
    )
    await _refused(db_session, row, "ck_screening_ai_decisions_exclude_has_grounds")


@pytest.mark.parametrize(
    ("values", "constraint"),
    [
        ({"phase": "full_text", "ai_match": True}, "ai_only"),
        ({"ai_match": False}, "ai_only"),
        ({"ai_match": True, "line": 45}, "line_needs_ai"),
        ({"ai_match": True, "match_shows": "before"}, "before_needs_ai"),
    ],
)
async def test_ai_only_is_title_and_abstract_with_the_match_alone(
    db_session: AsyncSession, values: dict[str, Any], constraint: str
) -> None:
    project_id = await make_project(db_session)
    row = _policy(project_id, **({"phase": "title_abstract", "decides": "ai_only"} | values))
    await _refused(db_session, row, f"ck_screening_policies_{constraint}")
    db_session.add(_policy(project_id, phase="title_abstract", decides="ai_only", ai_match=True))
    await db_session.flush()


async def test_deleting_an_article_or_project_takes_the_decisions_of_the_ai(
    session_factory: async_sessionmaker[AsyncSession],
) -> None:
    """Committed, with a decision taken back, so that every deferred key is checked."""
    async with throwaway_project(session_factory) as pid, session_factory() as db:
        articles = [await make_screening_article(db, pid) for _ in range(2)]
        assignments = await enroll_articles(db, pid, articles, by=SEED.primary_profile)
        run = ScreeningAiRun(
            project_id=pid,
            created_by=SEED.primary_profile,
            engine={},
            prompt={},
            assignment_ids=assignments,
            identity="identity",
            consent_id=await make_consent(db, pid, SEED.primary_profile),
        )
        check = _check(pid, drawn=2)
        db.add_all([run, check])
        await db.flush()
        for assignment in assignments:
            row = ScreeningAiDecision(
                check_id=check.id,
                assignment_id=assignment,
                suggestion_id=await add_reading(db, run.id, assignment),
                decision="include",
            )
            db.add(row)
            await db.flush()
            db.add(_taking_back(row))
        await db.commit()

        async def left() -> int:
            rows = select(func.count()).where(ScreeningAiDecision.assignment_id.in_(assignments))
            return await db.scalar(rows) or 0

        assert await left() == 4
        await db.execute(text("DELETE FROM public.articles WHERE id = :a"), {"a": str(articles[0])})
        await db.commit()
        assert await left() == 2
        await delete_project_row(db, pid)
        await db.commit()
        assert await left() == 0
