"""Related-publication tables (migration 0100): constraints, cascades, RLS and privilege probes."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, NamedTuple
from uuid import UUID

import pytest
from sqlalchemy import delete, func, select, text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.article import Article
from app.models.study import Study, StudyOverlapFlag, StudyReport
from tests.integration.conftest import SEED
from tests.integration.helpers.screening_fixtures import make_screening_article
from tests.integration.helpers.shared_fixtures import make_project
from tests.integration.helpers.study_fixtures import add_flag, add_report, add_study

pytestmark = [pytest.mark.asyncio, pytest.mark.integration]

MANAGER = SEED.primary_profile
TABLES = ("studies", "study_reports", "study_overlap_flags")


async def _seeded(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    """A fresh project with two reports (an abstract and its paper)."""
    project_id = await make_project(db)
    abstract = await make_screening_article(db, project_id, title="ACME abstract")
    paper = await make_screening_article(db, project_id, title="ACME paper")
    return project_id, abstract, paper


async def _count(db: AsyncSession, model: type[Any], project_id: UUID) -> int:
    stmt = select(func.count()).select_from(model).where(model.project_id == project_id)
    return int((await db.execute(stmt)).scalar_one())


# ----------------------------- study_reports constraints -----------------------------


async def test_one_live_link_per_article(db_session: AsyncSession) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    first = await add_study(db_session, project_id, "First")
    second = await add_study(db_session, project_id, "Second")
    await add_report(db_session, project_id, first, abstract)
    with pytest.raises(IntegrityError, match="uq_study_reports_live_article"):
        async with db_session.begin_nested():
            await add_report(db_session, project_id, second, abstract)


async def test_a_reversed_link_can_be_made_again_and_both_rows_stay(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, removed=True)
    await add_report(db_session, project_id, study, abstract)
    assert await _count(db_session, StudyReport, project_id) == 2


async def test_one_live_primary_per_study(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, role="primary")
    with pytest.raises(IntegrityError, match="uq_study_reports_live_primary"):
        async with db_session.begin_nested():
            await add_report(db_session, project_id, study, paper, role="primary")


async def test_a_reversed_primary_frees_the_primary_slot(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, role="primary", removed=True)
    await add_report(db_session, project_id, study, paper, role="primary")
    assert await _count(db_session, StudyReport, project_id) == 2


async def test_role_must_be_primary_or_secondary(db_session: AsyncSession) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    with pytest.raises(IntegrityError, match="ck_study_reports_role"):
        async with db_session.begin_nested():
            await add_report(db_session, project_id, study, abstract, role="owner")


@pytest.mark.parametrize("justification", ["", "   ", "x" * 2001])
async def test_justification_must_be_one_to_two_thousand_characters(
    db_session: AsyncSession, justification: str
) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    with pytest.raises(IntegrityError, match="ck_study_reports_justification_len"):
        async with db_session.begin_nested():
            await add_report(db_session, project_id, study, abstract, justification=justification)


@pytest.mark.parametrize("half", ["removed_at", "removed_by"])
async def test_the_removal_columns_travel_together(db_session: AsyncSession, half: str) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    fields = {"removed_at": datetime.now(UTC)} if half == "removed_at" else {"removed_by": MANAGER}
    with pytest.raises(IntegrityError, match="ck_study_reports_removed_pair"):
        async with db_session.begin_nested():
            db_session.add(
                StudyReport(
                    project_id=project_id,
                    study_id=study,
                    article_id=abstract,
                    role="secondary",
                    justification="Same trial",
                    created_by=MANAGER,
                    **fields,
                )
            )
            await db_session.flush()


async def test_a_report_cannot_point_at_another_projects_study(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    other_project = await make_project(db_session)
    with pytest.raises(IntegrityError, match="study_reports_study_id_fkey"):
        async with db_session.begin_nested():
            await add_report(db_session, other_project, study, abstract)


async def test_deleting_the_article_deletes_its_links_and_flags(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    await add_report(db_session, project_id, study, abstract, role="primary")
    await add_report(db_session, project_id, study, paper)
    await add_flag(db_session, project_id, abstract, paper)
    await db_session.execute(delete(Article).where(Article.id == abstract))
    assert await _count(db_session, StudyReport, project_id) == 1
    assert await _count(db_session, StudyOverlapFlag, project_id) == 0
    assert await _count(db_session, Study, project_id) == 1  # the study row is the project's


# ----------------------------- studies and flags constraints -----------------------------


@pytest.mark.parametrize("label", ["", "   ", "x" * 201])
async def test_a_study_label_is_one_to_two_hundred_characters(
    db_session: AsyncSession, label: str
) -> None:
    project_id, _, _ = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_studies_label_len"):
        async with db_session.begin_nested():
            await add_study(db_session, project_id, label)


async def test_a_flag_pair_is_stored_ordered(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    low, high = sorted((abstract, paper))
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_pair_order"):
        async with db_session.begin_nested():
            db_session.add(
                StudyOverlapFlag(
                    project_id=project_id,
                    article_a=high,
                    article_b=low,
                    reason="Shared cohort",
                    status="open",
                    created_by=MANAGER,
                )
            )
            await db_session.flush()


async def test_a_flag_cannot_name_one_article_twice(db_session: AsyncSession) -> None:
    project_id, abstract, _ = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_pair_order"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, abstract, abstract)


async def test_one_flag_per_pair(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    await add_flag(db_session, project_id, abstract, paper)
    with pytest.raises(IntegrityError, match="uq_study_overlap_flags_pair"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, paper, abstract)


@pytest.mark.parametrize("reason", ["", "   ", "x" * 1001])
async def test_a_flag_reason_is_one_to_one_thousand_characters(
    db_session: AsyncSession, reason: str
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_reason_len"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, abstract, paper, reason=reason)


async def test_a_flag_status_is_one_of_three(db_session: AsyncSession) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_status"):
        async with db_session.begin_nested():
            await add_flag(db_session, project_id, abstract, paper, status="merged")


async def test_the_decider_is_set_exactly_when_the_flag_is_decided(
    db_session: AsyncSession,
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    low, high = sorted((abstract, paper))
    with pytest.raises(IntegrityError, match="ck_study_overlap_flags_decided_matches_status"):
        async with db_session.begin_nested():
            db_session.add(
                StudyOverlapFlag(
                    project_id=project_id,
                    article_a=low,
                    article_b=high,
                    reason="Shared cohort",
                    status="open",
                    created_by=MANAGER,
                    decided_by=MANAGER,
                    decided_at=datetime.now(UTC),
                )
            )
            await db_session.flush()
    for status in ("dismissed", "confirmed"):
        await add_flag(db_session, project_id, abstract, paper, status=status)
        await db_session.execute(
            delete(StudyOverlapFlag).where(StudyOverlapFlag.project_id == project_id)
        )


# ----------------------------- RLS and privileges -----------------------------


class Outcome(NamedTuple):
    rows: int
    error: str | None


async def _attempt(
    db: AsyncSession,
    *,
    user_id: UUID,
    sql: str,
    params: dict[str, Any] | None = None,
    role: str = "authenticated",
    regrant: tuple[str, str] | None = None,
) -> Outcome:
    """Run one statement as ``user_id`` under ``role``, then roll back.

    ``regrant=(table, privilege)`` restores one privilege inside the rolled-back
    transaction so the statement reaches the POLICY floor instead of the missing grant.
    """
    await db.commit()
    try:
        if regrant is not None:
            table, privilege = regrant
            await db.execute(text(f"GRANT {privilege} ON public.{table} TO {role}"))
        await db.execute(
            text("SELECT set_config('request.jwt.claims', :claims, true)"),
            {"claims": json.dumps({"sub": str(user_id), "role": role})},
        )
        await db.execute(text(f"SET LOCAL ROLE {role}"))
        result = await db.execute(text(sql), params or {})
        rows = result.scalar_one() if result.returns_rows else result.rowcount
        return Outcome(rows=int(rows), error=None)
    except DBAPIError as exc:
        return Outcome(rows=0, error=str(exc.orig))
    finally:
        await db.rollback()


async def _all_three(db: AsyncSession) -> tuple[UUID, UUID, UUID]:
    project_id, abstract, paper = await _seeded(db)
    study = await add_study(db, project_id)
    await add_report(db, project_id, study, abstract, role="primary")
    await add_flag(db, project_id, abstract, paper)
    return project_id, abstract, paper


@pytest.mark.parametrize("table", TABLES)
async def test_a_member_reads_and_an_outsider_reads_nothing(
    db_session: AsyncSession, table: str
) -> None:
    project_id, _, _ = await _all_three(db_session)
    sql = f"SELECT count(*) FROM public.{table} WHERE project_id = :p"
    params = {"p": str(project_id)}
    member = await _attempt(db_session, user_id=MANAGER, sql=sql, params=params)
    outsider = await _attempt(db_session, user_id=SEED.outsider_profile, sql=sql, params=params)
    assert member == Outcome(rows=1, error=None)
    assert outsider == Outcome(rows=0, error=None)


@pytest.mark.parametrize("table", TABLES)
@pytest.mark.parametrize("verb", ["UPDATE", "DELETE"])
async def test_client_updates_and_deletes_are_denied_by_the_missing_grant(
    db_session: AsyncSession, table: str, verb: str
) -> None:
    await _all_three(db_session)
    sql = (
        f"UPDATE public.{table} SET project_id = project_id"
        if verb == "UPDATE"
        else f"DELETE FROM public.{table}"
    )
    outcome = await _attempt(db_session, user_id=MANAGER, sql=sql)
    assert outcome.error is not None and "permission denied" in outcome.error, outcome


@pytest.mark.parametrize(
    ("table", "columns", "values"),
    [
        ("studies", "(project_id, label, created_by)", "(:p, 'forged', :u)"),
        (
            "study_reports",
            "(project_id, study_id, article_id, role, justification, created_by)",
            "(:p, :s, :a, 'primary', 'forged', :u)",
        ),
        (
            "study_overlap_flags",
            "(project_id, article_a, article_b, reason, status, created_by)",
            "(:p, :a, :b, 'forged', 'open', :u)",
        ),
    ],
)
async def test_client_inserts_are_denied_by_grant_and_by_the_policy_floor(
    db_session: AsyncSession, table: str, columns: str, values: str
) -> None:
    project_id, abstract, paper = await _seeded(db_session)
    study = await add_study(db_session, project_id)
    low, high = sorted((abstract, paper))
    sql = f"INSERT INTO public.{table} {columns} VALUES {values}"
    params = {
        "p": str(project_id),
        "s": str(study),
        "a": str(low if table == "study_overlap_flags" else abstract),
        "b": str(high),
        "u": str(MANAGER),
    }
    no_grant = await _attempt(db_session, user_id=MANAGER, sql=sql, params=params)
    assert no_grant.error is not None and "permission denied" in no_grant.error, no_grant
    floor = await _attempt(
        db_session,
        user_id=MANAGER,
        sql=sql,
        params=params,
        regrant=(table, "INSERT"),
    )
    assert floor.error is not None and "row-level security" in floor.error, floor


@pytest.mark.parametrize("table", TABLES)
async def test_anon_holds_no_privilege(db_session: AsyncSession, table: str) -> None:
    for privilege in ("SELECT", "INSERT", "UPDATE", "DELETE"):
        granted = (
            await db_session.execute(
                text("SELECT has_table_privilege('anon', :t, :p)"),
                {"t": f"public.{table}", "p": privilege},
            )
        ).scalar_one()
        assert granted is False, f"anon holds {privilege} on {table}"
    outcome = await _attempt(
        db_session, user_id=MANAGER, sql=f"SELECT count(*) FROM public.{table}", role="anon"
    )
    assert outcome.error is not None and "permission denied" in outcome.error, outcome
