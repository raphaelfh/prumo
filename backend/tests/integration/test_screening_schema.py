"""Screening schema (migration 0094): posture, append-only, CHECKs, cascades, and the triggers
that enter every article in screening (0114).

The three screening tables are backend-only with the 0072 ``deny_all``
posture: the client roles hold no privilege, and the ``deny_all`` policy is
the floor if a grant ever comes back. Decisions and arbitrations are
append-only (the 0081 trigger). 0094 also closes client writes on the two
article-sync tables while members keep reading them.
"""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

import pytest
from sqlalchemy import select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article_duplicate import (
    ArticleDuplicateCheck,
    ArticleDuplicatePair,
    ArticleDuplicateVerdict,
)
from app.models.screening import (
    ScreeningArbitration,
    ScreeningAssignment,
    ScreeningDecision,
    ScreeningOrder,
    ScreeningPolicy,
)
from app.services.project_delete_service import delete_project_row
from app.services.screening_assignment_states import assignment_states
from app.services.screening_policy import load_policy
from tests.integration.conftest import SEED
from tests.integration.helpers.batch_fixtures import make_article
from tests.integration.helpers.screening_fixtures import (
    add_member,
    enroll_articles,
    make_screening_article,
    move_article,
)
from tests.integration.helpers.shared_fixtures import make_project

SCREENING = [
    "screening_assignments",
    "screening_decisions",
    "screening_arbitrations",
    "screening_policies",
]
SYNC = ["article_sync_runs", "article_sync_events"]
DEDUP = ["article_duplicate_pairs", "article_duplicate_checks"]


async def _privilege(db: AsyncSession, role: str, table: str, privilege: str) -> bool:
    return bool(
        (
            await db.execute(
                text("SELECT has_table_privilege(:role, :table, :privilege)"),
                {"role": role, "table": f"public.{table}", "privilege": privilege},
            )
        ).scalar_one()
    )


async def _as_manager(
    db: AsyncSession,
    sql: str,
    params: dict[str, Any] | None = None,
    *,
    regrant_select_on: str | None = None,
) -> str | int:
    """Run ``sql`` under ``authenticated`` with a manager JWT, then roll back.

    Returns the error text, or the scalar result when the statement passed.
    ``regrant_select_on`` restores SELECT inside the rolled-back transaction
    so the probe reaches the ``deny_all`` policy instead of the missing grant.
    """
    await db.commit()
    try:
        if regrant_select_on is not None:
            await db.execute(text(f"GRANT SELECT ON public.{regrant_select_on} TO authenticated"))
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(SEED.primary_profile), "role": "authenticated"})},
        )
        await db.execute(text("SET LOCAL ROLE authenticated"))
        result = await db.execute(text(sql), params or {})
        return int(result.scalar_one()) if result.returns_rows else int(result.rowcount)
    except DBAPIError as exc:
        return str(exc.orig)
    finally:
        await db.rollback()


async def _assignment(db: AsyncSession) -> ScreeningAssignment:
    """The title/abstract assignment that a new article gets by itself."""
    article_id = await make_article(db, SEED.primary_project, title="screening article")
    found = select(ScreeningAssignment).where(ScreeningAssignment.article_id == article_id)
    return (await db.execute(found)).scalar_one()


async def _decision(
    db: AsyncSession,
    assignment_id: UUID,
    decision: str = "include",
    exclusion_reason: str | None = None,
) -> ScreeningDecision:
    row = ScreeningDecision(
        assignment_id=assignment_id,
        reviewer_id=SEED.primary_profile,
        decision=decision,
        exclusion_reason=exclusion_reason,
    )
    db.add(row)
    await db.flush()
    return row


async def _arbitration(
    db: AsyncSession,
    assignment_id: UUID,
    decision: str = "include",
    exclusion_reason: str | None = None,
    selected_decision_id: UUID | None = None,
) -> ScreeningArbitration:
    row = ScreeningArbitration(
        assignment_id=assignment_id,
        decision=decision,
        exclusion_reason=exclusion_reason,
        selected_decision_id=selected_decision_id,
        decided_by=SEED.primary_profile,
    )
    db.add(row)
    await db.flush()
    return row


async def _policy(
    db: AsyncSession, phase: str = "title_abstract", decides: str = "one_person"
) -> ScreeningPolicy:
    row = ScreeningPolicy(
        project_id=SEED.primary_project,
        phase=phase,
        decides=decides,
        set_by=SEED.primary_profile,
    )
    db.add(row)
    await db.flush()
    return row


