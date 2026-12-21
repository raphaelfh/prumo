"""Migration 0101: two nullable columns on extraction_fields, nothing else changes."""

from __future__ import annotations

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.schemas.analysis_roles import ANALYSIS_ROLES
from tests.integration.conftest import SEED

pytestmark = pytest.mark.asyncio

_SET_ROLE = text("update public.extraction_fields set analysis_role=:v where id=:i")
_SET_MEASURE = text("update public.extraction_fields set measure=:v where id=:i")


async def test_columns_exist_as_nullable_text(db_session: AsyncSession) -> None:
    rows = await db_session.execute(
        text(
            "select column_name, data_type, is_nullable, column_default "
            "from information_schema.columns where table_schema='public' "
            "and table_name='extraction_fields' and column_name in ('analysis_role','measure')"
        )
    )
    assert {r[0]: (r[1], r[2], r[3]) for r in rows} == {
        "analysis_role": ("text", "YES", None),
        "measure": ("text", "YES", None),
    }


async def test_check_names_follow_the_naming_convention(db_session: AsyncSession) -> None:
    names = set(
        await db_session.scalars(
            text(
                "select conname from pg_constraint "
                "where conrelid='public.extraction_fields'::regclass and contype='c' "
                "and (conname like '%analysis_role%' or conname like '%measure%')"
            )
        )
    )
    assert names == {
        "ck_extraction_fields_analysis_role_enum",
        "ck_extraction_fields_measure_len",
    }


async def test_existing_rows_stay_null(db_session: AsyncSession) -> None:
    mapped = await db_session.scalar(
        text(
            "select count(*) from public.extraction_fields "
            "where analysis_role is not null or measure is not null"
        )
    )
    assert mapped == 0


async def test_role_check_accepts_every_role_and_rejects_unknown(
    db_session: AsyncSession,
) -> None:
    for role in ANALYSIS_ROLES:
        await db_session.execute(_SET_ROLE, {"v": role, "i": SEED.primary_field})
    await db_session.execute(_SET_ROLE, {"v": None, "i": SEED.primary_field})
    with pytest.raises(IntegrityError):
        async with db_session.begin_nested():
            await db_session.execute(_SET_ROLE, {"v": "pooled", "i": SEED.primary_field})


async def test_measure_check_rejects_empty_and_overlong(db_session: AsyncSession) -> None:
    await db_session.execute(_SET_MEASURE, {"v": "x" * 80, "i": SEED.primary_field})
    for bad in ("", "x" * 81):
        with pytest.raises(IntegrityError):
            async with db_session.begin_nested():
                await db_session.execute(_SET_MEASURE, {"v": bad, "i": SEED.primary_field})


async def test_rls_on_extraction_fields_is_unchanged(db_session: AsyncSession) -> None:
    rls = await db_session.scalar(
        text("select relrowsecurity from pg_class where oid='public.extraction_fields'::regclass")
    )
    assert rls is True