async def _withdrawal(
    db: AsyncSession, assignment_id: UUID, withdraws_id: UUID | None, decision: str = "withdrawn"
) -> ScreeningDecision:
    row = ScreeningDecision(
        assignment_id=assignment_id,
        reviewer_id=SEED.primary_profile,
        decision=decision,
        withdraws_id=withdraws_id,
    )
    db.add(row)
    await db.flush()
    return row


async def _verdict(
    db: AsyncSession,
    *,
    verdict: str = "duplicate",
    basis: str = "title",
    article_id: UUID | None = None,
    kept_article_id: UUID | None = None,
) -> ArticleDuplicateVerdict:
    removed = article_id or await make_article(db, SEED.primary_project, title="removed record")
    kept = kept_article_id or await make_article(db, SEED.primary_project, title="kept record")
    row = ArticleDuplicateVerdict(
        project_id=SEED.primary_project,
        article_id=removed,
        kept_article_id=kept,
        verdict=verdict,
        basis=basis,
        decided_by=SEED.primary_profile,
    )
    db.add(row)
    await db.flush()
    return row


# --- Posture -----------------------------------------------------------------


@pytest.mark.parametrize("table", SCREENING)
@pytest.mark.parametrize("role", ["anon", "authenticated"])
@pytest.mark.parametrize("privilege", ["SELECT", "INSERT", "UPDATE", "DELETE"])
async def test_screening_tables_are_deny_all(
    db_session: AsyncSession, table: str, role: str, privilege: str
) -> None:
    assert await _privilege(db_session, role, table, privilege) is False, (
        f"{role} holds {privilege} on {table}"
    )


@pytest.mark.parametrize("table", SYNC)
@pytest.mark.parametrize("role", ["anon", "authenticated"])
@pytest.mark.parametrize("privilege", ["INSERT", "UPDATE", "DELETE"])
async def test_sync_tables_refuse_client_writes(
    db_session: AsyncSession, table: str, role: str, privilege: str
) -> None:
    assert await _privilege(db_session, role, table, privilege) is False, (
        f"{role} holds {privilege} on {table}"
    )


@pytest.mark.parametrize("table", SYNC)
async def test_sync_tables_keep_member_select(db_session: AsyncSession, table: str) -> None:
    assert await _privilege(db_session, "authenticated", table, "SELECT") is True


@pytest.mark.parametrize("table", SCREENING)
async def test_screening_read_as_authenticated_is_permission_denied(
    db_session: AsyncSession, table: str
) -> None:
    refused = await _as_manager(db_session, f"SELECT count(*) FROM public.{table}")
    assert isinstance(refused, str) and "permission denied" in refused, refused

    visible = await _as_manager(
        db_session,
        "SELECT count(*) FROM public.articles WHERE project_id = :pid",
        {"pid": str(SEED.primary_project)},
    )
    assert isinstance(visible, int) and visible >= 1, visible


async def test_deny_all_policy_hides_rows_even_with_grant(db_session: AsyncSession) -> None:
    await _assignment(db_session)
    await db_session.commit()
    owner_count = (
        await db_session.execute(text("SELECT count(*) FROM public.screening_assignments"))
    ).scalar_one()
    assert owner_count >= 1, "the backend's own role sees the row it inserted"

    hidden = await _as_manager(
        db_session,
        "SELECT count(*) FROM public.screening_assignments",
        regrant_select_on="screening_assignments",
    )
    assert hidden == 0


# --- Append-only -------------------------------------------------------------


@pytest.mark.parametrize(
    "table",
    [
        "screening_decisions",
        "screening_arbitrations",
        "screening_policies",
        "article_duplicate_verdicts",
    ],
)
@pytest.mark.parametrize("op", ["update", "delete"])
async def test_append_only_trigger_refuses_non_owner(
    db_session: AsyncSession, table: str, op: str
) -> None:
    assignment = await _assignment(db_session)
    row: ScreeningDecision | ScreeningArbitration | ScreeningPolicy | ArticleDuplicateVerdict
    if table == "screening_decisions":
        row = await _decision(db_session, assignment.id)
    elif table == "screening_arbitrations":
        row = await _arbitration(db_session, assignment.id)
    elif table == "screening_policies":
        row = await _policy(db_session)
    else:
        row = await _verdict(db_session)
    await db_session.commit()
    column = {"article_duplicate_verdicts": "basis", "screening_policies": "decides"}.get(
        table, "rationale"
    )
    sql = (
        f"UPDATE public.{table} SET {column} = 'x' WHERE id = :id"
        if op == "update"
        else f"DELETE FROM public.{table} WHERE id = :id"
    )
    try:
        # The CI stub's service_role may lack the privilege; grant it inside the
        # rolled-back transaction so the trigger, not the ACL, is what refuses.
        await db_session.execute(text(f"GRANT UPDATE, DELETE ON public.{table} TO service_role"))
        await db_session.execute(text("SET LOCAL ROLE service_role"))
        with pytest.raises(DBAPIError, match="append-only table"):
            await db_session.execute(text(sql), {"id": str(row.id)})
    finally:
        await db_session.rollback()


# --- CHECKs and uniqueness -----------------------------------------------------


@pytest.mark.parametrize("model", ["decision", "arbitration"])
async def test_exclusion_reason_only_on_exclude(db_session: AsyncSession, model: str) -> None:
    assignment = await _assignment(db_session)
    write = _decision if model == "decision" else _arbitration
    table = "screening_decisions" if model == "decision" else "screening_arbitrations"

    with pytest.raises(IntegrityError, match=f"ck_{table}_reason_on_exclude"):
        async with db_session.begin_nested():
            await write(db_session, assignment.id, "include", "Wrong population")

    with_reason = await write(db_session, assignment.id, "exclude", "Wrong population")
    without_reason = await write(db_session, assignment.id, "exclude", None)
    assert with_reason.id != without_reason.id


async def test_decision_value_is_checked(db_session: AsyncSession) -> None:
    assignment = await _assignment(db_session)
    with pytest.raises(IntegrityError, match="ck_screening_decisions_decision"):
        async with db_session.begin_nested():
            await _decision(db_session, assignment.id, "skip")


async def test_full_text_and_not_retrieved_are_accepted(db_session: AsyncSession) -> None:
    ta = await _assignment(db_session)
    full_text = ScreeningAssignment(
        project_id=ta.project_id,
        article_id=ta.article_id,
        phase="full_text",
        enrolled_by=SEED.primary_profile,
    )
    db_session.add(full_text)
    await db_session.flush()
    await _decision(db_session, full_text.id, "not_retrieved")
    await _arbitration(db_session, ta.id, "not_retrieved")

    with pytest.raises(IntegrityError, match="ck_screening_assignments_phase"):
        async with db_session.begin_nested():
            db_session.add(
                ScreeningAssignment(
                    project_id=ta.project_id, article_id=ta.article_id, phase="other"
                )
            )
            await db_session.flush()


async def test_one_assignment_per_article_and_phase(db_session: AsyncSession) -> None:
    first = await _assignment(db_session)
    assert first.phase == "title_abstract"
    with pytest.raises(IntegrityError, match="uq_screening_assignments_article_phase"):
        async with db_session.begin_nested():
            db_session.add(
                ScreeningAssignment(project_id=first.project_id, article_id=first.article_id)
            )
            await db_session.flush()


# --- Timestamps ------------------------------------------------------------------


@pytest.mark.parametrize(
    ("table", "column", "expected"),
    [
        ("screening_decisions", "created_at", "clock_timestamp()"),
        ("screening_arbitrations", "created_at", "clock_timestamp()"),
        ("screening_assignments", "enrolled_at", "now()"),
    ],
    ids=["decision-created", "arbitration-created", "enrolled-shares-transaction-time"],
)
async def test_timestamp_defaults(
    db_session: AsyncSession, table: str, column: str, expected: str
) -> None:
    """The current row is the latest by ``created_at``, so a decision and a ruling are stamped by
    the clock at INSERT; an enroll's rows share one transaction time (spec §5)."""
    default = (
        await db_session.execute(
            text(
                "SELECT column_default FROM information_schema.columns "
                "WHERE table_schema = 'public' AND table_name = :t AND column_name = :c"
            ),
            {"t": table, "c": column},
        )
    ).scalar_one()
    assert default == expected


# --- Foreign keys ----------------------------------------------------------------


async def _count_for(db: AsyncSession, table: str, column: str, value: UUID) -> int:
    return int(
        (
            await db.execute(
                text(f"SELECT count(*) FROM public.{table} WHERE {column} = :v"),
                {"v": str(value)},
            )
        ).scalar_one()
    )


async def test_manager_deleting_an_enrolled_article_cascades_screening_rows(
    db_session: AsyncSession,
) -> None:
    assignment = await _assignment(db_session)
    first = await _decision(db_session, assignment.id)
    await _decision(db_session, assignment.id, "exclude", "Wrong population")
    await _arbitration(db_session, assignment.id, selected_decision_id=first.id)
    await db_session.commit()
    try:
        await db_session.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(SEED.primary_profile), "role": "authenticated"})},
        )
        await db_session.execute(text("SET LOCAL ROLE authenticated"))
        deleted = await db_session.execute(
            text("DELETE FROM public.articles WHERE id = :aid"),
            {"aid": str(assignment.article_id)},
        )
        assert deleted.rowcount == 1
        await db_session.execute(text("RESET ROLE"))
        assert await _count_for(db_session, "screening_assignments", "id", assignment.id) == 0
        for table in ("screening_decisions", "screening_arbitrations"):
            assert await _count_for(db_session, table, "assignment_id", assignment.id) == 0
        await db_session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    finally:
        await db_session.rollback()


async def test_selected_decision_must_belong_to_the_same_assignment(
    db_session: AsyncSession,
) -> None:
    a1 = await _assignment(db_session)
    a2 = await _assignment(db_session)
    d1 = await _decision(db_session, a1.id)
    d2 = await _decision(db_session, a2.id)
    await db_session.execute(
        text("SET CONSTRAINTS fk_screening_arbitrations_selected_decision_match IMMEDIATE")
    )

    with pytest.raises(IntegrityError, match="fk_screening_arbitrations_selected_decision_match"):
        async with db_session.begin_nested():
            await _arbitration(db_session, a1.id, selected_decision_id=d2.id)

    ruling = await _arbitration(db_session, a1.id, selected_decision_id=d1.id)
    assert ruling.selected_decision_id == d1.id


async def test_every_foreign_key_leads_an_index(db_session: AsyncSession) -> None:
    unindexed = (
        (
            await db_session.execute(
                text(
                    "SELECT c.conname FROM pg_constraint c WHERE c.contype = 'f' "
                    "AND c.conrelid IN ('public.screening_assignments'::regclass, "
                    "'public.screening_decisions'::regclass, "
                    "'public.screening_arbitrations'::regclass, "
                    "'public.screening_policies'::regclass, "
                    "'public.screening_orders'::regclass, "
                    "'public.screening_ai_runs'::regclass, "
                    "'public.screening_ai_consents'::regclass, "
                    "'public.screening_ai_views'::regclass, "
                    "'public.article_duplicate_verdicts'::regclass, "
                    "'public.article_duplicate_pairs'::regclass, "
                    "'public.article_duplicate_checks'::regclass) "
                    "AND NOT EXISTS (SELECT 1 FROM pg_index i WHERE i.indrelid = c.conrelid "
                    "AND (string_to_array(i.indkey::text, ' ')::int2[])"
                    "[1:cardinality(c.conkey)] = c.conkey)"
                )
            )
        )
        .scalars()
        .all()
    )
    assert unindexed == []


# --- Who decides and withdrawn answers (migration 0111) ------------------------


@pytest.mark.parametrize(
    ("phase", "decides", "constraint"),
    [
        ("other", "one_person", "phase"),
        ("full_text", "ai_only", "decides"),
        ("title_abstract", "none", "none_is_full_text"),
    ],
)
async def test_policy_checks(
    db_session: AsyncSession, phase: str, decides: str, constraint: str
) -> None:
    with pytest.raises(IntegrityError, match=f"ck_screening_policies_{constraint}"):
        async with db_session.begin_nested():
            await _policy(db_session, phase, decides)


async def test_full_text_may_be_none_and_each_choice_has_its_own_time(
    db_session: AsyncSession,
) -> None:
    first = await _policy(db_session, "full_text", "none")
    second = await _policy(db_session, "full_text", "two_people")
    await db_session.refresh(first)
    await db_session.refresh(second)
    assert first.created_at < second.created_at


async def test_withdrawn_is_not_a_ruling(db_session: AsyncSession) -> None:
    assignment = await _assignment(db_session)
    with pytest.raises(IntegrityError, match="ck_screening_arbitrations_decision"):
        async with db_session.begin_nested():
            await _arbitration(db_session, assignment.id, "withdrawn")


@pytest.mark.parametrize(("decision", "names_one"), [("withdrawn", False), ("include", True)])
async def test_only_a_withdrawn_row_names_a_decision_and_it_must(
    db_session: AsyncSession, decision: str, names_one: bool
) -> None:
    assignment = await _assignment(db_session)
    first = await _decision(db_session, assignment.id)
    with pytest.raises(IntegrityError, match="ck_screening_decisions_withdrawn_names_one"):
        async with db_session.begin_nested():
            await _withdrawal(db_session, assignment.id, first.id if names_one else None, decision)


async def test_a_decision_is_withdrawn_once(db_session: AsyncSession) -> None:
    assignment = await _assignment(db_session)
    first = await _decision(db_session, assignment.id)
    await _withdrawal(db_session, assignment.id, first.id)
    with pytest.raises(IntegrityError, match="uq_screening_decisions_withdraws"):
        async with db_session.begin_nested():
            await _withdrawal(db_session, assignment.id, first.id)


async def test_a_withdrawal_stays_in_its_assignment(db_session: AsyncSession) -> None:
    a1 = await _assignment(db_session)
    a2 = await _assignment(db_session)
    other = await _decision(db_session, a2.id)
    await db_session.execute(
        text("SET CONSTRAINTS fk_screening_decisions_withdraws_match IMMEDIATE")
    )
    with pytest.raises(IntegrityError, match="fk_screening_decisions_withdraws_match"):
        async with db_session.begin_nested():
            await _withdrawal(db_session, a1.id, other.id)


async def test_deleting_an_article_with_a_withdrawn_answer_cascades(
    db_session: AsyncSession,
) -> None:
    assignment = await _assignment(db_session)
    first = await _decision(db_session, assignment.id)
    await _withdrawal(db_session, assignment.id, first.id)
    await db_session.execute(
        text("DELETE FROM public.articles WHERE id = :id"), {"id": str(assignment.article_id)}
    )
    await db_session.execute(text("SET CONSTRAINTS ALL IMMEDIATE"))
    assert await _count_for(db_session, "screening_decisions", "assignment_id", assignment.id) == 0


# --- Entry by itself (migration 0114) --------------------------------------------

ENTRY_FUNCTIONS = ["enter_title_abstract()", "enter_full_text()"]
_INSERT_ARTICLE = "INSERT INTO public.articles (id, project_id, title) VALUES (:id, :pid, 'Entry')"
_SAVE_ARTICLE = "UPDATE public.articles SET title = 'Edited', project_id = :pid WHERE id = :id"
_UPSERT_ARTICLE = (
    f"{_INSERT_ARTICLE} ON CONFLICT (id) DO UPDATE "
    "SET title = EXCLUDED.title, project_id = EXCLUDED.project_id"
)


async def _as_user(db: AsyncSession, user_id: UUID, *writes: str, **params: Any) -> None:
    """Run ``writes`` as PostgREST does: under ``authenticated``, with the user's JWT claims."""
    await db.execute(
        text("SELECT set_config('request.jwt.claims', :claims, true)"),
        {"claims": json.dumps({"sub": str(user_id), "role": "authenticated"})},
    )
    await db.execute(text("SET LOCAL ROLE authenticated"))
    for sql in writes:
        await db.execute(text(sql), params)
    await db.execute(text("RESET ROLE"))


async def _phases(db: AsyncSession, article_id: UUID) -> list[str]:
    """The phase of every assignment the article has, in any project."""
    found = select(ScreeningAssignment.phase).where(ScreeningAssignment.article_id == article_id)
    return sorted((await db.execute(found)).scalars())


@pytest.mark.parametrize("function", ENTRY_FUNCTIONS)
@pytest.mark.parametrize("role", ["public", "anon", "authenticated"])
async def test_no_client_role_executes_the_entry_functions(
    db_session: AsyncSession, role: str, function: str
) -> None:
    held = await db_session.execute(
        text("SELECT has_function_privilege(:role, :function, 'EXECUTE')"),
        {"role": role, "function": f"public.{function}"},
    )
    assert held.scalar_one() is False


async def test_an_orm_insert_enters_title_abstract(db_session: AsyncSession) -> None:
    article = await make_screening_article(db_session, SEED.primary_project)
    assert await _phases(db_session, article) == ["title_abstract"]


@pytest.mark.parametrize(
    "writes",
    [
        [_INSERT_ARTICLE],
        [_INSERT_ARTICLE, _SAVE_ARTICLE],
        [_UPSERT_ARTICLE],
        [_UPSERT_ARTICLE, _UPSERT_ARTICLE],
    ],
    ids=["insert", "edit", "upsert", "upsert-again"],
)
async def test_a_members_own_write_leaves_one_assignment(
    db_session: AsyncSession, writes: list[str]
) -> None:
    article = uuid4()
    await _as_user(db_session, SEED.primary_profile, *writes, id=article, pid=SEED.primary_project)
    assert await _phases(db_session, article) == ["title_abstract"]


async def test_an_insert_by_a_non_member_is_refused_and_enters_nothing(
    db_session: AsyncSession,
) -> None:
    stranger = await add_member(db_session, await make_project(db_session), "manager")
    article = uuid4()
    with pytest.raises(DBAPIError, match="row-level security"):
        async with db_session.begin_nested():
            await _as_user(
                db_session, stranger, _INSERT_ARTICLE, id=article, pid=SEED.primary_project
            )
    assert await _phases(db_session, article) == []


async def test_a_moved_article_enters_the_new_project_and_finds_its_answers_back_home(
    db_session: AsyncSession,
) -> None:
    db = db_session
    home, away = await make_project(db), await make_project(db)
    article = await make_screening_article(db, home)

    async def live(project_id: UUID) -> dict[UUID, list[UUID]]:
        """assignment id -> the answers that count, of the project's live records."""
        policy = await load_policy(db, project_id)
        states = await assignment_states(
            db, project_id=project_id, phase="title_abstract", policy=policy
        )
        return {a: [d.id for d in s.decisions] for a, s in states.items()}

    [assignment] = await live(home)
    answer = await _decision(db, assignment)

    await move_article(db, article, away)
    [entered] = await live(away)
    assert (await live(home), await live(away)) == ({}, {entered: []})
    assert entered != assignment

    await move_article(db, article, home)
    assert (await live(home), await live(away)) == ({assignment: [answer.id]}, {})


@pytest.mark.parametrize(
    ("decision", "entered"), [("include", 1), ("maybe", 1), ("exclude", 0), ("not_retrieved", 0)]
)
@pytest.mark.parametrize("write", [_decision, _arbitration], ids=["answer", "ruling"])
async def test_a_kept_answer_or_ruling_enters_full_text(
    db_session: AsyncSession, write: Any, decision: str, entered: int
) -> None:
    assignment = await _assignment(db_session)
    for _ in range(2):
        await write(db_session, assignment.id, decision)
    phases = await _phases(db_session, assignment.article_id)
    assert phases == ["full_text"] * entered + ["title_abstract"]


async def test_a_withdrawn_answer_enters_nothing(db_session: AsyncSession) -> None:
    assignment = await _assignment(db_session)
    answer = await _decision(db_session, assignment.id, "exclude")
    await _withdrawal(db_session, assignment.id, answer.id)
    assert await _phases(db_session, assignment.article_id) == ["title_abstract"]


async def test_an_answer_at_full_text_enters_nothing(db_session: AsyncSession) -> None:
    db = db_session
    assignment = await _assignment(db)
    [report] = await enroll_articles(
        db,
        SEED.primary_project,
        [assignment.article_id],
        by=SEED.primary_profile,
        phase="full_text",
    )
    before = await _phases(db, assignment.article_id)
    await _decision(db, report)
    await _arbitration(db, report)
    assert await _phases(db, assignment.article_id) == before == ["full_text", "title_abstract"]


# --- Duplicate verdicts (migration 0095) ---------------------------------------


async def test_duplicate_verdicts_deny_all_and_revoked(db_session: AsyncSession) -> None:
    policy = (
        await db_session.execute(
            text(
                "SELECT count(*) FROM pg_policies WHERE schemaname = 'public' "
                "AND tablename = 'article_duplicate_verdicts' AND policyname = 'deny_all'"
            )
        )
    ).scalar_one()
    assert policy == 1
    for role in ("authenticated", "anon"):
        for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
            assert not await _privilege(db_session, role, "article_duplicate_verdicts", privilege)


@pytest.mark.parametrize(
    "bad",
    [{"verdict": "merged"}, {"basis": "isbn"}, {"same_article": True}],
    ids=["verdict", "basis", "not_self"],
)
async def test_duplicate_verdict_checks(db_session: AsyncSession, bad: dict[str, Any]) -> None:
    same = bad.get("same_article")
    kept = await make_article(db_session, SEED.primary_project, title="kept")
    with pytest.raises(IntegrityError, match="ck_article_duplicate_verdicts_"):
        async with db_session.begin_nested():
            await _verdict(
                db_session,
                verdict=bad.get("verdict", "duplicate"),
                basis=bad.get("basis", "title"),
                article_id=kept,
                kept_article_id=kept if same else None,
            )


async def test_duplicate_verdict_created_at_is_clock_timestamp(db_session: AsyncSession) -> None:
    first = await _verdict(db_session)
    second = await _verdict(db_session)
    await db_session.refresh(first)
    await db_session.refresh(second)
    assert first.created_at != second.created_at


async def test_kept_article_delete_revives_the_removed_record(db_session: AsyncSession) -> None:
    row = await _verdict(db_session)
    await db_session.execute(
        text("DELETE FROM public.articles WHERE id = :id"), {"id": str(row.kept_article_id)}
    )
    assert (
        await _count_for(db_session, "article_duplicate_verdicts", "article_id", row.article_id)
        == 0
    )


async def test_project_delete_cascades_verdicts(db_session: AsyncSession) -> None:
    row = await _verdict(db_session)
    assert await _count_for(db_session, "article_duplicate_verdicts", "id", row.id) == 1
    await delete_project_row(db_session, SEED.primary_project)
    assert await _count_for(db_session, "article_duplicate_verdicts", "id", row.id) == 0


# --- Duplicate rules (migration 0107) ------------------------------------------


def _rule_verdict(removed: UUID, kept: UUID, **values: Any) -> ArticleDuplicateVerdict:
    fields: dict[str, Any] = {
        "verdict": "duplicate",
        "basis": "pmid",
        "rule": "pmid",
        "rule_version": 1,
        "score": 1.0,
    }
    return ArticleDuplicateVerdict(
        project_id=SEED.primary_project,
        article_id=removed,
        kept_article_id=kept,
        **{**fields, **values},
    )


async def _two_articles(db: AsyncSession) -> tuple[UUID, UUID]:
    first = await make_article(db, SEED.primary_project, title="first record")
    second = await make_article(db, SEED.primary_project, title="second record")
    return first, second


async def test_a_rule_is_the_author_of_a_verdict(db_session: AsyncSession) -> None:
    row = _rule_verdict(*await _two_articles(db_session))
    db_session.add(row)
    await db_session.flush()
    await db_session.refresh(row)
    assert (row.decided_by, row.rule, row.rule_version, row.score) == (None, "pmid", 1, 1.0)


@pytest.mark.parametrize(
    ("values", "constraint"),
    [
        ({"decided_by": SEED.primary_profile}, "one_author"),
        ({"rule": None}, "one_author"),
        ({"verdict": "distinct"}, "rule_shape"),
        ({"rule_version": None}, "rule_shape"),
        ({"score": None}, "rule_shape"),
        ({"rule": "doi_only"}, "rule_value"),
    ],
    ids=["both", "neither", "not_duplicate", "no_version", "no_score", "unknown_rule"],
)
async def test_rule_verdict_checks(
    db_session: AsyncSession, values: dict[str, Any], constraint: str
) -> None:
    pair = await _two_articles(db_session)
    with pytest.raises(IntegrityError, match=f"ck_article_duplicate_verdicts_{constraint}"):
        async with db_session.begin_nested():
            db_session.add(_rule_verdict(*pair, **values))
            await db_session.flush()


@pytest.mark.parametrize("table", DEDUP)
async def test_duplicate_engine_tables_are_deny_all(db_session: AsyncSession, table: str) -> None:
    policy = (
        await db_session.execute(
            text(
                "SELECT count(*) FROM pg_policies WHERE schemaname = 'public' "
                "AND tablename = :table AND policyname = 'deny_all'"
            ),
            {"table": table},
        )
    ).scalar_one()
    assert policy == 1
    for role in ("authenticated", "anon"):
        for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
            assert not await _privilege(db_session, role, table, privilege)


def _pair(article_id: UUID, kept: UUID, **values: Any) -> ArticleDuplicatePair:
    fields: dict[str, Any] = {"certain": False, "label": "similar_title", "score": 0.9}
    return ArticleDuplicatePair(
        project_id=SEED.primary_project,
        article_id=article_id,
        kept_article_id=kept,
        **{**fields, **values},
    )


async def test_a_waiting_pair_is_stored_once_in_either_order(db_session: AsyncSession) -> None:
    first, second = await _two_articles(db_session)
    db_session.add(_pair(first, second))
    await db_session.flush()
    with pytest.raises(IntegrityError, match="uq_article_duplicate_pairs_pair"):
        async with db_session.begin_nested():
            db_session.add(_pair(second, first))
            await db_session.flush()


async def test_waiting_pair_checks(db_session: AsyncSession) -> None:
    first, second = await _two_articles(db_session)
    bad = {"label": _pair(first, second, label="isbn"), "not_self": _pair(first, first)}
    for constraint, row in bad.items():
        with pytest.raises(IntegrityError, match=f"ck_article_duplicate_pairs_{constraint}"):
            async with db_session.begin_nested():
                db_session.add(row)
                await db_session.flush()


async def test_one_check_row_per_project_with_a_known_status(db_session: AsyncSession) -> None:
    now = datetime.now(UTC)
    with pytest.raises(IntegrityError, match="ck_article_duplicate_checks_status"):
        async with db_session.begin_nested():
            db_session.add(
                ArticleDuplicateCheck(
                    project_id=SEED.primary_project, status="never", requested_at=now
                )
            )
            await db_session.flush()


async def test_deleting_a_record_or_project_drops_its_waiting_pairs_and_check(
    db_session: AsyncSession,
) -> None:
    first, second = await _two_articles(db_session)
    row = _pair(first, second)
    db_session.add(row)
    db_session.add(
        ArticleDuplicateCheck(
            project_id=SEED.primary_project, status="done", requested_at=datetime.now(UTC)
        )
    )
    await db_session.flush()
    await db_session.execute(
        text("DELETE FROM public.articles WHERE id = :id"), {"id": str(second)}
    )
    assert await _count_for(db_session, "article_duplicate_pairs", "id", row.id) == 0
    await delete_project_row(db_session, SEED.primary_project)
    assert (
        await _count_for(db_session, "article_duplicate_checks", "project_id", SEED.primary_project)
        == 0
    )


# --- One person's order and the mark on the answer (screening_orders) -----------


def _order(**values: Any) -> ScreeningOrder:
    return ScreeningOrder(
        **{"project_id": SEED.primary_project, "person_id": SEED.primary_profile, **values}
    )


def _learned() -> dict[str, Any]:
    now = datetime.now(UTC)
    return {
        "assignment_ids": [uuid4()],
        "learned_at": now,
        "learned_through": now,
        "learned_from": 10,
        "version": 1,
    }


async def test_screening_orders_are_closed_to_the_client_roles(db_session: AsyncSession) -> None:
    posture = await db_session.execute(
        text(
            "SELECT relrowsecurity, (SELECT count(*) FROM pg_policies WHERE schemaname = 'public' "
            "AND tablename = 'screening_orders') FROM pg_class "
            "WHERE oid = 'public.screening_orders'::regclass"
        )
    )
    assert tuple(posture.one()) == (True, 0)
    for role in ("authenticated", "anon"):
        for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
            assert not await _privilege(db_session, role, "screening_orders", privilege)


async def test_an_order_is_stored_whole_or_not_at_all(db_session: AsyncSession) -> None:
    for missing in _learned():
        partial = {name: value for name, value in _learned().items() if name != missing}
        with pytest.raises(IntegrityError, match="ck_screening_orders_learned_together"):
            async with db_session.begin_nested():
                db_session.add(_order(**partial))
                await db_session.flush()
    for name in ("learned_from", "version"):
        with pytest.raises(IntegrityError, match=f"ck_screening_orders_{name}"):
            async with db_session.begin_nested():
                db_session.add(_order(**{**_learned(), name: -1}))
                await db_session.flush()

    asked_only = _order(requested_at=datetime.now(UTC))
    db_session.add(asked_only)
    await db_session.flush()
    await db_session.refresh(asked_only)
    assert asked_only.is_on is True
    for name, value in _learned().items():
        setattr(asked_only, name, value)
    await db_session.flush()


@pytest.mark.parametrize("gone", ["project", "person"])
async def test_an_order_goes_with_its_project_or_person(
    db_session: AsyncSession, gone: str
) -> None:
    project_id = await make_project(db_session)
    person_id = await add_member(db_session, project_id, "reviewer")
    db_session.add(_order(project_id=project_id, person_id=person_id, **_learned()))
    await db_session.flush()

    if gone == "project":
        await delete_project_row(db_session, project_id)
    else:
        await db_session.execute(
            text("DELETE FROM public.profiles WHERE id = :id"), {"id": str(person_id)}
        )
    assert await _count_for(db_session, "screening_orders", "person_id", person_id) == 0


async def test_an_answer_stores_the_version_of_its_list_or_nothing(
    db_session: AsyncSession,
) -> None:
    assignment = await _assignment(db_session)
    not_recorded = await _decision(db_session, assignment.id)
    await db_session.refresh(not_recorded)
    assert not_recorded.sorting_version is None

    with pytest.raises(IntegrityError, match="ck_screening_decisions_sorting_version"):
        async with db_session.begin_nested():
            db_session.add(
                ScreeningDecision(
                    assignment_id=assignment.id,
                    reviewer_id=SEED.primary_profile,
                    decision="include",
                    sorting_version=-1,
                )
            )
            await db_session.flush()
