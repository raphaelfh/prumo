"""Integration test: alembic migrations are reversible end-to-end.

Drives ``alembic downgrade <parent> → upgrade head`` to verify that every
DDL migration on top of the squash baseline round-trips without leaving the
schema in a different state than where it started.

The round-trips run against an ephemeral database
(``prumo_migration_test_<pid>``) created per test session on the same
Postgres server — never against the shared dev database. Replaying the chain drops and re-adds columns, and
every dropped column leaves a permanent ``pg_attribute`` tombstone that
counts toward Postgres's 1600-column table limit until the table is
recreated (VACUUM FULL does not clear them), so repeated runs against the
dev DB eventually die with ``TooManyColumnsError``; the downgrades also
destroy real data in the columns they drop. The scratch DB is built exactly
like CI builds its test database: ``supabase_stub.sql`` onto a fresh
database, then ``alembic upgrade head``.
"""

import asyncio
import json
import os
import re
import subprocess
from collections.abc import AsyncGenerator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import NamedTuple
from uuid import UUID, uuid4

import asyncpg
import pytest
import pytest_asyncio
from sqlalchemy import TextClause, text
from sqlalchemy.engine import make_url
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings

# Repo root is two levels up from this file; alembic must run with cwd=backend/
_BACKEND_DIR = Path(__file__).resolve().parents[2]

# Same stub CI applies to its scratch postgres before `alembic upgrade head`:
# auth schema + auth.uid()/auth.role() GUC readers (baseline RLS policies
# reference them at CREATE POLICY time), Supabase roles, storage.objects.
_STUB_SQL = Path(__file__).with_name("supabase_stub.sql")

# Unique per pytest process. A fixed name was NOT safe: the local Postgres is
# one server shared by every worktree/session, so a second run's setup
# `DROP DATABASE ... WITH (FORCE)` deleted this run's scratch DB mid-flight —
# surfacing as InvalidCatalogNameError here, or ConnectionDoesNotExistError in
# whichever test held a connection when FORCE terminated it. Both were read as
# "the suite is flaky" across two sessions on 2026-08-23. The previous comment
# rested on "concurrent pytest sessions are already forbidden for this suite";
# nothing enforces that, and parallel agent worktrees violate it routinely.
# This removes the scratch-DB hazard ONLY — cross-session advisory-lock
# contention elsewhere in the suite is unchanged, so concurrent full runs are
# still not endorsed.
_SCRATCH_DB_PREFIX = "prumo_migration_test_"
_SCRATCH_DB_NAME = f"{_SCRATCH_DB_PREFIX}{os.getpid()}"
# Databases from the old fixed-name scheme are deliberately NOT matched by the
# sweep below: a peer session still running the old code owns that exact name.
_STALE_SCRATCH_RE = re.compile(rf"^{_SCRATCH_DB_PREFIX}(\d+)$")


def _pid_is_alive(pid: int) -> bool:
    """True if a process with this pid exists (signal 0 probes, never kills)."""
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        # Alive, owned by another user.
        return True
    return True


async def _drop_stale_scratch_dbs(admin: asyncpg.Connection) -> None:
    """Reclaim scratch DBs leaked by hard-killed runs.

    Per-pid naming means a crashed run no longer has its database reclaimed by
    the next run's DROP, so sweep them here. Only databases whose embedded pid
    is gone are dropped, which is what keeps a concurrently-running session's
    scratch DB untouched — the exact failure this naming scheme fixes.
    """
    rows = await admin.fetch(
        "SELECT datname FROM pg_database WHERE datname LIKE $1",
        f"{_SCRATCH_DB_PREFIX}%",
    )
    for row in rows:
        datname = row["datname"]
        match = _STALE_SCRATCH_RE.match(datname)
        if match is None or _pid_is_alive(int(match.group(1))):
            continue
        # datname is regex-validated above, so it is safe to interpolate.
        try:
            await admin.execute(f"DROP DATABASE IF EXISTS {datname} WITH (FORCE)")
        except asyncpg.exceptions.InvalidCatalogNameError:
            # Two sessions can sweep the same orphan at once: IF EXISTS is not
            # atomic against a concurrent drop, so the loser sees "database
            # does not exist". Someone reclaimed it; that is the goal.
            continue


def _run_alembic(*args: str, database_url: str) -> str:
    """Run ``uv run alembic <args>`` from backend/ against ``database_url``.

    Overrides BOTH URL env vars: alembic's env.py prefers DIRECT_DATABASE_URL
    over DATABASE_URL, and OS env beats backend/.env in pydantic-settings —
    overriding only one would leak the round-trip onto the dev database.
    """
    env = {**os.environ, "DATABASE_URL": database_url, "DIRECT_DATABASE_URL": database_url}
    proc = subprocess.run(
        ["uv", "run", "alembic", *args],
        cwd=str(_BACKEND_DIR),
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    if proc.returncode != 0:
        raise RuntimeError(
            f"alembic {' '.join(args)} failed:\nstdout: {proc.stdout}\nstderr: {proc.stderr}"
        )
    return proc.stdout


@pytest_asyncio.fixture(scope="session", loop_scope="session")
async def migration_db_url() -> AsyncGenerator[str, None]:
    """Ephemeral scratch database the round-trips run against; yields its URL.

    DROP/CREATE DATABASE cannot run inside a transaction, so a raw asyncpg
    connection (autocommit outside explicit transactions) drives the admin
    statements; ``WITH (FORCE)`` kicks any connection a crashed prior run
    leaked. The multi-statement stub file goes through asyncpg's simple-query
    protocol (no-args ``execute``), which allows several statements per call.
    """
    admin_dsn = make_url(str(settings.DATABASE_URL)).render_as_string(hide_password=False)
    scratch_dsn = (
        make_url(admin_dsn).set(database=_SCRATCH_DB_NAME).render_as_string(hide_password=False)
    )

    admin = await asyncpg.connect(dsn=admin_dsn)
    try:
        await _drop_stale_scratch_dbs(admin)
        await admin.execute(f"DROP DATABASE IF EXISTS {_SCRATCH_DB_NAME} WITH (FORCE)")
        await admin.execute(f"CREATE DATABASE {_SCRATCH_DB_NAME}")
    finally:
        await admin.close()

    scratch = await asyncpg.connect(dsn=scratch_dsn)
    try:
        await scratch.execute(_STUB_SQL.read_text())
    finally:
        await scratch.close()

    _run_alembic("upgrade", "head", database_url=scratch_dsn)
    yield scratch_dsn

    admin = await asyncpg.connect(dsn=admin_dsn)
    try:
        await admin.execute(f"DROP DATABASE IF EXISTS {_SCRATCH_DB_NAME} WITH (FORCE)")
    finally:
        await admin.close()


@pytest_asyncio.fixture
async def migration_session(migration_db_url: str) -> AsyncGenerator[AsyncSession, None]:
    """Session bound to the scratch DB, for the schema-state assertions.

    Fresh NullPool engine per test, disposed before teardown, so no pooled
    connection outlives the test and blocks the session-end DROP DATABASE.
    The tests run in random order on one database: each leaves the revision it found.
    """
    url = make_url(migration_db_url).set(drivername="postgresql+asyncpg")
    # Same sslmode -> ssl rename Settings.async_database_url applies: the
    # asyncpg driver rejects libpq's sslmode as a connect() kwarg.
    query = dict(url.query)
    if "sslmode" in query and "ssl" not in query:
        query["ssl"] = query.pop("sslmode")
    engine = create_async_engine(url.set(query=query), echo=False, poolclass=NullPool)
    sessionmaker = async_sessionmaker(engine, class_=AsyncSession, expire_on_commit=False)
    revision = text("SELECT version_num FROM public.alembic_version")
    try:
        async with sessionmaker() as session:
            found = await session.scalar(revision)
            await session.rollback()
            yield session
        async with sessionmaker() as session:
            assert await session.scalar(revision) == found, "the test left another revision"
    finally:
        await engine.dispose()


@pytest.mark.asyncio
async def test_migration_0002_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Downgrade one revision then upgrade to head; assert the dropped
    objects are restored mid-trip and re-removed by the time we're back
    at head.

    This exercises both branches of ``0002_drop_extracted_values.upgrade``
    and ``downgrade``, which protects against silent schema drift between
    fresh ``alembic upgrade head`` runs (used in CI) and the one we
    captured in ``baseline_v1.sql``.
    """
    pre = (
        await migration_session.execute(
            text(
                "SELECT 1 FROM information_schema.tables "
                "WHERE table_schema='public' AND table_name='extracted_values'"
            )
        )
    ).scalar()
    assert pre is None, "extracted_values must be absent at HEAD"

    _run_alembic("downgrade", "0001_baseline_v1", database_url=migration_db_url)
    try:
        # Below 0002 the legacy table + enum should exist again.
        await migration_session.commit()
        post_down = (
            await migration_session.execute(
                text(
                    "SELECT 1 FROM information_schema.tables "
                    "WHERE table_schema='public' AND table_name='extracted_values'"
                )
            )
        ).scalar()
        assert post_down == 1, "extracted_values must be restored by downgrade"

        enum_row = (
            await migration_session.execute(
                text("SELECT 1 FROM pg_type WHERE typname = 'extraction_source'")
            )
        ).scalar()
        assert enum_row == 1, "extraction_source enum must be restored by downgrade"
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    after = (
        await migration_session.execute(
            text(
                "SELECT 1 FROM information_schema.tables "
                "WHERE table_schema='public' AND table_name='extracted_values'"
            )
        )
    ).scalar()
    assert after is None, "extracted_values must be re-dropped after upgrade head"

    enum_after = (
        await migration_session.execute(
            text("SELECT 1 FROM pg_type WHERE typname = 'extraction_source'")
        )
    ).scalar()
    assert enum_after is None, "extraction_source enum must be re-dropped"


_COL_PRESENT = text(
    "SELECT 1 FROM information_schema.columns "
    "WHERE table_schema='public' AND table_name='extraction_instances' "
    "AND column_name='status'"
)
_ENUM_PRESENT = text("SELECT 1 FROM pg_type WHERE typname = 'extraction_instance_status'")


@pytest.mark.asyncio
async def test_migration_0030_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0030_drop_instance_status`` removes ``extraction_instances.status`` and
    its enum at head; downgrading below 0030 (to its parent ``0029``) restores
    the schema (column + enum, not the data); ``upgrade head`` re-removes both.
    Downgrades to the explicit parent revision (not ``-1``) so the test stays
    correct as later migrations stack on top. Guards against drift between a
    fresh ``alembic upgrade head`` and ``baseline_v1.sql`` (which still ships the
    legacy column)."""
    assert (await migration_session.execute(_COL_PRESENT)).scalar() is None, (
        "extraction_instances.status must be absent at HEAD"
    )
    assert (await migration_session.execute(_ENUM_PRESENT)).scalar() is None, (
        "extraction_instance_status enum must be absent at HEAD"
    )

    _run_alembic("downgrade", "0029_reviewer_ready_flag", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (await migration_session.execute(_COL_PRESENT)).scalar() == 1, (
            "downgrade must restore the status column"
        )
        assert (await migration_session.execute(_ENUM_PRESENT)).scalar() == 1, (
            "downgrade must recreate the extraction_instance_status enum"
        )
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert (await migration_session.execute(_COL_PRESENT)).scalar() is None, (
        "upgrade head must re-drop the status column"
    )
    assert (await migration_session.execute(_ENUM_PRESENT)).scalar() is None, (
        "upgrade head must re-drop the extraction_instance_status enum"
    )


# Identify the manual_override CHECK by its CONTENT (it references the
# 'manual_override' mode), not its name: SQLAlchemy's naming convention
# prefixes the declared name to ``ck_extraction_consensus_decisions_*``, and we
# don't want the test coupled to that. The sibling select_existing CHECK does
# not mention 'manual_override', so this match is unambiguous in both states.
_OVERRIDE_CHECK_DEF = text(
    "SELECT pg_get_constraintdef(c.oid) "
    "FROM pg_constraint c "
    "JOIN pg_class t ON t.oid = c.conrelid "
    "JOIN pg_namespace n ON n.oid = t.relnamespace "
    "WHERE t.relname = 'extraction_consensus_decisions' "
    "AND n.nspname = 'public' "
    "AND c.contype = 'c' "
    "AND pg_get_constraintdef(c.oid) LIKE '%manual_override%'"
)


@pytest.mark.asyncio
async def test_migration_0032_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0032_optional_rationale`` relaxes the CHECK ``manual_override_complete``
    to require only ``value`` (rationale optional). At head the constraint no
    longer mentions ``rationale``; downgrading to the explicit parent ``0031``
    restores the stricter expression; ``upgrade head`` relaxes it again.
    Downgrades to the explicit parent (not ``-1``) so the test stays correct as
    later migrations stack on top."""
    def_at_head = (await migration_session.execute(_OVERRIDE_CHECK_DEF)).scalar()
    assert def_at_head is not None and "rationale" not in def_at_head, (
        f"manual_override_complete must not require rationale at HEAD, got: {def_at_head}"
    )

    _run_alembic("downgrade", "0031_unique_atb_idx", database_url=migration_db_url)
    try:
        await migration_session.commit()
        def_down = (await migration_session.execute(_OVERRIDE_CHECK_DEF)).scalar()
        assert def_down is not None and "rationale" in def_down, (
            f"downgrade must restore the rationale requirement, got: {def_down}"
        )
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    def_after = (await migration_session.execute(_OVERRIDE_CHECK_DEF)).scalar()
    assert def_after is not None and "rationale" not in def_after, (
        f"upgrade head must re-relax the constraint, got: {def_after}"
    )


_ARTICLE_FILES_COLS = text(
    "SELECT column_name FROM information_schema.columns "
    "WHERE table_schema = 'public' AND table_name = 'article_files' "
    "AND column_name IN ('content_markdown', 'content_version', 'text_raw', 'text_html')"
)


@pytest.mark.asyncio
async def test_migration_0033_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0033_article_markdown_cols`` adds ``content_markdown`` + ``content_version``
    and drops the dead ``text_raw`` / ``text_html`` columns. Downgrading to the
    explicit parent ``0032_optional_rationale`` inverts the operation; upgrading to
    head applies it again. Downgrades to the explicit parent (not ``-1``) so the
    test stays correct as later migrations stack on top."""
    cols_at_head = set((await migration_session.execute(_ARTICLE_FILES_COLS)).scalars().all())
    assert "content_markdown" in cols_at_head, "content_markdown must exist at HEAD"
    assert "content_version" in cols_at_head, "content_version must exist at HEAD"
    assert "text_raw" not in cols_at_head, "text_raw must be dropped at HEAD"
    assert "text_html" not in cols_at_head, "text_html must be dropped at HEAD"

    _run_alembic("downgrade", "0032_optional_rationale", database_url=migration_db_url)
    try:
        await migration_session.commit()
        cols_down = set((await migration_session.execute(_ARTICLE_FILES_COLS)).scalars().all())
        assert "text_raw" in cols_down, "downgrade must restore text_raw"
        assert "text_html" in cols_down, "downgrade must restore text_html"
        assert "content_markdown" not in cols_down, "downgrade must drop content_markdown"
        assert "content_version" not in cols_down, "downgrade must drop content_version"
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    cols_after = set((await migration_session.execute(_ARTICLE_FILES_COLS)).scalars().all())
    assert "content_markdown" in cols_after, "upgrade head must restore content_markdown"
    assert "content_version" in cols_after, "upgrade head must restore content_version"
    assert "text_raw" not in cols_after, "upgrade head must re-drop text_raw"
    assert "text_html" not in cols_after, "upgrade head must re-drop text_html"


_EVIDENCE_ATTR_LABEL_COL = text(
    "SELECT 1 FROM information_schema.columns "
    "WHERE table_schema = 'public' AND table_name = 'extraction_evidence' "
    "AND column_name = 'attribution_label'"
)


@pytest.mark.asyncio
async def test_migration_0034_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0034_evidence_attr_label`` adds ``extraction_evidence.attribution_label``.
    Downgrading to the explicit parent ``0033_article_markdown_cols`` drops it;
    upgrading to head restores it. Downgrades to the explicit parent (not ``-1``)
    so the test stays correct as later migrations stack on top."""
    assert (await migration_session.execute(_EVIDENCE_ATTR_LABEL_COL)).scalar() == 1, (
        "attribution_label must exist at HEAD"
    )

    _run_alembic("downgrade", "0033_article_markdown_cols", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (await migration_session.execute(_EVIDENCE_ATTR_LABEL_COL)).scalar() is None, (
            "downgrade must drop attribution_label"
        )
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert (await migration_session.execute(_EVIDENCE_ATTR_LABEL_COL)).scalar() == 1, (
        "upgrade head must restore attribution_label"
    )


_EVIDENCE_RANK_COL = text(
    "SELECT 1 FROM information_schema.columns "
    "WHERE table_schema = 'public' AND table_name = 'extraction_evidence' "
    "AND column_name = 'rank'"
)


@pytest.mark.asyncio
async def test_migration_0035_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """0035 adds extraction_evidence.rank (server_default '0', backfilling
    legacy rows to 0). Downgrade to the explicit parent 0034_evidence_attr_label
    drops it; upgrade head restores it. Backfill is proven by the server_default
    at the column level (no data: SEED seeds no evidence rows and a raw INSERT
    would violate the NOT NULL FKs + workflow_target_present CHECK)."""
    assert (await migration_session.execute(_EVIDENCE_RANK_COL)).scalar() == 1, (
        "rank must exist at HEAD"
    )

    _run_alembic("downgrade", "0034_evidence_attr_label", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (await migration_session.execute(_EVIDENCE_RANK_COL)).scalar() is None, (
            "downgrade must drop rank"
        )
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert (await migration_session.execute(_EVIDENCE_RANK_COL)).scalar() == 1, (
        "upgrade head must restore rank"
    )


_FIELD_DISPOSITION_COLS = text(
    "SELECT column_name FROM information_schema.columns "
    "WHERE table_schema='public' AND table_name='extraction_fields' "
    "AND column_name IN ('allows_not_applicable', 'allows_not_evaluated')"
)


@pytest.mark.asyncio
async def test_migration_0038_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0038_field_disposition_flags`` adds ``allows_not_applicable`` +
    ``allows_not_evaluated`` (NOT NULL, server_default false). Downgrading to the
    explicit parent ``0037_block_type_figure`` drops both; upgrading to head
    restores them. Downgrades to the explicit parent (not ``-1``) so the test
    stays correct as later migrations stack on top."""
    cols_at_head = set((await migration_session.execute(_FIELD_DISPOSITION_COLS)).scalars().all())
    assert cols_at_head == {"allows_not_applicable", "allows_not_evaluated"}, (
        "both disposition flag columns must exist at HEAD"
    )

    _run_alembic("downgrade", "0037_block_type_figure", database_url=migration_db_url)
    try:
        await migration_session.commit()
        cols_down = set((await migration_session.execute(_FIELD_DISPOSITION_COLS)).scalars().all())
        assert cols_down == set(), "downgrade must drop both disposition flag columns"
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    cols_after = set((await migration_session.execute(_FIELD_DISPOSITION_COLS)).scalars().all())
    assert cols_after == {"allows_not_applicable", "allows_not_evaluated"}, (
        "upgrade head must restore both disposition flag columns"
    )


_NO_INFORMATION_COL = text(
    "SELECT column_default FROM information_schema.columns "
    "WHERE table_schema='public' AND table_name='extraction_fields' "
    "AND column_name='allows_no_information'"
)


@pytest.mark.asyncio
async def test_migration_0062_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0062_allows_no_information`` adds the third disposition flag.

    Its server_default is ``true`` — the OPPOSITE of 0038's two — because the
    marker was universal before the column existed, so every pre-existing row
    must backfill to "available". Asserting the default (not just the column's
    presence) is what pins that; a copy-paste of 0038 would silently retire the
    marker on every field in the database.

    Downgrades to the explicit parent ``0061_rls_initplan_config_reads`` (not
    ``-1``) so the test stays correct as later migrations stack on top.
    """
    assert "true" in ((await migration_session.execute(_NO_INFORMATION_COL)).scalar() or ""), (
        "the column must exist at HEAD with a TRUE server_default"
    )

    _run_alembic("downgrade", "0061_rls_initplan_config_reads", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (await migration_session.execute(_NO_INFORMATION_COL)).scalar() is None, (
            "downgrade must drop the column"
        )
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert "true" in ((await migration_session.execute(_NO_INFORMATION_COL)).scalar() or ""), (
        "upgrade head must restore the column with its TRUE default"
    )


@pytest.mark.asyncio
async def test_migration_0063_deletes_the_orphaned_probast_ai_v1_row(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0063_drop_probast_ai_v1`` removes the catalogue row #693 stranded.

    Driven through alembic rather than by re-issuing the statement, so it is
    the migration's own SQL under test: seed the orphan while downgraded to
    the parent, then upgrade and watch it go — together with its catalogue
    sections and fields, which follow on CASCADE.

    The scratch DB is built by ``alembic upgrade head`` and never seeded, so
    the row cannot be there already and the delete cannot be a coincidence.
    """
    _run_alembic("downgrade", "0062_allows_no_information", database_url=migration_db_url)
    try:
        await migration_session.execute(
            text(
                "INSERT INTO public.extraction_templates_global "
                "(id, name, description, framework, version, kind, is_global, schema) "
                "VALUES ('00ba0000-0000-0000-0000-000000000001', 'PROBAST+AI', NULL, "
                "        'CUSTOM', '1.0.0', 'quality_assessment', true, '{}'::jsonb)"
            )
        )
        await migration_session.execute(
            text(
                "INSERT INTO public.extraction_entity_types "
                "(id, template_id, name, label, role, cardinality, sort_order) "
                "VALUES ('00ba0000-0000-0000-0000-0000000000aa', "
                "        '00ba0000-0000-0000-0000-000000000001', 'dev_d1', 'D1', "
                # This INSERT runs at a 0002-era schema, where `role` still
                # exists — 0069 is far above it in the chain.
                "        'study_section', 'one', 0)"
            )
        )
        await migration_session.commit()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert (
        await migration_session.execute(
            text(
                "SELECT count(*) FROM public.extraction_templates_global "
                "WHERE id = '00ba0000-0000-0000-0000-000000000001'"
            )
        )
    ).scalar() == 0, "the orphaned v1 catalogue row must be gone at head"
    assert (
        await migration_session.execute(
            text(
                "SELECT count(*) FROM public.extraction_entity_types "
                "WHERE id = '00ba0000-0000-0000-0000-0000000000aa'"
            )
        )
    ).scalar() == 0, "its catalogue sections must follow on CASCADE"


@pytest.mark.asyncio
async def test_migration_0039_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0039_absent_reason_backfill`` is a data-only migration (no schema
    change), so its roundtrip guard is exercised with data in
    ``test_migration_0039_backfill`` (which stays on the main DB inside a
    rolled-back savepoint). Here we assert the chain is reversible:
    downgrade to the explicit parent ``0038_field_disposition_flags`` and back
    to head both succeed without error — this cycle also exercises
    ``0040_published_state_restrict``'s FK flip (DDL) in both directions."""
    _run_alembic("downgrade", "0038_field_disposition_flags", database_url=migration_db_url)
    try:
        await migration_session.commit()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    await migration_session.commit()
    # Head columns from 0038 are still present after the up/down/up cycle.
    cols = set((await migration_session.execute(_FIELD_DISPOSITION_COLS)).scalars().all())
    assert cols == {"allows_not_applicable", "allows_not_evaluated"}


_ARTICLE_BLOB_COLS = text(
    "SELECT column_name FROM information_schema.columns "
    "WHERE table_schema = 'public' AND table_name = 'articles' "
    "AND column_name IN "
    "('pdf_extracted_text', 'semantic_abstract_text', 'semantic_fulltext_text')"
)


@pytest.mark.asyncio
async def test_migration_0042_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0042_drop_article_blob_columns`` drops the three dead BLOB columns
    from ``articles`` (spec 2026-06-20, decision 2). Downgrading to the
    explicit parent ``0041_reviewer_ready_select_rls`` restores the columns
    (structure only, not the data); ``upgrade head`` re-drops them.
    Downgrades to the explicit parent (not ``-1``) so the test stays correct
    as later migrations stack on top."""
    cols_at_head = set((await migration_session.execute(_ARTICLE_BLOB_COLS)).scalars().all())
    assert cols_at_head == set(), "the three blob columns must be absent at HEAD"

    _run_alembic("downgrade", "0041_reviewer_ready_select_rls", database_url=migration_db_url)
    try:
        await migration_session.commit()
        cols_down = set((await migration_session.execute(_ARTICLE_BLOB_COLS)).scalars().all())
        assert cols_down == {
            "pdf_extracted_text",
            "semantic_abstract_text",
            "semantic_fulltext_text",
        }, "downgrade must restore all three blob columns"
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    cols_after = set((await migration_session.execute(_ARTICLE_BLOB_COLS)).scalars().all())
    assert cols_after == set(), "upgrade head must re-drop all three blob columns"


_MIN_MANAGER_TRIGGER = text(
    "SELECT 1 FROM pg_trigger "
    "WHERE tgname = 'trg_project_members_min_one_manager' AND NOT tgisinternal"
)
_MIN_MANAGER_FUNC = text("SELECT 1 FROM pg_proc WHERE proname = 'enforce_min_one_manager'")


@pytest.mark.asyncio
async def test_migration_0043_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0043_min_one_manager_guard`` creates the ``enforce_min_one_manager``
    function + its ``trg_project_members_min_one_manager`` trigger (and heals
    zero-manager projects). Downgrading to the explicit parent
    ``0042_drop_article_blob_columns`` drops the trigger + function (the heal
    is intentionally not reverted); ``upgrade head`` re-creates them
    idempotently. Downgrades to the explicit parent (not ``-1``) so the test
    stays correct as later migrations stack on top."""
    assert (await migration_session.execute(_MIN_MANAGER_FUNC)).scalar() == 1, (
        "enforce_min_one_manager function must exist at HEAD"
    )
    assert (await migration_session.execute(_MIN_MANAGER_TRIGGER)).scalar() == 1, (
        "trg_project_members_min_one_manager trigger must exist at HEAD"
    )

    _run_alembic("downgrade", "0042_drop_article_blob_columns", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (await migration_session.execute(_MIN_MANAGER_TRIGGER)).scalar() is None, (
            "downgrade must drop the trigger"
        )
        assert (await migration_session.execute(_MIN_MANAGER_FUNC)).scalar() is None, (
            "downgrade must drop the function"
        )
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert (await migration_session.execute(_MIN_MANAGER_FUNC)).scalar() == 1, (
        "upgrade head must restore the function"
    )
    assert (await migration_session.execute(_MIN_MANAGER_TRIGGER)).scalar() == 1, (
        "upgrade head must restore the trigger"
    )


_LLM_INSTRUCTION_COLS = text(
    "SELECT table_name FROM information_schema.columns "
    "WHERE table_schema = 'public' "
    "AND table_name IN ('extraction_templates_global', 'project_extraction_templates') "
    "AND column_name = 'llm_template_instruction'"
)


@pytest.mark.asyncio
async def test_migration_0047_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0047_llm_template_instruction`` adds ``llm_template_instruction``
    to both template tables (structure only on downgrade — the text is
    dropped with the column). Downgrading to the explicit parent
    ``0046_revoke_min_mgr_exec`` drops both; upgrading to head restores
    them. Downgrades to the explicit parent (not ``-1``) so the test
    stays correct as later migrations stack on top."""
    both_tables = {"extraction_templates_global", "project_extraction_templates"}
    cols_at_head = set((await migration_session.execute(_LLM_INSTRUCTION_COLS)).scalars().all())
    assert cols_at_head == both_tables, (
        f"llm_template_instruction must exist on both tables at HEAD, got {cols_at_head}"
    )

    _run_alembic("downgrade", "0046_revoke_min_mgr_exec", database_url=migration_db_url)
    try:
        await migration_session.commit()
        cols_down = set((await migration_session.execute(_LLM_INSTRUCTION_COLS)).scalars().all())
        assert cols_down == set(), "downgrade must drop the column from both tables"
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    cols_after = set((await migration_session.execute(_LLM_INSTRUCTION_COLS)).scalars().all())
    assert cols_after == both_tables, "upgrade head must restore both columns"


_DRAFT_MARKER_COL = text(
    "SELECT column_name FROM information_schema.columns "
    "WHERE table_schema = 'public' "
    "AND table_name = 'project_extraction_templates' "
    "AND column_name = 'config_draft_since'"
)
_DRAFT_MARKER_TRIGGERS = text(
    "SELECT tgname FROM pg_trigger "
    "WHERE tgname IN ('trg_extraction_entity_types_mark_draft', "
    "'trg_extraction_fields_mark_draft') AND NOT tgisinternal"
)
_DRAFT_MARKER_FUNC = text("SELECT 1 FROM pg_proc WHERE proname = 'mark_template_config_draft'")
_BOTH_DRAFT_TRIGGERS = {
    "trg_extraction_entity_types_mark_draft",
    "trg_extraction_fields_mark_draft",
}


@pytest.mark.asyncio
async def test_migration_0048_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0048_config_draft_marker`` adds ``config_draft_since`` +
    the two mark-draft triggers and their SECURITY DEFINER function.
    Downgrading to the explicit parent ``0047_llm_template_instruction``
    drops all four; ``upgrade head`` re-creates them idempotently.
    Downgrades to the explicit parent (not ``-1``) so the test stays
    correct as later migrations stack on top."""
    assert (await migration_session.execute(_DRAFT_MARKER_COL)).scalar() is not None, (
        "config_draft_since must exist at HEAD"
    )
    assert (await migration_session.execute(_DRAFT_MARKER_FUNC)).scalar() == 1, (
        "mark_template_config_draft function must exist at HEAD"
    )
    triggers_at_head = set(
        (await migration_session.execute(_DRAFT_MARKER_TRIGGERS)).scalars().all()
    )
    assert triggers_at_head == _BOTH_DRAFT_TRIGGERS, (
        f"both mark-draft triggers must exist at HEAD, got {triggers_at_head}"
    )

    _run_alembic("downgrade", "0047_llm_template_instruction", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (await migration_session.execute(_DRAFT_MARKER_COL)).scalar() is None, (
            "downgrade must drop the column"
        )
        assert (await migration_session.execute(_DRAFT_MARKER_FUNC)).scalar() is None, (
            "downgrade must drop the function"
        )
        triggers_down = set(
            (await migration_session.execute(_DRAFT_MARKER_TRIGGERS)).scalars().all()
        )
        assert triggers_down == set(), "downgrade must drop both triggers"
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert (await migration_session.execute(_DRAFT_MARKER_COL)).scalar() is not None, (
        "upgrade head must restore the column"
    )
    triggers_after = set((await migration_session.execute(_DRAFT_MARKER_TRIGGERS)).scalars().all())
    assert triggers_after == _BOTH_DRAFT_TRIGGERS, "upgrade head must restore both triggers"


# The four template-config write policies 0049 rewrites. pg_policies
# pretty-prints qual/with_check via pg_get_expr (re-quoted, re-nested), so
# every assertion below is SUBSTRING matching — never string equality.
_CONFIG_WRITE_POLICY_NAMES = {
    "extraction_entity_types_project_insert",
    "extraction_entity_types_project_update",
    "extraction_fields_project_insert",
    "extraction_fields_project_update",
}
_CONFIG_WRITE_POLICIES = text(
    "SELECT policyname, cmd, qual, with_check FROM pg_policies "
    "WHERE schemaname = 'public' "
    "AND tablename IN ('extraction_entity_types', 'extraction_fields') "
    "AND policyname IN ("
    "'extraction_entity_types_project_insert', "
    "'extraction_entity_types_project_update', "
    "'extraction_fields_project_insert', "
    "'extraction_fields_project_update')"
)
_ENTITY_TYPE_POLICY_NAMES = (
    "extraction_entity_types_project_insert",
    "extraction_entity_types_project_update",
)
_UPDATE_POLICY_NAMES = (
    "extraction_entity_types_project_update",
    "extraction_fields_project_update",
)


async def _config_write_policies(session: AsyncSession) -> dict:
    rows = (await session.execute(_CONFIG_WRITE_POLICIES)).all()
    return {row.policyname: row for row in rows}


def _assert_0049_policies(policies: dict) -> None:
    """The manager-gated shape 0049 installs."""
    assert set(policies) == _CONFIG_WRITE_POLICY_NAMES, (
        f"all four write policies must exist, got {set(policies)}"
    )
    for name, row in policies.items():
        combined = (row.qual or "") + (row.with_check or "")
        assert "is_project_manager" in combined, (
            f"{name} must gate on is_project_manager, got: {combined}"
        )
        assert "is_project_member" not in combined, (
            f"{name} must no longer mention is_project_member, got: {combined}"
        )
    # The blocking global-lineage predicate (panel decision 1) on the
    # entity-types pair — in EVERY expression each policy carries.
    for name in _ENTITY_TYPE_POLICY_NAMES:
        row = policies[name]
        for expr in (row.qual, row.with_check):
            if expr is not None:
                assert "template_id IS NULL" in expr, (
                    f"{name} must pin template_id IS NULL, got: {expr}"
                )
    # Both UPDATEs carry an explicit WITH CHECK (panel decision 3).
    for name in _UPDATE_POLICY_NAMES:
        assert policies[name].with_check is not None, (
            f"{name} must carry an explicit WITH CHECK at head"
        )


def _assert_baseline_policies(policies: dict) -> None:
    """The four ASYMMETRIC baseline originals the downgrade restores."""
    assert set(policies) == _CONFIG_WRITE_POLICY_NAMES
    for name, row in policies.items():
        combined = (row.qual or "") + (row.with_check or "")
        assert "is_project_member" in combined, (
            f"downgrade must restore is_project_member on {name}, got: {combined}"
        )
        assert "is_project_manager" not in combined, (
            f"downgrade must remove is_project_manager from {name}, got: {combined}"
        )
    # The lazy-downgrade catch (panel decision 8): baseline UPDATEs were
    # USING-only — a downgrade that keeps the WITH CHECK is wrong.
    for name in _UPDATE_POLICY_NAMES:
        assert policies[name].with_check is None, (
            f"downgrade must drop the WITH CHECK from {name} (baseline is USING-only)"
        )
    # Baseline entity-types INSERT keeps its lineage guard but never the
    # 0049 template_id IS NULL predicate ("project_template_id IS NOT
    # NULL" does not contain the "template_id IS NULL" substring).
    et_insert = policies["extraction_entity_types_project_insert"].with_check
    assert et_insert is not None and "project_template_id IS NOT NULL" in et_insert
    assert "template_id IS NULL" not in et_insert, (
        f"downgrade must restore the baseline INSERT verbatim, got: {et_insert}"
    )


@pytest.mark.asyncio
async def test_migration_0049_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0049_config_write_rls_manager`` rewrites the four template-config
    write policies: member → manager, explicit WITH CHECK on both UPDATEs,
    and ``template_id IS NULL`` on the entity-types pair (the global-
    catalogue injection floor). Downgrading to the explicit parent
    ``0048_config_draft_marker`` restores the asymmetric baseline originals
    verbatim (member predicates, USING-only UPDATEs); ``upgrade head``
    re-installs the manager shape. Downgrades to the explicit parent (not
    ``-1``) so the test stays correct as later migrations stack on top."""
    _assert_0049_policies(await _config_write_policies(migration_session))
    # pg_policies deparses qual/with_check via pg_get_expr, which takes an
    # AccessShare lock on the policies' TABLES — unlike the sibling tests'
    # information_schema reads. End the transaction before every alembic
    # subprocess or its DROP POLICY (AccessExclusive) waits on this session
    # forever.
    await migration_session.rollback()

    _run_alembic("downgrade", "0048_config_draft_marker", database_url=migration_db_url)
    try:
        _assert_baseline_policies(await _config_write_policies(migration_session))
    finally:
        await migration_session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    _assert_0049_policies(await _config_write_policies(migration_session))


# --- 0050: per-section field-name unique index + duplicate-name heal ---
# Fixed fixture ids (0050-prefixed, hex-only) so assertions can name rows.
_H_PROFILE = "00500000-0000-4000-8000-00000000000a"
_H_PROJECT = "00500000-0000-4000-8000-00000000000b"
_H_TEMPLATE = "00500000-0000-4000-8000-00000000000c"
_H_GLOBAL_TPL = "00500000-0000-4000-8000-00000000000d"
_H_SECTION = "00500000-0000-4000-8000-00000000000e"
_H_GLOBAL_SECTION = "00500000-0000-4000-8000-00000000000f"
_H_F_KEEP = "00500000-0000-4000-8000-000000000001"
_H_F_DUP2 = "00500000-0000-4000-8000-000000000002"
_H_F_DUP3 = "00500000-0000-4000-8000-000000000003"
_H_F_TAKEN = "00500000-0000-4000-8000-000000000004"
_H_G_KEEP = "00500000-0000-4000-8000-000000000005"
_H_G_DUP = "00500000-0000-4000-8000-000000000006"

# The deterministic heal outcome (panel decision 6): keeper = earliest
# created_at per (section, name); rn>1 rows renamed in rn order to the
# first FREE suffix — the pre-existing dup_probe_2 forces _3/_4.
_HEALED_PROJECT_NAMES = {
    _H_F_KEEP: "dup_probe",
    _H_F_DUP2: "dup_probe_3",
    _H_F_DUP3: "dup_probe_4",
    _H_F_TAKEN: "dup_probe_2",
}
_HEALED_GLOBAL_NAMES = {_H_G_KEEP: "g_dup", _H_G_DUP: "g_dup_2"}

_FIELD_UNIQUE_INDEX = text(
    "SELECT 1 FROM pg_indexes "
    "WHERE schemaname = 'public' AND tablename = 'extraction_fields' "
    "AND indexname = 'uq_extraction_fields_entity_type_name'"
)
_SECTION_FIELD_NAMES = text(
    "SELECT id::text, name FROM public.extraction_fields WHERE entity_type_id = :sid"
)
_HEAL_MARKER = text(
    "SELECT config_draft_since FROM public.project_extraction_templates WHERE id = :tid"
)
_CLEAR_HEAL_MARKER = text(
    "UPDATE public.project_extraction_templates SET config_draft_since = NULL WHERE id = :tid"
)

# Duplicate names are only representable at 0049 (pre-index). Mirrors the
# minimal FK graph of test_one_live_run_guard_migration; created_at is
# staggered explicitly because it is the heal's rank key.
_HEAL_FIXTURE_STATEMENTS = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_H_PROFILE}', 'heal-0050@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_H_PROFILE}', 'heal-0050@integration-test.prumo.local', 'Heal 0050')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_H_PROJECT}', 'Heal 0050 Project', '{_H_PROFILE}', true)",
    "INSERT INTO public.project_extraction_templates "
    "(id, project_id, name, framework, version, kind, schema, is_active, created_by) VALUES "
    f"('{_H_TEMPLATE}', '{_H_PROJECT}', 'heal-0050-template', 'CUSTOM', '1.0', "
    f"'extraction', '{{}}'::jsonb, true, '{_H_PROFILE}')",
    # Deferred 0004 invariant: an ACTIVE project template needs an active
    # version row by COMMIT time.
    "INSERT INTO public.extraction_template_versions "
    "(id, project_template_id, version, schema, published_by, is_active) VALUES "
    f"('00500000-0000-4000-8000-0000000000aa', '{_H_TEMPLATE}', 1, "
    f"'{{\"entity_types\": []}}'::jsonb, '{_H_PROFILE}', true)",
    "INSERT INTO public.extraction_templates_global "
    "(id, name, framework, version, kind, is_global, schema) VALUES "
    f"('{_H_GLOBAL_TPL}', 'heal-0050-global', 'CUSTOM', '1.0', 'extraction', "
    "true, '{}'::jsonb)",
    # Era-correct `role`: inserted at a 0050-era schema, where it is NOT NULL.
    "INSERT INTO public.extraction_entity_types "
    "(id, project_template_id, name, label, role, cardinality,"
    " parent_entity_type_id, sort_order, is_required) VALUES "
    f"('{_H_SECTION}', '{_H_TEMPLATE}', 'heal_section', 'Heal Section', "
    "'study_section', 'one', NULL, 0, false)",
    "INSERT INTO public.extraction_entity_types "
    "(id, template_id, name, label, role, cardinality,"
    " parent_entity_type_id, sort_order, is_required) VALUES "
    f"('{_H_GLOBAL_SECTION}', '{_H_GLOBAL_TPL}', 'heal_global_section', "
    "'Heal Global Section', 'study_section', 'one', NULL, 0, false)",
    # Project section: three 'dup_probe' rows + a pre-existing 'dup_probe_2'
    # that must NOT collide with the healed names (collision-proof case).
    "INSERT INTO public.extraction_fields "
    "(id, entity_type_id, name, label, field_type, is_required, sort_order, created_at) VALUES "
    f"('{_H_F_KEEP}', '{_H_SECTION}', 'dup_probe', 'Dup Probe', 'text', false, 0, "
    "now() - interval '3 hours'), "
    f"('{_H_F_DUP2}', '{_H_SECTION}', 'dup_probe', 'Dup Probe', 'text', false, 1, "
    "now() - interval '2 hours'), "
    f"('{_H_F_DUP3}', '{_H_SECTION}', 'dup_probe', 'Dup Probe', 'text', false, 2, "
    "now() - interval '1 hour'), "
    f"('{_H_F_TAKEN}', '{_H_SECTION}', 'dup_probe_2', 'Dup Probe 2', 'text', false, 3, "
    "now() - interval '4 hours')",
    # Global lineage: the heal covers BOTH lineages (plain per-section scan).
    "INSERT INTO public.extraction_fields "
    "(id, entity_type_id, name, label, field_type, is_required, sort_order, created_at) VALUES "
    f"('{_H_G_KEEP}', '{_H_GLOBAL_SECTION}', 'g_dup', 'G Dup', 'text', false, 0, "
    "now() - interval '2 hours'), "
    f"('{_H_G_DUP}', '{_H_GLOBAL_SECTION}', 'g_dup', 'G Dup', 'text', false, 1, "
    "now() - interval '1 hour')",
)


async def _section_names(session: AsyncSession, section_id: str) -> dict[str, str]:
    rows = (await session.execute(_SECTION_FIELD_NAMES, {"sid": section_id})).all()
    return {row[0]: row[1] for row in rows}


@pytest.mark.asyncio
async def test_migration_0050_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0050_field_name_unique_heal`` heals duplicate per-section field
    names (deterministic first-free-suffix rename, 0048 trigger ENABLED)
    and creates the ``uq_extraction_fields_entity_type_name`` unique
    index. Downgrading to the explicit parent ``0049`` drops the INDEX
    ONLY — healed names persist (permanent data repair) — and a second
    upgrade renames nothing (idempotency). Duplicate fixtures are
    inserted while downgraded (the only state that can represent them);
    the healed project template must carry a stamped draft marker (the
    trigger-enabled proof, panel decision 6). Every alembic subprocess is
    preceded by ``rollback()``: the data reads above take AccessShare
    locks on ``extraction_fields`` that would deadlock the DDL."""
    assert (await migration_session.execute(_FIELD_UNIQUE_INDEX)).scalar() == 1, (
        "uq_extraction_fields_entity_type_name must exist at HEAD"
    )
    await migration_session.rollback()

    _run_alembic("downgrade", "0049_config_write_rls_manager", database_url=migration_db_url)
    try:
        assert (await migration_session.execute(_FIELD_UNIQUE_INDEX)).scalar() is None, (
            "downgrade must drop the unique index"
        )
        for statement in _HEAL_FIXTURE_STATEMENTS:
            await migration_session.execute(text(statement))
        # The fixture INSERTs fired the (still-present) 0048 trigger and
        # stamped the template; reset so the upgrade's heal must re-stamp.
        await migration_session.execute(_CLEAR_HEAL_MARKER, {"tid": _H_TEMPLATE})
        await migration_session.commit()
    finally:
        await migration_session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    assert await _section_names(migration_session, _H_SECTION) == _HEALED_PROJECT_NAMES, (
        "heal must rename rn>1 rows to the first FREE suffix (skipping the "
        "pre-existing dup_probe_2), keeping the earliest-created row's name"
    )
    assert await _section_names(migration_session, _H_GLOBAL_SECTION) == _HEALED_GLOBAL_NAMES, (
        "heal must cover the GLOBAL lineage too"
    )
    assert (await migration_session.execute(_HEAL_MARKER, {"tid": _H_TEMPLATE})).scalar() is not (
        None
    ), "the heal must stamp config_draft_since — the 0048 trigger stays ENABLED (panel 6)"
    assert (await migration_session.execute(_FIELD_UNIQUE_INDEX)).scalar() == 1, (
        "upgrade head must create the unique index"
    )
    await migration_session.rollback()

    # Idempotency leg: downgrade drops the index only; healed names
    # persist; a re-upgrade selects no rn>1 rows and renames nothing.
    _run_alembic("downgrade", "0049_config_write_rls_manager", database_url=migration_db_url)
    try:
        assert (await migration_session.execute(_FIELD_UNIQUE_INDEX)).scalar() is None
        assert await _section_names(migration_session, _H_SECTION) == _HEALED_PROJECT_NAMES, (
            "healed names must persist through the downgrade (index-only)"
        )
        # NULL the marker again: if the second heal renamed anything the
        # trigger would re-stamp it, so a still-NULL marker after the
        # upgrade is the no-op proof.
        await migration_session.execute(_CLEAR_HEAL_MARKER, {"tid": _H_TEMPLATE})
        await migration_session.commit()
    finally:
        await migration_session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    assert await _section_names(migration_session, _H_SECTION) == _HEALED_PROJECT_NAMES, (
        "re-running the heal must rename nothing (idempotent)"
    )
    assert await _section_names(migration_session, _H_GLOBAL_SECTION) == _HEALED_GLOBAL_NAMES
    assert (await migration_session.execute(_HEAL_MARKER, {"tid": _H_TEMPLATE})).scalar() is None, (
        "an idempotent re-heal performs no DML, so the trigger must not re-stamp"
    )
    assert (await migration_session.execute(_FIELD_UNIQUE_INDEX)).scalar() == 1
    await migration_session.rollback()
    # Fixture rows are left in place: the scratch DB is dropped at session
    # end, and the healed names are unique so later round-trips no-op.


# --- 0051: group entry noun column + container backfill (B-8) ---
# Fixed fixture ids (0051-prefixed, hex-only) so assertions can name rows.
_B8_PROFILE = "00510000-0000-4000-8000-00000000000a"
_B8_PROJECT = "00510000-0000-4000-8000-00000000000b"
_B8_TEMPLATE = "00510000-0000-4000-8000-00000000000c"
_B8_GLOBAL_TPL = "00510000-0000-4000-8000-00000000000d"
_B8_CONTAINER = "00510000-0000-4000-8000-000000000001"
_B8_SECTION = "00510000-0000-4000-8000-000000000002"
_B8_GLOBAL_CONTAINER = "00510000-0000-4000-8000-000000000003"

_ENTRY_LABEL_COL = text(
    "SELECT 1 FROM information_schema.columns "
    "WHERE table_schema = 'public' AND table_name = 'extraction_entity_types' "
    "AND column_name = 'entry_label'"
)
_B8_ENTRY_LABELS = text(
    "SELECT id::text, entry_label FROM public.extraction_entity_types "
    f"WHERE id IN ('{_B8_CONTAINER}', '{_B8_SECTION}', '{_B8_GLOBAL_CONTAINER}')"
)

# Rows are inserted while downgraded to 0050 (pre-column state) so the
# upgrade's backfill has to stamp them. Mirrors the 0050 heal fixture's
# minimal FK graph; the containers live on BOTH lineages because the
# backfill predicate is role-only and must stay that way.
_B8_FIXTURE_STATEMENTS = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_B8_PROFILE}', 'entry-label-0051@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_B8_PROFILE}', 'entry-label-0051@integration-test.prumo.local', 'Entry Label 0051')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_B8_PROJECT}', 'Entry Label 0051 Project', '{_B8_PROFILE}', true)",
    "INSERT INTO public.project_extraction_templates "
    "(id, project_id, name, framework, version, kind, schema, is_active, created_by) VALUES "
    f"('{_B8_TEMPLATE}', '{_B8_PROJECT}', 'entry-label-0051-template', 'CUSTOM', '1.0', "
    f"'extraction', '{{}}'::jsonb, true, '{_B8_PROFILE}')",
    # Deferred 0004 invariant: an ACTIVE project template needs an active
    # version row by COMMIT time.
    "INSERT INTO public.extraction_template_versions "
    "(id, project_template_id, version, schema, published_by, is_active) VALUES "
    f"('00510000-0000-4000-8000-0000000000aa', '{_B8_TEMPLATE}', 1, "
    f"'{{\"entity_types\": []}}'::jsonb, '{_B8_PROFILE}', true)",
    "INSERT INTO public.extraction_templates_global "
    "(id, name, framework, version, kind, is_global, schema) VALUES "
    f"('{_B8_GLOBAL_TPL}', 'entry-label-0051-global', 'CUSTOM', '1.0', 'extraction', "
    "true, '{}'::jsonb)",
    # `role` is spelled out here on purpose: these rows are inserted at a
    # 0050/0051-era schema, where the column is NOT NULL and 0051's backfill
    # KEYS on `role = 'model_container'`. 0069 drops it far above them.
    "INSERT INTO public.extraction_entity_types "
    "(id, project_template_id, name, label, role, cardinality,"
    " parent_entity_type_id, sort_order, is_required) VALUES "
    f"('{_B8_CONTAINER}', '{_B8_TEMPLATE}', 'prediction_models', 'Prediction Models', "
    "'model_container', 'many', NULL, 0, false)",
    "INSERT INTO public.extraction_entity_types "
    "(id, project_template_id, name, label, role, cardinality,"
    " parent_entity_type_id, sort_order, is_required) VALUES "
    f"('{_B8_SECTION}', '{_B8_TEMPLATE}', 'population', 'Population', "
    "'study_section', 'one', NULL, 1, false)",
    "INSERT INTO public.extraction_entity_types "
    "(id, template_id, name, label, role, cardinality,"
    " parent_entity_type_id, sort_order, is_required) VALUES "
    f"('{_B8_GLOBAL_CONTAINER}', '{_B8_GLOBAL_TPL}', 'prediction_models', "
    "'Prediction Models', 'model_container', 'many', NULL, 0, false)",
)


async def _entry_labels(session: AsyncSession) -> dict[str, str | None]:
    rows = (await session.execute(_B8_ENTRY_LABELS)).all()
    return {row[0]: row[1] for row in rows}


@pytest.mark.asyncio
async def test_migration_0051_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0051_entity_entry_label`` adds ``extraction_entity_types.entry_label``
    and backfills ``'model'`` where ``role='model_container'`` — the role-only
    predicate covers BOTH lineages (global and project) and must stay
    role-only, so the fixture plants a container on each. The backfill runs
    with the 0048 mark-draft trigger DISABLED (0048 docstring WARNING: an
    every-row backfill would stamp every project template), proven by the
    still-NULL draft marker after upgrade. Downgrading to the explicit parent
    ``0050`` drops the column; a second upgrade re-backfills idempotently.
    Every alembic subprocess is preceded by ``rollback()`` so no data-read
    lock outlives the transaction and deadlocks the DDL."""
    assert (await migration_session.execute(_ENTRY_LABEL_COL)).scalar() == 1, (
        "entry_label must exist at HEAD"
    )
    await migration_session.rollback()

    _run_alembic("downgrade", "0050_field_name_unique_heal", database_url=migration_db_url)
    try:
        assert (await migration_session.execute(_ENTRY_LABEL_COL)).scalar() is None, (
            "downgrade must drop entry_label"
        )
        for statement in _B8_FIXTURE_STATEMENTS:
            await migration_session.execute(text(statement))
        # The fixture INSERTs fired the (present-since-0048) mark-draft
        # trigger; reset so a stamped marker after upgrade could only come
        # from the backfill UPDATE. (_CLEAR_HEAL_MARKER/_HEAL_MARKER are
        # generic project_extraction_templates marker queries — reused.)
        await migration_session.execute(_CLEAR_HEAL_MARKER, {"tid": _B8_TEMPLATE})
        await migration_session.commit()
    finally:
        await migration_session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    labels = await _entry_labels(migration_session)
    assert labels[_B8_CONTAINER] == "model", (
        "backfill must stamp 'model' on the project-lineage container"
    )
    assert labels[_B8_GLOBAL_CONTAINER] == "model", (
        "backfill must cover the GLOBAL lineage too (role-only predicate)"
    )
    assert labels[_B8_SECTION] is None, "study_section rows must stay NULL"
    assert (await migration_session.execute(_HEAL_MARKER, {"tid": _B8_TEMPLATE})).scalar() is (
        None
    ), "the backfill must not stamp config_draft_since (0048 trigger disabled)"
    await migration_session.rollback()

    # Downgrade drops the column; the second upgrade re-adds it and the
    # backfill re-stamps the containers (idempotent re-run).
    _run_alembic("downgrade", "0050_field_name_unique_heal", database_url=migration_db_url)
    try:
        assert (await migration_session.execute(_ENTRY_LABEL_COL)).scalar() is None, (
            "second downgrade must drop entry_label again"
        )
    finally:
        await migration_session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    labels = await _entry_labels(migration_session)
    assert labels[_B8_CONTAINER] == "model", "second upgrade must re-backfill the container"
    assert labels[_B8_GLOBAL_CONTAINER] == "model"
    assert labels[_B8_SECTION] is None
    assert (await migration_session.execute(_HEAL_MARKER, {"tid": _B8_TEMPLATE})).scalar() is (
        None
    ), "the re-backfill must not stamp config_draft_since either"
    await migration_session.rollback()


_PROPOSAL_PROVENANCE_COL = text(
    "SELECT 1 FROM information_schema.columns "
    "WHERE table_schema = 'public' AND table_name = 'extraction_proposal_records' "
    "AND column_name = 'provenance'"
)

# `authenticated` must never be able to UPDATE the provenance column: it is the
# audit record of HOW a value was produced, and the baseline grants that role a
# table-wide UPDATE it can drive straight through PostgREST. NOTE the shape —
# a bare `REVOKE UPDATE (provenance) ... FROM authenticated` is a silent NO-OP
# against a table-level grant (verified empirically); 0056 revokes the table-wide
# UPDATE and re-grants the remaining columns explicitly.
_AUTHENTICATED_CAN_UPDATE_PROVENANCE = text(
    "SELECT has_column_privilege("
    "'authenticated', 'public.extraction_proposal_records', 'provenance', 'UPDATE')"
)
_AUTHENTICATED_CAN_UPDATE_VALUE = text(
    "SELECT has_column_privilege("
    "'authenticated', 'public.extraction_proposal_records', 'proposed_value', 'UPDATE')"
)
# INSERT matters as much as UPDATE: DELETE stays granted and ``id`` is
# client-suppliable, so a revoke that closed only UPDATE would still let
# delete-then-insert reproduce a row with a forged engine record.
_AUTHENTICATED_CAN_INSERT_PROVENANCE = text(
    "SELECT has_column_privilege("
    "'authenticated', 'public.extraction_proposal_records', 'provenance', 'INSERT')"
)


@pytest.mark.asyncio
async def test_migration_0056_round_trip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0056_proposal_provenance`` adds ``extraction_proposal_records.provenance``.
    Downgrading to the explicit parent ``0055_project_llm_endpoints`` drops it and
    restores the table-wide UPDATE grant; upgrading to head restores both."""
    assert (await migration_session.execute(_PROPOSAL_PROVENANCE_COL)).scalar() == 1, (
        "provenance must exist at HEAD"
    )

    _run_alembic("downgrade", "0055_project_llm_endpoints", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (await migration_session.execute(_PROPOSAL_PROVENANCE_COL)).scalar() is None, (
            "downgrade must drop provenance"
        )
        assert (
            await migration_session.execute(_AUTHENTICATED_CAN_UPDATE_VALUE)
        ).scalar() is True, "downgrade must restore the table-wide grant it narrowed"
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await migration_session.commit()
    assert (await migration_session.execute(_PROPOSAL_PROVENANCE_COL)).scalar() == 1, (
        "upgrade head must restore provenance"
    )


@pytest.mark.asyncio
async def test_0056_makes_provenance_server_only(migration_session: AsyncSession) -> None:
    """The provenance column is server-written and client-read-only.

    Guards the exact failure this hardening was written against: a column-level
    REVOKE layered on a table-level GRANT does nothing, so the protection can
    look present in the migration and be absent in the database. The column
    grants 0056 left on the other columns were later revoked
    (``0081_revoke_member_writes``): every proposal write goes through the API.
    """
    assert (
        await migration_session.execute(_AUTHENTICATED_CAN_UPDATE_PROVENANCE)
    ).scalar() is False, (
        "authenticated must NOT be able to UPDATE extraction_proposal_records.provenance"
    )
    assert (await migration_session.execute(_AUTHENTICATED_CAN_UPDATE_VALUE)).scalar() is False, (
        "authenticated has no UPDATE on any proposal-record column: writes go through the API"
    )
    assert (
        await migration_session.execute(_AUTHENTICATED_CAN_INSERT_PROVENANCE)
    ).scalar() is False, "authenticated must NOT be able to INSERT a forged provenance either"


_0108_PROFILE = "01080000-0000-4000-8000-00000000000a"
_0108_PROJECT = "01080000-0000-4000-8000-00000000000b"
_0108_FIXTURE_STATEMENTS = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_0108_PROFILE}', 'scoping-0108@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_0108_PROFILE}', 'scoping-0108@integration-test.prumo.local', 'Scoping 0108')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active, review_type) VALUES "
    f"('{_0108_PROJECT}', 'Scoping 0108 Project', '{_0108_PROFILE}', true, 'scoping')",
)
_0108_CLEANUP_STATEMENTS = (
    f"DELETE FROM public.projects WHERE id = '{_0108_PROJECT}'",
    f"DELETE FROM public.profiles WHERE id = '{_0108_PROFILE}'",
    f"DELETE FROM auth.users WHERE id = '{_0108_PROFILE}'",
)
_REVIEW_TYPES = text("SELECT enum_range(NULL::public.review_type)::text[]")
_0108_PROJECT_TYPE = text(
    f"SELECT review_type::text FROM public.projects WHERE id = '{_0108_PROJECT}'"
)


@pytest.mark.asyncio
async def test_0108_review_type_scoping_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``0108_review_type_scoping`` adds an enum value, which Postgres cannot drop:
    the downgrade leaves the value and the rows using it, and the re-upgrade passes."""
    at_head = (await migration_session.execute(_REVIEW_TYPES)).scalar_one()
    assert at_head[-1] == "scoping"
    for statement in _0108_FIXTURE_STATEMENTS:
        await migration_session.execute(text(statement))
    await migration_session.commit()

    try:
        _run_alembic("downgrade", "0107_duplicate_rules", database_url=migration_db_url)
        try:
            assert (await migration_session.execute(_REVIEW_TYPES)).scalar_one() == at_head
            assert (await migration_session.execute(_0108_PROJECT_TYPE)).scalar_one() == "scoping"
        finally:
            await migration_session.rollback()
            _run_alembic("upgrade", "head", database_url=migration_db_url)

        assert (await migration_session.execute(_REVIEW_TYPES)).scalar_one() == at_head
        assert at_head.count("scoping") == 1
    finally:
        # The scratch database is shared by the whole session.
        await migration_session.rollback()
        for statement in _0108_CLEANUP_STATEMENTS:
            await migration_session.execute(text(statement))
        await migration_session.commit()


@pytest.mark.asyncio
async def test_alembic_head_is_expected_revision(migration_db_url: str) -> None:
    """Pin the head revision id. If a future migration is added without
    updating this assertion, the test reminds us the squash window is
    moving — which is the signal to consider the next squash."""
    out = _run_alembic("current", database_url=migration_db_url)
    # ``alembic current`` prints either ``<revision> (head)`` or just the id;
    # match the revision we expect to live at head.
    expected_head = "0128_entry_removal_api_only"
    assert expected_head in out, f"Expected head revision {expected_head!r}, got:\n{out}"


@pytest.mark.asyncio
async def test_alembic_history_chain_is_continuous() -> None:
    """Defence-in-depth on top of the explicit head pin: every migration
    file under ``alembic/versions/`` must form a single linear chain from
    ``0001_baseline_v1`` up to head, with each ``down_revision`` matching
    the previous file's ``revision``. Catches:

    - Orphan migrations (missing ``down_revision``).
    - Branch points (two files claiming the same parent).
    - Drift between filename ordering and the chain (e.g. someone
      reorders files but forgets to update ``down_revision``).
    """
    versions_dir = _BACKEND_DIR / "alembic" / "versions"
    revisions: list[tuple[str, str | None]] = []
    for path in sorted(versions_dir.glob("[0-9]*.py")):
        text_content = path.read_text()
        rev_line = next(
            (ln for ln in text_content.splitlines() if ln.strip().startswith("revision = ")),
            None,
        )
        down_line = next(
            (ln for ln in text_content.splitlines() if ln.strip().startswith("down_revision = ")),
            None,
        )
        assert rev_line is not None, f"{path.name}: missing 'revision = ...'"
        assert down_line is not None, f"{path.name}: missing 'down_revision = ...'"
        rev = rev_line.split("=", 1)[1].strip().strip('"').strip("'")
        down_raw = down_line.split("=", 1)[1].strip()
        down: str | None = None if down_raw == "None" else down_raw.strip('"').strip("'")
        revisions.append((rev, down))

    assert revisions, "No migration files discovered."
    # First migration must have no parent.
    assert revisions[0][1] is None, (
        f"First migration {revisions[0][0]} has down_revision {revisions[0][1]}, expected None."
    )
    # Each subsequent migration must point at its predecessor.
    for (rev, down), (prev_rev, _) in zip(revisions[1:], revisions[:-1], strict=True):
        assert down == prev_rev, (
            f"Migration {rev} points at {down}, but the previous file declared revision {prev_rev}."
        )
    # No two files may declare the same revision id.
    rev_ids = [r for r, _ in revisions]
    assert len(rev_ids) == len(set(rev_ids)), f"Duplicate revision id detected: {rev_ids}"


# --- scratch-DB isolation ------------------------------------------------
# These are pure unit tests (no database); they live here because they guard
# the naming/sweep logic defined above. The invariant they protect is the
# whole point of per-pid naming: the sweep must never drop a database that a
# concurrently-running session still owns.


class _FakeAdmin:
    """Minimal ``asyncpg.Connection`` stand-in for ``_drop_stale_scratch_dbs``."""

    def __init__(self, datnames: list[str]) -> None:
        self._datnames = datnames
        self.dropped: list[str] = []

    async def fetch(self, _query: str, pattern: str) -> list[dict[str, str]]:
        prefix = pattern.rstrip("%")
        return [{"datname": name} for name in self._datnames if name.startswith(prefix)]

    async def execute(self, sql: str) -> None:
        self.dropped.append(sql)


def test_scratch_db_name_is_unique_per_process() -> None:
    expected = f"{_SCRATCH_DB_PREFIX}{os.getpid()}"
    assert expected == _SCRATCH_DB_NAME
    assert _SCRATCH_DB_NAME != "prumo_migration_test"


def test_legacy_fixed_name_is_never_swept() -> None:
    """A peer session on the old code still owns the unsuffixed name."""
    assert _STALE_SCRATCH_RE.match("prumo_migration_test") is None


def test_pid_is_alive_for_this_process() -> None:
    assert _pid_is_alive(os.getpid()) is True


async def test_sweep_drops_only_dead_pid_databases(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The safety property: a live session's scratch DB survives the sweep."""
    live, dead = 4242, 4243
    monkeypatch.setattr(
        "tests.integration.test_migration_roundtrip._pid_is_alive",
        lambda pid: pid == live,
    )
    admin = _FakeAdmin(
        [
            f"{_SCRATCH_DB_PREFIX}{live}",
            f"{_SCRATCH_DB_PREFIX}{dead}",
            "prumo_migration_test",  # legacy fixed name, owned by old-code runs
            "postgres",
        ]
    )

    await _drop_stale_scratch_dbs(admin)

    assert admin.dropped == [f"DROP DATABASE IF EXISTS {_SCRATCH_DB_PREFIX}{dead} WITH (FORCE)"]


async def test_sweep_is_a_noop_when_every_pid_is_alive(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(
        "tests.integration.test_migration_roundtrip._pid_is_alive",
        lambda _pid: True,
    )
    admin = _FakeAdmin([f"{_SCRATCH_DB_PREFIX}1", f"{_SCRATCH_DB_PREFIX}2"])

    await _drop_stale_scratch_dbs(admin)

    assert admin.dropped == []


async def test_sweep_tolerates_a_concurrent_sweeper(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`DROP DATABASE IF EXISTS` is not atomic against a concurrent drop, so
    the loser of a sweep race must not fail the whole session."""
    monkeypatch.setattr(
        "tests.integration.test_migration_roundtrip._pid_is_alive",
        lambda _pid: False,
    )

    class _RacingAdmin(_FakeAdmin):
        async def execute(self, sql: str) -> None:
            self.dropped.append(sql)
            raise asyncpg.exceptions.InvalidCatalogNameError("database does not exist")

    admin = _RacingAdmin([f"{_SCRATCH_DB_PREFIX}1", f"{_SCRATCH_DB_PREFIX}2"])

    await _drop_stale_scratch_dbs(admin)

    # Both attempted, neither raised out of the sweep.
    assert len(admin.dropped) == 2


# --- 0072: llm_connections + user_project_engines -------------------------
_CONN_CHECK_DEF = text("SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = :name")


@pytest.mark.asyncio
async def test_llm_connections_checks_match_the_registry_at_head(
    migration_session: AsyncSession,
) -> None:
    """The live CHECKs name exactly the registry's providers / project
    scopes — the migration is hand-written literals, so this is the only
    thing tying it to ``app.llm.registry``. Names carry the ``ck_`` prefix
    the naming convention adds (models/base.py)."""
    import re

    from app.llm.registry import REGISTRY, provider_ids

    provider_def = (
        await migration_session.execute(
            _CONN_CHECK_DEF, {"name": "ck_llm_connections_provider_check"}
        )
    ).scalar()
    assert provider_def is not None, "ck_llm_connections_provider_check must exist at head"
    assert set(re.findall(r"'([a-z_]+)'", provider_def)) == set(provider_ids())

    scopes_def = (
        await migration_session.execute(
            _CONN_CHECK_DEF, {"name": "ck_llm_connections_scopes_check"}
        )
    ).scalar()
    assert scopes_def is not None, "ck_llm_connections_scopes_check must exist at head"
    expected = {spec.id for spec in REGISTRY if "project" in spec.scopes}
    assert set(re.findall(r"'([a-z_]+)'", scopes_def)) - {"user"} == expected


@pytest.mark.asyncio
async def test_0072_tables_are_deny_all_and_revoked(migration_session: AsyncSession) -> None:
    for table in ("llm_connections", "user_project_engines"):
        policies = (
            (
                await migration_session.execute(
                    text("SELECT polname FROM pg_policy WHERE polrelid = CAST(:t AS regclass)"),
                    {"t": f"public.{table}"},
                )
            )
            .scalars()
            .all()
        )
        assert policies == ["deny_all"], table
        grants = (
            await migration_session.execute(
                text(
                    "SELECT count(*) FROM information_schema.role_table_grants "
                    "WHERE table_schema = 'public' AND table_name = :t "
                    "AND grantee IN ('authenticated', 'anon')"
                ),
                {"t": table},
            )
        ).scalar()
        assert grants == 0, table


# --- 0073: drop user_api_keys / project_llm_endpoints, strip alternates -----
_R73_PROFILE = "00730000-0000-4000-8000-00000000000a"
_R73_WITH = "00730000-0000-4000-8000-000000000001"
_R73_WITHOUT = "00730000-0000-4000-8000-000000000002"
_R73_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R73_PROFILE}', 'legacy-0073@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R73_PROFILE}', 'legacy-0073@integration-test.prumo.local', 'Legacy 0073')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active, settings) VALUES "
    f"('{_R73_WITH}', 'Alternates 0073', '{_R73_PROFILE}', true, "
    '\'{"parsing": {"type": "standard"}, "llm_engine": {"provider": "openai", '
    '"model": "gpt-5.6-terra", "mode": "fast", "alternates": [{"provider": "anthropic", '
    '"model": "claude-sonnet-5"}]}}\'::jsonb)',
    "INSERT INTO public.projects (id, name, created_by_id, is_active, settings) VALUES "
    f"('{_R73_WITHOUT}', 'No alternates 0073', '{_R73_PROFILE}', true, "
    '\'{"llm_engine": {"provider": "openai", "model": "gpt-5.6-terra", "mode": "verified"}}\'::jsonb)',
)
_R73_SETTINGS = text("SELECT settings::text FROM public.projects WHERE id = :pid")
_R73_TABLE_EXISTS = text("SELECT to_regclass(:name) IS NOT NULL")


@pytest.mark.asyncio
async def test_migration_0073_drops_the_legacy_tables_and_strips_alternates(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """§2 + §7.5: driven through alembic. Seeded while downgraded to 0072,
    upgraded to head: ``alternates`` is gone from the row that carried it,
    the row without it is byte-identical, both legacy tables and the
    orphaned trigger function are gone; the downgrade re-creates the
    tables' schema and never resurrects ``alternates``."""
    _run_alembic("downgrade", "0072_llm_connections", database_url=migration_db_url)
    try:
        for stmt in _R73_SEED:
            await migration_session.execute(text(stmt))
        await migration_session.commit()
        before_without = (
            await migration_session.execute(_R73_SETTINGS, {"pid": _R73_WITHOUT})
        ).scalar_one()
        assert (
            await migration_session.execute(_R73_TABLE_EXISTS, {"name": "public.user_api_keys"})
        ).scalar() is True
        # Release the AccessShare locks the reads above took: the alembic
        # subprocess below needs ACCESS EXCLUSIVE to DROP those tables and
        # would block forever behind an open read transaction (file rule).
        await migration_session.rollback()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    await migration_session.commit()

    with_settings = (
        await migration_session.execute(_R73_SETTINGS, {"pid": _R73_WITH})
    ).scalar_one()
    assert "alternates" not in with_settings and '"parsing"' in with_settings
    assert (
        await migration_session.execute(_R73_SETTINGS, {"pid": _R73_WITHOUT})
    ).scalar_one() == before_without
    for name in ("public.user_api_keys", "public.project_llm_endpoints"):
        assert (
            await migration_session.execute(_R73_TABLE_EXISTS, {"name": name})
        ).scalar() is False, name
    assert (
        await migration_session.execute(
            text("SELECT count(*) FROM pg_proc WHERE proname = 'ensure_single_default_api_key'")
        )
    ).scalar() == 0

    await migration_session.rollback()
    _run_alembic("downgrade", "0072_llm_connections", database_url=migration_db_url)
    try:
        await migration_session.commit()
        assert (
            await migration_session.execute(_R73_TABLE_EXISTS, {"name": "public.user_api_keys"})
        ).scalar() is True
        assert (
            "alternates"
            not in (await migration_session.execute(_R73_SETTINGS, {"pid": _R73_WITH})).scalar_one()
        )
        await migration_session.rollback()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    await migration_session.commit()


# --- 0074: ollama provider ------------------------------------------------
async def _conn_check_ids(session: AsyncSession, name: str) -> set[str]:
    import re

    definition = (await session.execute(_CONN_CHECK_DEF, {"name": name})).scalar()
    assert definition is not None, f"{name} must exist"
    await session.rollback()
    return set(re.findall(r"'([a-z_]+)'", definition))


@pytest.mark.asyncio
async def test_migration_0074_adds_ollama_to_both_checks_and_downgrade_removes_it(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Driven through alembic: at head both CHECKs name ``ollama``; downgraded
    to 0073 neither does (its DELETE ran before re-adding the narrower CHECK)."""
    assert "ollama" in await _conn_check_ids(migration_session, "ck_llm_connections_provider_check")
    assert "ollama" in await _conn_check_ids(migration_session, "ck_llm_connections_scopes_check")

    _run_alembic("downgrade", "0073_drop_legacy_credentials", database_url=migration_db_url)
    try:
        provider_ids = await _conn_check_ids(migration_session, "ck_llm_connections_provider_check")
        scope_ids = await _conn_check_ids(migration_session, "ck_llm_connections_scopes_check")
        assert "ollama" not in provider_ids and "google" in provider_ids
        assert "ollama" not in scope_ids and "google" in scope_ids
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert "ollama" in await _conn_check_ids(migration_session, "ck_llm_connections_provider_check")


async def test_migration_0075_attempt_schema_roundtrip(migration_db_url, migration_session):
    async def inspect():
        row = (
            await migration_session.execute(
                text(
                    "SELECT relrowsecurity FROM pg_class WHERE oid=to_regclass('public.extraction_attempts')"
                )
            )
        ).scalar_one_or_none()
        columns = set(
            (
                await migration_session.execute(
                    text(
                        "SELECT column_name FROM information_schema.columns WHERE table_schema='public' "
                        "AND table_name='extraction_proposal_records'"
                    )
                )
            ).scalars()
        )
        await migration_session.rollback()
        return row, columns

    rls, columns = await inspect()
    assert rls is True
    assert {"extraction_attempt_id", "generation_snapshot"} <= columns
    _run_alembic("downgrade", "0074_ollama_provider", database_url=migration_db_url)
    try:
        rls, columns = await inspect()
        assert rls is None
        assert not {"extraction_attempt_id", "generation_snapshot"} & columns
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    rls, columns = await inspect()
    assert rls is True
    assert {"extraction_attempt_id", "generation_snapshot"} <= columns


# --- 0078: personal_access_tokens (backend-only, deny_all) ----------------
@pytest.mark.asyncio
async def test_migration_0078_personal_access_tokens_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def posture() -> tuple[list[str], int]:
        policies = (
            (
                await migration_session.execute(
                    text(
                        "SELECT polname FROM pg_policy WHERE polrelid = to_regclass('public.personal_access_tokens')"
                    )
                )
            )
            .scalars()
            .all()
        )
        grants = (
            await migration_session.execute(
                text(
                    "SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema = 'public' "
                    "AND table_name = 'personal_access_tokens' AND grantee IN ('authenticated', 'anon')"
                )
            )
        ).scalar_one()
        await migration_session.rollback()
        return list(policies), int(grants)

    assert await posture() == (["deny_all"], 0)
    _run_alembic("downgrade", "0077_revoke_project_writes", database_url=migration_db_url)
    try:
        assert (await posture())[0] == []  # table gone
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == (["deny_all"], 0)


# --- 0079: agent_actions (backend-only, deny_all) --------------------------
@pytest.mark.asyncio
async def test_migration_0079_agent_actions_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def posture() -> tuple[bool, list[str], int]:
        exists = (
            await migration_session.execute(
                text("SELECT to_regclass('public.agent_actions') IS NOT NULL")
            )
        ).scalar_one()
        policies = (
            (
                await migration_session.execute(
                    text(
                        "SELECT polname FROM pg_policy WHERE polrelid = to_regclass('public.agent_actions')"
                    )
                )
            )
            .scalars()
            .all()
        )
        grants = (
            await migration_session.execute(
                text(
                    "SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema = 'public' "
                    "AND table_name = 'agent_actions' AND grantee IN ('authenticated', 'anon')"
                )
            )
        ).scalar_one()
        await migration_session.rollback()
        return bool(exists), list(policies), int(grants)

    assert await posture() == (True, ["deny_all"], 0)
    _run_alembic("downgrade", "0078_personal_access_tokens", database_url=migration_db_url)
    try:
        assert await posture() == (False, [], 0)  # table, policy and grants gone
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == (True, ["deny_all"], 0)  # re-upgrade restores the REVOKE


# --- 0080: article text FTS index -----------------------------------------
@pytest.mark.asyncio
async def test_migration_0080_article_text_fts_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def has_index() -> bool:
        found = (
            await migration_session.execute(
                text("SELECT to_regclass('public.idx_article_text_blocks_fts') IS NOT NULL")
            )
        ).scalar_one()
        await migration_session.rollback()
        return bool(found)

    assert await has_index()
    _run_alembic("downgrade", "0079_agent_actions", database_url=migration_db_url)
    try:
        assert not await has_index()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await has_index()


# --- 0081: member writes revoked, append-only history trigger ---------------
@pytest.mark.asyncio
async def test_migration_0081_revoke_member_writes_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def posture() -> tuple[bool, bool, bool, bool, bool]:
        row = (
            await migration_session.execute(
                text(
                    "SELECT has_table_privilege("
                    "  'authenticated', 'public.extraction_evidence', 'INSERT'),"
                    " has_any_column_privilege("
                    "  'authenticated', 'public.extraction_proposal_records', 'INSERT'),"
                    " has_any_column_privilege("
                    "  'authenticated', 'public.extraction_proposal_records', 'UPDATE'),"
                    " has_column_privilege('authenticated',"
                    "  'public.extraction_proposal_records', 'proposed_value', 'UPDATE'),"
                    " to_regprocedure('public.refuse_append_only_change()') IS NOT NULL"
                )
            )
        ).one()
        await migration_session.rollback()
        return tuple(bool(v) for v in row)  # type: ignore[return-value]

    revoked = (False, False, False, False, True)
    assert await posture() == revoked
    _run_alembic("downgrade", "0080_article_text_fts", database_url=migration_db_url)
    try:
        assert await posture() == (True, True, True, True, False)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == revoked


# --- 0082: optional per-project restriction on personal access tokens -------
@pytest.mark.asyncio
async def test_migration_0082_pat_project_scope_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    user_id, restricted_id, open_id = uuid4(), uuid4(), uuid4()

    async def column_and_check() -> tuple[bool, bool]:
        row = (
            await migration_session.execute(
                text(
                    "SELECT EXISTS (SELECT 1 FROM information_schema.columns"
                    "  WHERE table_schema = 'public' AND table_name = 'personal_access_tokens'"
                    "  AND column_name = 'project_ids'),"
                    " EXISTS (SELECT 1 FROM pg_constraint"
                    "  WHERE conname = 'ck_personal_access_tokens_project_ids_check'"
                    "  AND conrelid = 'public.personal_access_tokens'::regclass)"
                )
            )
        ).one()
        await migration_session.rollback()
        return bool(row[0]), bool(row[1])

    async def revoked() -> dict[str, bool]:
        rows = (
            await migration_session.execute(
                text(
                    "SELECT id::text, revoked_at IS NOT NULL FROM public.personal_access_tokens "
                    "WHERE user_id = :u"
                ),
                {"u": str(user_id)},
            )
        ).all()
        await migration_session.rollback()
        return {r[0]: bool(r[1]) for r in rows}

    async def insert_token(token_id: UUID, project_ids: list[str] | None) -> None:
        await migration_session.execute(
            text(
                "INSERT INTO public.personal_access_tokens (id, user_id, name, token_prefix,"
                " token_hash, scope, expires_at, project_ids) VALUES (:id, :u, 't',"
                " 'prumo_pat_x', :h, 'read', now() + interval '1 day', CAST(:p AS uuid[]))"
            ),
            {"id": str(token_id), "u": str(user_id), "h": str(token_id), "p": project_ids},
        )

    assert await column_and_check() == (True, True)
    await migration_session.execute(
        text(
            "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES (:u,"
            " 'pat-0082@test.local', '00000000-0000-0000-0000-000000000000',"
            " 'authenticated', 'authenticated')"
        ),
        {"u": str(user_id)},
    )
    await migration_session.execute(
        text("INSERT INTO public.profiles (id, email) VALUES (:u, 'pat-0082@test.local')"),
        {"u": str(user_id)},
    )
    await migration_session.commit()
    try:
        with pytest.raises(Exception, match="ck_personal_access_tokens_project_ids_check"):
            await insert_token(uuid4(), [])
        await migration_session.rollback()
        await insert_token(restricted_id, [str(uuid4())])
        await insert_token(open_id, None)
        await migration_session.commit()
        assert await revoked() == {str(restricted_id): False, str(open_id): False}
        _run_alembic("downgrade", "0081_revoke_member_writes", database_url=migration_db_url)
        try:
            assert await column_and_check() == (False, False)
            # Fail closed: a restricted token never survives as an all-projects token.
            assert await revoked() == {str(restricted_id): True, str(open_id): False}
        finally:
            _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await column_and_check() == (True, True)
        assert await revoked() == {str(restricted_id): True, str(open_id): False}
    finally:
        await migration_session.execute(
            text("DELETE FROM public.profiles WHERE id = :u"), {"u": str(user_id)}
        )
        await migration_session.execute(
            text("DELETE FROM auth.users WHERE id = :u"), {"u": str(user_id)}
        )
        await migration_session.commit()


# --- 0083: OAuth connections to the MCP server -------------------------------
_OAUTH_TABLES = ("mcp_oauth_clients", "mcp_oauth_requests", "mcp_oauth_tokens")
_OAUTH_CHECKS = (
    "ck_personal_access_tokens_kind_check",
    "ck_personal_access_tokens_kind_shape_check",
    "ck_mcp_oauth_clients_client_name_check",
    "ck_mcp_oauth_clients_redirect_uris_check",
    "ck_mcp_oauth_tokens_kind_check",
)


@pytest.mark.asyncio
async def test_migration_0083_mcp_oauth_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    user_id, project_id, client_id = uuid4(), uuid4(), uuid4()
    pat_id, connection_id, action_id = uuid4(), uuid4(), uuid4()
    session = migration_session

    async def schema() -> tuple[set[str], set[str], set[str]]:
        tables = set(
            (
                await session.execute(
                    text(
                        "SELECT table_name FROM information_schema.tables "
                        "WHERE table_schema = 'public' AND table_name = ANY(:t)"
                    ),
                    {"t": list(_OAUTH_TABLES)},
                )
            )
            .scalars()
            .all()
        )
        columns = set(
            (
                await session.execute(
                    text(
                        "SELECT column_name FROM information_schema.columns "
                        "WHERE table_schema = 'public' AND table_name = 'personal_access_tokens' "
                        "AND column_name IN ('kind', 'oauth_client_id')"
                    )
                )
            )
            .scalars()
            .all()
        )
        checks = set(
            (
                await session.execute(
                    text("SELECT conname FROM pg_constraint WHERE conname = ANY(:c)"),
                    {"c": list(_OAUTH_CHECKS)},
                )
            )
            .scalars()
            .all()
        )
        await session.rollback()
        return tables, columns, checks

    async def scalar(sql: str, **params: str) -> object:
        value = (await session.execute(text(sql), params)).scalar_one_or_none()
        await session.rollback()
        return value

    at_head = (set(_OAUTH_TABLES), {"kind", "oauth_client_id"}, set(_OAUTH_CHECKS))
    assert await schema() == at_head
    for sql in (
        "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES (:u,"
        " 'oauth-0083@test.local', '00000000-0000-0000-0000-000000000000',"
        " 'authenticated', 'authenticated')",
        "INSERT INTO public.profiles (id, email) VALUES (:u, 'oauth-0083@test.local')",
        "INSERT INTO public.projects (id, name, created_by_id, is_active)"
        " VALUES (:p, 'OAuth 0083 Project', :u, true)",
    ):
        await session.execute(text(sql), {"u": str(user_id), "p": str(project_id)})
    await session.commit()
    try:
        # A PAT row written without `kind` defaults to 'pat'.
        await session.execute(
            text(
                "INSERT INTO public.personal_access_tokens (id, user_id, name, token_prefix,"
                " token_hash, scope, expires_at) VALUES (:id, :u, 'pat', 'prumo_pat_x',"
                " 'hash-0083', 'read', now() + interval '1 day')"
            ),
            {"id": str(pat_id), "u": str(user_id)},
        )
        await session.execute(
            text(
                "INSERT INTO public.mcp_oauth_clients (client_id, client_name, redirect_uris,"
                " scope) VALUES (:c, 'Claude', ARRAY['https://claude.ai/cb'], 'read write')"
            ),
            {"c": str(client_id)},
        )
        await session.execute(
            text(
                "INSERT INTO public.personal_access_tokens (id, user_id, kind, oauth_client_id,"
                " name, scope, expires_at) VALUES (:id, :u, 'oauth', :c, 'Claude', 'read_write',"
                " now() + interval '90 days')"
            ),
            {"id": str(connection_id), "u": str(user_id), "c": str(client_id)},
        )
        await session.execute(
            text(
                "INSERT INTO public.agent_actions (id, token_id, user_id, project_id, tool,"
                " input, before, after, outcome, error_code) VALUES (:id, :tok, :u, :p,"
                " 'edit_template_draft', '{}'::jsonb, '{}'::jsonb, '{}'::jsonb, 'applied', NULL)"
            ),
            {
                "id": str(action_id),
                "tok": str(connection_id),
                "u": str(user_id),
                "p": str(project_id),
            },
        )
        await session.commit()
        assert (
            await scalar(
                "SELECT kind FROM public.personal_access_tokens WHERE id = :id", id=str(pat_id)
            )
            == "pat"
        )

        with pytest.raises(Exception, match="uq_personal_access_tokens_oauth_user_client"):
            await session.execute(
                text(
                    "INSERT INTO public.personal_access_tokens (id, user_id, kind, oauth_client_id,"
                    " name, scope, expires_at) VALUES (gen_random_uuid(), :u, 'oauth', :c, 'Claude', 'read',"
                    " now() + interval '90 days')"
                ),
                {"u": str(user_id), "c": str(client_id)},
            )
        await session.rollback()

        _run_alembic("downgrade", "0082_pat_project_scope", database_url=migration_db_url)
        try:
            assert await schema() == (set(), set(), set())
            assert (
                await scalar(
                    "SELECT count(*) FROM public.personal_access_tokens WHERE id = :id",
                    id=str(connection_id),
                )
                == 0
            )
            assert (
                await scalar(
                    "SELECT token_id IS NULL FROM public.agent_actions WHERE id = :id",
                    id=str(action_id),
                )
                is True
            )
            assert (
                await scalar(
                    "SELECT token_hash FROM public.personal_access_tokens WHERE id = :id",
                    id=str(pat_id),
                )
                == "hash-0083"
            )
        finally:
            _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await schema() == at_head
    finally:
        await session.rollback()
        await session.execute(
            text("DELETE FROM public.mcp_oauth_clients WHERE client_id = :c"), {"c": str(client_id)}
        )
        for sql in (
            "DELETE FROM public.projects WHERE id = :p",
            "DELETE FROM public.profiles WHERE id = :u",
            "DELETE FROM auth.users WHERE id = :u",
        ):
            await session.execute(text(sql), {"u": str(user_id), "p": str(project_id)})
        await session.commit()


@pytest.mark.asyncio
async def test_migration_0084_canonical_options_roundtrip(migration_db_url: str) -> None:
    """Data-only and forward-only: the downgrade is a no-op, and the upgrade
    re-runs cleanly over rows that are already canonical."""
    try:
        _run_alembic("downgrade", "0083_mcp_oauth", database_url=migration_db_url)
        assert "0083_mcp_oauth" in _run_alembic("current", database_url=migration_db_url)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert "(head)" in _run_alembic("current", database_url=migration_db_url)


@pytest.mark.asyncio
async def test_migration_0085_freeze_qa_rules_roundtrip(migration_db_url: str) -> None:
    """Data-only: the downgrade strips the rules keys, the re-upgrade
    backfills them again from the templates' current rules."""
    try:
        _run_alembic("downgrade", "0084_canonical_field_options", database_url=migration_db_url)
        assert "0084_canonical_field_options" in _run_alembic(
            "current", database_url=migration_db_url
        )
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert "(head)" in _run_alembic("current", database_url=migration_db_url)


_0086_INDEXES = (
    "idx_extraction_evidence_proposal_record_id",
    "idx_extraction_evidence_reviewer_decision_id",
    "idx_extraction_evidence_consensus_decision_id",
)
_0086_FKS = ("fk_hitl_configs_scope_project", "fk_hitl_configs_scope_template")
_0086_COLUMNS = ("scope_project_id", "scope_template_id")


@pytest.mark.asyncio
async def test_migration_0086_evidence_idx_hitl_fk_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Downgrade drops the evidence indexes, the scope FKs and columns; the
    re-upgrade deletes orphan configs of both scope kinds planted while
    downgraded and ties the surviving rows to their project or template."""
    user_id, project_id, template_id = uuid4(), uuid4(), uuid4()
    live_project_cfg, live_template_cfg = uuid4(), uuid4()
    orphan_project_cfg, orphan_template_cfg = uuid4(), uuid4()
    session = migration_session

    async def names(sql: str, values: tuple[str, ...]) -> set[str]:
        found = set((await session.execute(text(sql), {"n": list(values)})).scalars().all())
        await session.rollback()
        return found

    async def schema() -> tuple[set[str], set[str], set[str]]:
        return (
            await names(
                "SELECT indexname FROM pg_indexes WHERE indexname = ANY(:n)", _0086_INDEXES
            ),
            await names("SELECT conname FROM pg_constraint WHERE conname = ANY(:n)", _0086_FKS),
            await names(
                "SELECT column_name FROM information_schema.columns WHERE table_schema = 'public'"
                " AND table_name = 'extraction_hitl_configs' AND column_name = ANY(:n)",
                _0086_COLUMNS,
            ),
        )

    at_head = (set(_0086_INDEXES), set(_0086_FKS), set(_0086_COLUMNS))
    assert await schema() == at_head
    ids = {
        "u": str(user_id),
        "p": str(project_id),
        "t": str(template_id),
        "cp": str(live_project_cfg),
        "ct": str(live_template_cfg),
        "op": str(orphan_project_cfg),
        "ot": str(orphan_template_cfg),
    }
    try:
        _run_alembic("downgrade", "0085_freeze_qa_rules", database_url=migration_db_url)
        try:
            assert await schema() == (set(), set(), set())
            for sql in (
                "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES (:u,"
                " 'hitl-0086@test.local', '00000000-0000-0000-0000-000000000000',"
                " 'authenticated', 'authenticated')",
                "INSERT INTO public.profiles (id, email) VALUES (:u, 'hitl-0086@test.local')",
                "INSERT INTO public.projects (id, name, created_by_id, is_active)"
                " VALUES (:p, 'HITL 0086 Project', :u, true)",
                "INSERT INTO public.project_extraction_templates (id, project_id, name,"
                " framework, version, kind, schema, is_active, created_by) VALUES (:t, :p,"
                " 'hitl-0086-template', 'CUSTOM', '1.0', 'extraction', '{}'::jsonb, false, :u)",
                # Deferred invariant: every project template needs an active version.
                "INSERT INTO public.extraction_template_versions (id, project_template_id,"
                " version, schema, published_by, is_active) VALUES (gen_random_uuid(), :t, 1,"
                " '{\"entity_types\": []}'::jsonb, :u, true)",
                "INSERT INTO public.extraction_hitl_configs (id, scope_kind, scope_id,"
                " reviewer_count, consensus_rule) VALUES (:cp, 'project', :p, 2, 'majority'),"
                " (:ct, 'template', :t, 1, 'unanimous'), (:op, 'project', :op, 1, 'unanimous'),"
                " (:ot, 'template', :ot, 1, 'unanimous')",
            ):
                await session.execute(text(sql), ids)
            await session.commit()
        finally:
            _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert "(head)" in _run_alembic("current", database_url=migration_db_url)
        assert await schema() == at_head
        rows = {
            row.id: (row.scope_project_id, row.scope_template_id)
            for row in (
                await session.execute(
                    text(
                        "SELECT id, scope_project_id, scope_template_id"
                        " FROM public.extraction_hitl_configs WHERE id IN (:cp, :ct, :op, :ot)"
                    ),
                    ids,
                )
            ).all()
        }
        await session.rollback()
        assert rows == {
            live_project_cfg: (project_id, None),
            live_template_cfg: (None, template_id),
        }
    finally:
        await session.rollback()
        for sql in (
            "DELETE FROM public.extraction_hitl_configs WHERE id IN (:cp, :ct, :op, :ot)",
            "DELETE FROM public.project_extraction_templates WHERE id = :t",
            "DELETE FROM public.projects WHERE id = :p",
            "DELETE FROM public.profiles WHERE id = :u",
            "DELETE FROM auth.users WHERE id = :u",
        ):
            await session.execute(text(sql), ids)
        await session.commit()


_0087_TABLES = ("extraction_templates_global", "project_extraction_templates")
_0087_CHECKS = (
    "ck_extraction_templates_global_instrument",
    "ck_project_extraction_templates_instrument",
)


@pytest.mark.asyncio
async def test_migration_0087_template_instrument_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Both template tables gain a checked ``instrument`` column; the
    downgrade drops column and CHECK, the re-upgrade restores both.
    ``alembic check`` ignores CHECKs, so the names are asserted here."""
    session = migration_session

    async def schema() -> tuple[set[str], set[str]]:
        tables = set(
            (
                await session.execute(
                    text(
                        "SELECT table_name FROM information_schema.columns"
                        " WHERE table_schema = 'public' AND column_name = 'instrument'"
                        " AND table_name = ANY(:n)"
                    ),
                    {"n": list(_0087_TABLES)},
                )
            )
            .scalars()
            .all()
        )
        checks = set(
            (
                await session.execute(
                    text("SELECT conname FROM pg_constraint WHERE conname = ANY(:n)"),
                    {"n": list(_0087_CHECKS)},
                )
            )
            .scalars()
            .all()
        )
        await session.rollback()
        return tables, checks

    at_head = (set(_0087_TABLES), set(_0087_CHECKS))
    assert await schema() == at_head
    try:
        _run_alembic("downgrade", "0086_evidence_idx_hitl_fk", database_url=migration_db_url)
        assert await schema() == (set(), set())
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert "(head)" in _run_alembic("current", database_url=migration_db_url)
    assert await schema() == at_head


@pytest.mark.asyncio
async def test_migration_0088_protocol_revision_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``projects`` gains a checked ``protocol_revision`` counter; the
    downgrade drops column and CHECK, the re-upgrade restores both.
    ``alembic check`` ignores CHECKs, so the name is asserted here."""
    session = migration_session

    async def schema() -> tuple[bool, bool]:
        column = (
            await session.execute(
                text(
                    "SELECT 1 FROM information_schema.columns"
                    " WHERE table_schema = 'public' AND table_name = 'projects'"
                    " AND column_name = 'protocol_revision'"
                )
            )
        ).scalar_one_or_none() is not None
        check = (
            await session.execute(
                text("SELECT 1 FROM pg_constraint WHERE conname = 'ck_projects_protocol_revision'")
            )
        ).scalar_one_or_none() is not None
        await session.rollback()
        return column, check

    assert await schema() == (True, True)
    try:
        _run_alembic("downgrade", "0087_template_instrument", database_url=migration_db_url)
        assert await schema() == (False, False)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert "(head)" in _run_alembic("current", database_url=migration_db_url)
    assert await schema() == (True, True)


@pytest.mark.asyncio
async def test_migration_0089_evidence_content_version_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``extraction_evidence`` gains a nullable ``content_version`` and a
    partial index on ``article_file_id``; the downgrade drops both, the
    re-upgrade restores both."""
    session = migration_session

    async def schema() -> tuple[bool, str | None]:
        column = (
            await session.execute(
                text(
                    "SELECT 1 FROM information_schema.columns"
                    " WHERE table_schema = 'public' AND table_name = 'extraction_evidence'"
                    " AND column_name = 'content_version'"
                )
            )
        ).scalar_one_or_none() is not None
        indexdef = (
            await session.execute(
                text(
                    "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'"
                    " AND indexname = 'idx_extraction_evidence_article_file_id'"
                )
            )
        ).scalar_one_or_none()
        await session.rollback()
        return column, indexdef

    column, indexdef = await schema()
    assert column is True
    assert indexdef is not None and "WHERE (article_file_id IS NOT NULL)" in indexdef
    try:
        _run_alembic("downgrade", "0088_protocol_revision", database_url=migration_db_url)
        assert await schema() == (False, None)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert "(head)" in _run_alembic("current", database_url=migration_db_url)
    column, indexdef = await schema()
    assert column is True
    assert indexdef is not None and "WHERE (article_file_id IS NOT NULL)" in indexdef


_ENTITY_KEY_INDEXDEF = text(
    "SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'"
    " AND indexname = 'uq_extraction_instances_entity_key'"
)


@pytest.mark.asyncio
async def test_migration_0090_entity_key_unique_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """``uq_extraction_instances_entity_key`` holds one identity per
    coordinate, roots included (NULLS NOT DISTINCT), over keyed rows only;
    the downgrade drops it, the re-upgrade restores it. The partial WHERE is
    not compared by ``alembic check``, so this indexdef assertion is its guard."""
    session = migration_session

    async def indexdef() -> str | None:
        found = (await session.execute(_ENTITY_KEY_INDEXDEF)).scalar_one_or_none()
        await session.rollback()
        return found

    def assert_shape(found: str | None) -> None:
        assert found is not None
        assert found.startswith("CREATE UNIQUE INDEX")
        assert (
            "(article_id, entity_type_id, parent_instance_id, ((metadata ->> 'entity_key'::text)))"
            in found
        )
        assert "NULLS NOT DISTINCT" in found
        assert found.endswith("WHERE (metadata ? 'entity_key'::text)")

    assert_shape(await indexdef())
    try:
        _run_alembic("downgrade", "0089_evidence_content_version", database_url=migration_db_url)
        assert await indexdef() is None
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert "(head)" in _run_alembic("current", database_url=migration_db_url)
    assert_shape(await indexdef())


# --- 0090: duplicate entity_key heal ---
# Fixed fixture ids (0090-prefixed, hex-only) so assertions can name rows.
_EK_PROFILE = "00900000-0000-4000-8000-00000000000a"
_EK_PROJECT = "00900000-0000-4000-8000-00000000000b"
_EK_TEMPLATE = "00900000-0000-4000-8000-00000000000c"
_EK_ARTICLE = "00900000-0000-4000-8000-00000000000d"
_EK_SECTION = "00900000-0000-4000-8000-00000000000e"
_EK_KEEP = "00900000-0000-4000-8000-000000000001"
_EK_DUP2 = "00900000-0000-4000-8000-000000000002"
_EK_DUP3 = "00900000-0000-4000-8000-000000000003"

# Duplicates are only representable at 0089 (pre-index). created_at is
# staggered explicitly because it is the heal's rank key; the newest loser
# already carries a history entry the heal must append to, not replace.
_EK_FIXTURE_STATEMENTS = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_EK_PROFILE}', 'heal-0090@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_EK_PROFILE}', 'heal-0090@integration-test.prumo.local', 'Heal 0090')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_EK_PROJECT}', 'Heal 0090 Project', '{_EK_PROFILE}', true)",
    "INSERT INTO public.project_extraction_templates "
    "(id, project_id, name, framework, version, kind, schema, is_active, created_by) VALUES "
    f"('{_EK_TEMPLATE}', '{_EK_PROJECT}', 'heal-0090-template', 'CUSTOM', '1.0', "
    f"'extraction', '{{}}'::jsonb, true, '{_EK_PROFILE}')",
    "INSERT INTO public.extraction_template_versions "
    "(id, project_template_id, version, schema, published_by, is_active) VALUES "
    f"('00900000-0000-4000-8000-0000000000aa', '{_EK_TEMPLATE}', 1, "
    f"'{{\"entity_types\": []}}'::jsonb, '{_EK_PROFILE}', true)",
    "INSERT INTO public.articles (id, project_id, title, row_version) VALUES "
    f"('{_EK_ARTICLE}', '{_EK_PROJECT}', 'Heal 0090 Article', 1)",
    "INSERT INTO public.extraction_entity_types "
    "(id, project_template_id, name, label, cardinality, sort_order, entry_label) VALUES "
    f"('{_EK_SECTION}', '{_EK_TEMPLATE}', 'heal_models', 'Heal Models', 'many', 0, 'model')",
    "INSERT INTO public.extraction_instances "
    "(id, project_id, article_id, template_id, entity_type_id, parent_instance_id,"
    " label, sort_order, metadata, created_by, created_at) VALUES "
    f"('{_EK_KEEP}', '{_EK_PROJECT}', '{_EK_ARTICLE}', '{_EK_TEMPLATE}', '{_EK_SECTION}',"
    " NULL, 'Probe', 0, '{\"entity_key\": \"probe\"}'::jsonb,"
    f" '{_EK_PROFILE}', now() - interval '3 hours'), "
    f"('{_EK_DUP2}', '{_EK_PROJECT}', '{_EK_ARTICLE}', '{_EK_TEMPLATE}', '{_EK_SECTION}',"
    " NULL, 'probe', 1, '{\"entity_key\": \"probe\"}'::jsonb,"
    f" '{_EK_PROFILE}', now() - interval '2 hours'), "
    f"('{_EK_DUP3}', '{_EK_PROJECT}', '{_EK_ARTICLE}', '{_EK_TEMPLATE}', '{_EK_SECTION}',"
    ' NULL, \'PROBE\', 2, \'{"entity_key": "probe", "entity_key_history":'
    ' [{"who": "u", "when": "2026-01-01T00:00:00+00:00", "from": "old", "to": "probe"}]}\'::jsonb,'
    f" '{_EK_PROFILE}', now() - interval '1 hour')",
)
_EK_METADATA = text(
    "SELECT id::text, metadata FROM public.extraction_instances WHERE entity_type_id = :sid"
)


@pytest.mark.asyncio
async def test_migration_0090_heals_seeded_duplicates(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Three root holders of one key at one coordinate: the upgrade keeps
    the key on the oldest and moves it into each loser's key history (the
    trail is appended to, never replaced) before the index is built."""
    session = migration_session
    await session.rollback()
    _run_alembic("downgrade", "0089_evidence_content_version", database_url=migration_db_url)
    try:
        for statement in _EK_FIXTURE_STATEMENTS:
            await session.execute(text(statement))
        await session.commit()
    finally:
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    try:
        rows = dict((await session.execute(_EK_METADATA, {"sid": _EK_SECTION})).all())
        await session.rollback()
        assert set(rows) == {_EK_KEEP, _EK_DUP2, _EK_DUP3}
        assert rows[_EK_KEEP] == {"entity_key": "probe"}, "the oldest holder keeps its key"
        for loser in (_EK_DUP2, _EK_DUP3):
            assert "entity_key" not in rows[loser]
            last = rows[loser]["entity_key_history"][-1]
            assert last["who"] == "migration:0090_entity_key_unique"
            assert last["from"] == "probe"
            assert last["to"] is None
            assert re.fullmatch(r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00", last["when"])
        assert len(rows[_EK_DUP2]["entity_key_history"]) == 1
        history = rows[_EK_DUP3]["entity_key_history"]
        assert [entry["from"] for entry in history] == ["old", "probe"]
        assert (await session.execute(_ENTITY_KEY_INDEXDEF)).scalar_one_or_none() is not None
    finally:
        await session.rollback()
        await session.execute(
            text("DELETE FROM public.extraction_instances WHERE entity_type_id = :sid"),
            {"sid": _EK_SECTION},
        )
        await session.commit()


# --- 0091: ai_usage_ledger (backend-only, deny_all) ------------------------
_LEDGER_INDEXES = {
    "ix_ai_usage_ledger_project_created",
    "ix_ai_usage_ledger_owner_created",
    "ix_ai_usage_ledger_run_id",
    "ix_ai_usage_ledger_attempt_id",
    "ix_ai_usage_ledger_batch_id",
}
_LEDGER_INDEXES_AFTER_0091 = {"ix_ai_usage_ledger_agent_token_id"}  # 0093
_LEDGER_CHECKS = {
    "ck_ai_usage_ledger_key_scope",
    "ck_ai_usage_ledger_pass_kind",
    "ck_ai_usage_ledger_outcome",
    "ck_ai_usage_ledger_prompt_tokens_nonneg",
    "ck_ai_usage_ledger_completion_tokens_nonneg",
}


class _LedgerPosture(NamedTuple):
    exists: bool
    rls: bool
    policies: set[str]
    indexes: set[str]
    checks: set[str]


@pytest.mark.asyncio
async def test_migration_0091_ai_usage_ledger_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The ledger table, its five indexes, its CHECKs and the deny-all
    posture exist at head, go with the downgrade, and come back with the
    re-upgrade, REVOKE included (Supabase default privileges would
    otherwise re-grant the client roles)."""
    session = migration_session

    async def posture() -> _LedgerPosture:
        rls = (
            await session.execute(
                text(
                    "SELECT relrowsecurity FROM pg_class "
                    "WHERE oid = to_regclass('public.ai_usage_ledger')"
                )
            )
        ).scalar_one_or_none()
        policies = (
            await session.execute(
                text(
                    "SELECT policyname FROM pg_policies "
                    "WHERE schemaname = 'public' AND tablename = 'ai_usage_ledger'"
                )
            )
        ).scalars()
        indexes = (
            await session.execute(
                text(
                    "SELECT indexname FROM pg_indexes "
                    "WHERE schemaname = 'public' AND tablename = 'ai_usage_ledger'"
                )
            )
        ).scalars()
        checks = (
            await session.execute(
                text(
                    "SELECT conname FROM pg_constraint WHERE contype = 'c' "
                    "AND conrelid = to_regclass('public.ai_usage_ledger')"
                )
            )
        ).scalars()
        found = _LedgerPosture(
            exists=rls is not None,
            rls=bool(rls),
            policies=set(policies),
            indexes=set(indexes) - {"ai_usage_ledger_pkey"},
            checks=set(checks),
        )
        await session.rollback()
        return found

    at_head = _LedgerPosture(
        True, True, {"deny_all"}, _LEDGER_INDEXES | _LEDGER_INDEXES_AFTER_0091, _LEDGER_CHECKS
    )
    assert await posture() == at_head
    try:
        _run_alembic("downgrade", "0090_entity_key_unique", database_url=migration_db_url)
        assert await posture() == _LedgerPosture(False, False, set(), set(), set())
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == at_head
    for role in ("anon", "authenticated"):
        granted = (
            await session.execute(
                text("SELECT has_table_privilege(:role, 'public.ai_usage_ledger', 'SELECT')"),
                {"role": role},
            )
        ).scalar_one()
        await session.rollback()
        assert granted is False, f"{role} regained SELECT on ai_usage_ledger after re-upgrade"


@pytest.mark.asyncio
async def test_migration_0092_pat_ai_run_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The ``ai_run`` column and its lifetime CHECK exist at head, go with the
    downgrade and come back with the re-upgrade; a 90-day OAuth connection
    written before 0092 survives the upgrade with ``ai_run = false``."""
    user_id, client_id, connection_id = uuid4(), uuid4(), uuid4()
    session = migration_session

    async def schema() -> tuple[set[str], set[str]]:
        columns = set(
            (
                await session.execute(
                    text(
                        "SELECT column_name FROM information_schema.columns "
                        "WHERE table_schema = 'public' AND table_name = 'personal_access_tokens' "
                        "AND column_name = 'ai_run'"
                    )
                )
            )
            .scalars()
            .all()
        )
        checks = set(
            (
                await session.execute(
                    text(
                        "SELECT conname FROM pg_constraint WHERE contype = 'c' "
                        "AND conrelid = to_regclass('public.personal_access_tokens') "
                        "AND conname LIKE '%ai_run%'"
                    )
                )
            )
            .scalars()
            .all()
        )
        await session.rollback()
        return columns, checks

    at_head = ({"ai_run"}, {"ck_personal_access_tokens_ai_run_lifetime_check"})
    assert await schema() == at_head
    try:
        _run_alembic("downgrade", "0091_ai_usage_ledger", database_url=migration_db_url)
        try:
            assert await schema() == (set(), set())
            for sql in (
                "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES (:u,"
                " 'pat-0092@test.local', '00000000-0000-0000-0000-000000000000',"
                " 'authenticated', 'authenticated')",
                "INSERT INTO public.profiles (id, email) VALUES (:u, 'pat-0092@test.local')",
                "INSERT INTO public.mcp_oauth_clients (client_id, client_name, redirect_uris,"
                " scope) VALUES (:c, 'Claude', ARRAY['https://claude.ai/cb'], 'read write')",
                "INSERT INTO public.personal_access_tokens (id, user_id, kind, oauth_client_id,"
                " name, scope, expires_at) VALUES (:id, :u, 'oauth', :c, 'Claude', 'read_write',"
                " now() + interval '90 days')",
            ):
                await session.execute(
                    text(sql), {"u": str(user_id), "c": str(client_id), "id": str(connection_id)}
                )
            await session.commit()
        finally:
            _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await schema() == at_head
        ai_run = (
            await session.execute(
                text("SELECT ai_run FROM public.personal_access_tokens WHERE id = :id"),
                {"id": str(connection_id)},
            )
        ).scalar_one()
        await session.rollback()
        assert ai_run is False
    finally:
        await session.rollback()
        for sql in (
            "DELETE FROM public.personal_access_tokens WHERE id = :id",
            "DELETE FROM public.mcp_oauth_clients WHERE client_id = :c",
            "DELETE FROM public.profiles WHERE id = :u",
            "DELETE FROM auth.users WHERE id = :u",
        ):
            await session.execute(
                text(sql), {"u": str(user_id), "c": str(client_id), "id": str(connection_id)}
            )
        await session.commit()


# --- 0093: agent-origin batches ---------------------------------------------
_AGENT_BATCH_COLUMNS = {
    ("extraction_batches", "agent_token_id"),
    ("extraction_batches", "agent_engine"),
    ("extraction_batches", "agent_plan_digest"),
    ("ai_usage_ledger", "agent_token_id"),
}
_AGENT_BATCH_INDEXES = {
    "uq_extraction_batches_agent_plan_digest",
    "ix_extraction_batches_agent_token_id",
    "ix_extraction_batches_agent_project_created",
    "ix_ai_usage_ledger_agent_token_id",
}
_AGENT_BATCH_CONSTRAINTS = {
    ("ck_extraction_batches_agent_fields_check", "c", " "),
    ("extraction_batches_agent_token_id_fkey", "f", "n"),
    ("ai_usage_ledger_agent_token_id_fkey", "f", "n"),
}


@pytest.mark.asyncio
async def test_migration_0093_batch_agent_origin_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The agent columns, the CHECK, the three batch indexes (one unique),
    the ledger column and its index, and both SET NULL foreign keys exist at
    head, go with the downgrade to 0092 and come back with the re-upgrade."""
    session = migration_session

    async def schema() -> tuple[set[tuple[str, str]], set[str], set[tuple[str, str, str]]]:
        columns = {
            (row[0], row[1])
            for row in (
                await session.execute(
                    text(
                        "SELECT table_name, column_name FROM information_schema.columns "
                        "WHERE table_schema = 'public' "
                        "AND table_name IN ('extraction_batches', 'ai_usage_ledger') "
                        "AND column_name LIKE 'agent_%'"
                    )
                )
            ).all()
        }
        indexes = set(
            (
                await session.execute(
                    text(
                        "SELECT indexname FROM pg_indexes WHERE schemaname = 'public' "
                        "AND tablename IN ('extraction_batches', 'ai_usage_ledger') "
                        "AND indexname LIKE '%agent%'"
                    )
                )
            ).scalars()
        )
        constraints = {
            (row[0], row[1], row[2])
            for row in (
                await session.execute(
                    text(
                        "SELECT conname, contype::text, confdeltype::text FROM pg_constraint "
                        "WHERE conrelid IN (to_regclass('public.extraction_batches'), "
                        "to_regclass('public.ai_usage_ledger')) AND conname LIKE '%agent%'"
                    )
                )
            ).all()
        }
        await session.rollback()
        return columns, indexes, constraints

    at_head = (_AGENT_BATCH_COLUMNS, _AGENT_BATCH_INDEXES, _AGENT_BATCH_CONSTRAINTS)
    assert await schema() == at_head
    unique = (
        await session.execute(
            text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE indexname = 'uq_extraction_batches_agent_plan_digest'"
            )
        )
    ).scalar_one()
    await session.rollback()
    assert "UNIQUE" in unique and "agent_plan_digest IS NOT NULL" in unique
    try:
        _run_alembic("downgrade", "0092_pat_ai_run", database_url=migration_db_url)
        assert await schema() == (set(), set(), set())
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await schema() == at_head


# --- 0094: screening tables + sync-table write revoke --------------------------
_SCREENING_TABLES = ("screening_assignments", "screening_decisions", "screening_arbitrations")
_SYNC_TABLES = ("article_sync_runs", "article_sync_events")


class _ScreeningPosture(NamedTuple):
    rls: dict[str, bool | None]
    policies: dict[str, set[str]]
    triggers: set[tuple[str, str]]
    selected_fk: tuple[bool, bool] | None
    authenticated_select: dict[str, bool | None]
    sync_writes: dict[tuple[str, str, str], bool]


@pytest.mark.asyncio
async def test_migration_0094_screening_v1_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The three deny-all screening tables, their append-only triggers and
    the deferred composite FK exist at head, go with the downgrade to 0093
    (which hands ``authenticated`` its sync-table writes back, never anon)
    and come back with the re-upgrade, REVOKEs included."""
    session = migration_session

    async def posture() -> _ScreeningPosture:
        rls: dict[str, bool | None] = {}
        policies: dict[str, set[str]] = {}
        authenticated_select: dict[str, bool | None] = {}
        for table in _SCREENING_TABLES:
            rls[table] = (
                await session.execute(
                    text("SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass(:t)"),
                    {"t": f"public.{table}"},
                )
            ).scalar_one_or_none()
            policies[table] = set(
                (
                    await session.execute(
                        text(
                            "SELECT policyname FROM pg_policies "
                            "WHERE schemaname = 'public' AND tablename = :t"
                        ),
                        {"t": table},
                    )
                ).scalars()
            )
            authenticated_select[table] = (
                await session.execute(
                    text(
                        "SELECT CASE WHEN to_regclass(:t) IS NOT NULL "
                        "THEN has_table_privilege('authenticated', :t, 'SELECT') END"
                    ),
                    {"t": f"public.{table}"},
                )
            ).scalar_one()
        triggers = {
            (row[0], row[1])
            for row in (
                await session.execute(
                    text(
                        "SELECT tgrelid::regclass::text, tgname FROM pg_trigger "
                        "WHERE NOT tgisinternal AND tgrelid IN "
                        "(to_regclass('public.screening_decisions'), "
                        "to_regclass('public.screening_arbitrations'))"
                    )
                )
            ).all()
        }
        fk = (
            await session.execute(
                text(
                    "SELECT condeferrable, condeferred FROM pg_constraint "
                    "WHERE conname = 'fk_screening_arbitrations_selected_decision_match'"
                )
            )
        ).one_or_none()
        sync_writes = {
            (role, table, privilege): (
                await session.execute(
                    text("SELECT has_table_privilege(:r, :t, :p)"),
                    {"r": role, "t": f"public.{table}", "p": privilege},
                )
            ).scalar_one()
            for role in ("anon", "authenticated")
            for table in _SYNC_TABLES
            for privilege in ("INSERT", "UPDATE", "DELETE")
        }
        await session.rollback()
        return _ScreeningPosture(
            rls=rls,
            policies=policies,
            triggers=triggers,
            selected_fk=None if fk is None else (fk[0], fk[1]),
            authenticated_select=authenticated_select,
            sync_writes=sync_writes,
        )

    no_sync_writes = {
        (role, table, privilege): False
        for role in ("anon", "authenticated")
        for table in _SYNC_TABLES
        for privilege in ("INSERT", "UPDATE", "DELETE")
    }
    at_head = _ScreeningPosture(
        rls=dict.fromkeys(_SCREENING_TABLES, True),
        policies={table: {"deny_all"} for table in _SCREENING_TABLES},
        triggers={
            ("screening_decisions", "refuse_append_only_change"),
            ("screening_arbitrations", "refuse_append_only_change"),
            ("screening_decisions", "trg_screening_decisions_enter_full_text"),  # 0114
            ("screening_arbitrations", "trg_screening_arbitrations_enter_full_text"),  # 0114
        },
        selected_fk=(True, True),
        authenticated_select=dict.fromkeys(_SCREENING_TABLES, False),
        sync_writes=no_sync_writes,
    )
    at_0093 = _ScreeningPosture(
        rls=dict.fromkeys(_SCREENING_TABLES),
        policies={table: set() for table in _SCREENING_TABLES},
        triggers=set(),
        selected_fk=None,
        authenticated_select=dict.fromkeys(_SCREENING_TABLES),
        sync_writes={key: key[0] == "authenticated" for key in no_sync_writes},
    )
    assert await posture() == at_head
    try:
        _run_alembic("downgrade", "0093_batch_agent_origin", database_url=migration_db_url)
        assert await posture() == at_0093
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == at_head


# --- 0095: full-text phase and the not_retrieved decision ----------------------
_R96_PROFILE = "00960000-0000-4000-8000-00000000000a"
_R96_PROJECT = "00960000-0000-4000-8000-000000000001"
_R96_ARTICLES = (
    "00960000-0000-4000-8000-0000000000a1",
    "00960000-0000-4000-8000-0000000000a2",
)
_R96_TA, _R96_FT, _R96_TA_ARB = (
    "00960000-0000-4000-8000-0000000000b1",
    "00960000-0000-4000-8000-0000000000b2",
    "00960000-0000-4000-8000-0000000000b3",
)
_R96_TA_INCLUDE, _R96_FT_NOT_RETRIEVED = (
    "00960000-0000-4000-8000-0000000000c1",
    "00960000-0000-4000-8000-0000000000c2",
)
_R96_ARBITRATIONS = (
    "00960000-0000-4000-8000-0000000000d1",
    "00960000-0000-4000-8000-0000000000d2",
)
_R96_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R96_PROFILE}', 'ft-0095@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R96_PROFILE}', 'ft-0095@integration-test.prumo.local', 'FT 0095')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R96_PROJECT}', 'Full text 0095', '{_R96_PROFILE}', true)",
    *(
        f"INSERT INTO public.articles (id, project_id, title) VALUES "
        f"('{article}', '{_R96_PROJECT}', 'Article {article[-2:]}')"
        for article in _R96_ARTICLES
    ),
    "INSERT INTO public.screening_assignments (id, project_id, article_id, phase) VALUES "
    f"('{_R96_TA}', '{_R96_PROJECT}', '{_R96_ARTICLES[0]}', 'title_abstract'), "
    f"('{_R96_FT}', '{_R96_PROJECT}', '{_R96_ARTICLES[0]}', 'full_text'), "
    f"('{_R96_TA_ARB}', '{_R96_PROJECT}', '{_R96_ARTICLES[1]}', 'title_abstract') "
    "ON CONFLICT (project_id, article_id, phase) DO UPDATE SET id = EXCLUDED.id",
    "INSERT INTO public.screening_decisions (id, assignment_id, reviewer_id, decision) VALUES "
    f"('{_R96_TA_INCLUDE}', '{_R96_TA}', '{_R96_PROFILE}', 'include'), "
    f"('{_R96_FT_NOT_RETRIEVED}', '{_R96_FT}', '{_R96_PROFILE}', 'not_retrieved')",
    "INSERT INTO public.screening_arbitrations "
    "(id, assignment_id, decision, selected_decision_id, decided_by) VALUES "
    f"('{_R96_ARBITRATIONS[0]}', '{_R96_TA_ARB}', 'not_retrieved', NULL, '{_R96_PROFILE}'), "
    f"('{_R96_ARBITRATIONS[1]}', '{_R96_FT}', 'include', '{_R96_FT_NOT_RETRIEVED}', "
    f"'{_R96_PROFILE}')",
)
_R96_COUNTS = text(
    "SELECT "
    "(SELECT count(*) FROM public.screening_assignments WHERE project_id = :pid), "
    "(SELECT count(*) FROM public.screening_assignments "
    " WHERE project_id = :pid AND phase = 'full_text'), "
    "(SELECT count(*) FROM public.screening_decisions d "
    " JOIN public.screening_assignments a ON a.id = d.assignment_id "
    " WHERE a.project_id = :pid AND d.decision = 'not_retrieved'), "
    "(SELECT count(*) FROM public.screening_decisions d "
    " JOIN public.screening_assignments a ON a.id = d.assignment_id "
    " WHERE a.project_id = :pid AND d.decision = 'include'), "
    "(SELECT count(*) FROM public.screening_arbitrations r "
    " JOIN public.screening_assignments a ON a.id = r.assignment_id "
    " WHERE a.project_id = :pid)"
)
_R96_FT_INSERT = text(
    "INSERT INTO public.screening_assignments (project_id, article_id, phase) "
    "VALUES (:pid, :aid, 'full_text')"
)


@pytest.mark.asyncio
async def test_0096_screening_full_text_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the full-text phase and ``not_retrieved`` are accepted; the downgrade to
    0095 (duplicate verdicts) removes every full-text assignment, every ``not_retrieved``
    decision and ruling (and a ruling that selected one) and keeps the title/abstract
    include; the CHECKs are narrowed again; the re-upgrade widens them."""
    session = migration_session
    params = {"pid": _R96_PROJECT, "aid": _R96_ARTICLES[1]}
    for stmt in _R96_SEED:
        await session.execute(text(stmt))
    await session.commit()
    # (assignments, full_text assignments, not_retrieved decisions, include decisions, rulings)
    seeded = (3, 1, 1, 1, 2)
    assert tuple((await session.execute(_R96_COUNTS, params)).one()) == seeded
    await session.rollback()

    try:
        _run_alembic("downgrade", "0095_article_duplicate_verdicts", database_url=migration_db_url)
        assert tuple((await session.execute(_R96_COUNTS, params)).one()) == (2, 0, 0, 1, 0)
        with pytest.raises(IntegrityError, match="ck_screening_assignments_phase"):
            await session.execute(_R96_FT_INSERT, params)
        await session.rollback()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    await session.execute(_R96_FT_INSERT, params)
    await session.commit()
    # Beside it, the one 0114 gives the kept record.
    assert (await session.execute(_R96_COUNTS, params)).one()[1] == 2
    await session.rollback()


# --- 0098: external selections -------------------------------------------------
_EXTERNAL_POSTURE = text(
    "SELECT to_regclass('public.external_selections') IS NOT NULL, "
    "(SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.external_selections')), "
    "COALESCE((SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies "
    "WHERE schemaname = 'public' AND tablename = 'external_selections'), ARRAY[]::text[]), "
    "CASE WHEN to_regclass('public.external_selections') IS NOT NULL "
    "THEN has_table_privilege('authenticated', 'public.external_selections', 'INSERT') END"
)


@pytest.mark.asyncio
async def test_0098_external_selections_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the table exists with RLS on, ONE member-read policy and no client INSERT;
    the downgrade to 0097 drops it (rows included); the re-upgrade restores the posture."""
    session = migration_session
    expected = (True, True, ["external_selections_select"], False)

    async def posture() -> tuple[object, ...]:
        row = tuple((await session.execute(_EXTERNAL_POSTURE)).one())
        await session.rollback()
        return row

    assert await posture() == expected
    try:
        _run_alembic("downgrade", "0097_project_protocol_metadata", database_url=migration_db_url)
        assert (await posture())[0] is False
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == expected


# --- 0099: AI pre-screening ---------------------------------------------------
_R99_PROFILE = "00990000-0000-4000-8000-00000000000a"
_R99_PROJECT = "00990000-0000-4000-8000-000000000001"
_R99_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R99_PROFILE}', 'ai-0099@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R99_PROFILE}', 'ai-0099@integration-test.prumo.local', 'AI 0099')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R99_PROJECT}', 'AI 0099', '{_R99_PROFILE}', true)",
    "INSERT INTO public.ai_usage_ledger (project_id, provider, model, pass_kind, "
    "prompt_version, prompt_tokens, completion_tokens, outcome) VALUES "
    f"('{_R99_PROJECT}', 'openai', 'm', 'screen', 'v1', 1, 1, 'ok'), "
    f"('{_R99_PROJECT}', 'openai', 'm', 'extract', 'v1', 1, 1, 'ok')",
)
_R99_LEDGER = text(
    "SELECT count(*) FILTER (WHERE pass_kind = 'screen'), count(*) "
    "FROM public.ai_usage_ledger WHERE project_id = :pid"
)
_R99_STATE = text(
    "SELECT to_regclass('public.screening_ai_suggestions') IS NOT NULL, "
    "to_regclass('public.screening_ai_runs') IS NOT NULL, "
    "(SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
    " AND column_name IN ('ai_suggestion_id', 'ai_visible_at_decision') "
    " AND table_name IN ('screening_decisions', 'screening_arbitrations')), "
    "(SELECT pg_get_constraintdef(oid) FROM pg_constraint "
    " WHERE conname = 'ck_ai_usage_ledger_pass_kind') LIKE '%''screen''%'"
)


@pytest.mark.asyncio
async def test_0099_screening_ai_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the AI tables, the four decision/ruling columns and the ``screen`` pass kind
    exist; the downgrade to 0098 drops them, deletes the ``screen`` ledger rows (keeping the
    others) and narrows the CHECK; the re-upgrade restores all of it."""
    session = migration_session
    params = {"pid": _R99_PROJECT}
    for stmt in _R99_SEED:
        await session.execute(text(stmt))
    await session.commit()
    assert tuple((await session.execute(_R99_STATE)).one()) == (True, True, 4, True)
    assert tuple((await session.execute(_R99_LEDGER, params)).one()) == (1, 2)
    await session.rollback()

    try:
        _run_alembic("downgrade", "0098_external_selections", database_url=migration_db_url)
        assert tuple((await session.execute(_R99_STATE)).one()) == (False, False, 0, False)
        assert tuple((await session.execute(_R99_LEDGER, params)).one()) == (0, 1)
        await session.rollback()
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)

    assert tuple((await session.execute(_R99_STATE)).one()) == (True, True, 4, True)
    await session.rollback()


# --- 0100: related publications -------------------------------------------------
_STUDIES_POSTURE = text(
    "SELECT t.name, to_regclass('public.' || t.name) IS NOT NULL, "
    "COALESCE((SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.' || t.name)), "
    "false), "
    "COALESCE((SELECT array_agg(policyname::text ORDER BY policyname) FROM pg_policies "
    "WHERE schemaname = 'public' AND tablename = t.name), ARRAY[]::text[]), "
    "CASE WHEN to_regclass('public.' || t.name) IS NOT NULL "
    "THEN has_table_privilege('authenticated', 'public.' || t.name, 'INSERT') END "
    "FROM unnest(ARRAY['studies', 'study_reports', 'study_overlap_flags']) AS t(name) "
    "ORDER BY t.name"
)


@pytest.mark.asyncio
async def test_0100_related_publications_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the three tables exist with RLS on, ONE member-read policy each and no client
    INSERT; the downgrade to 0099 drops them (rows included); the re-upgrade restores it."""
    session = migration_session
    expected = [
        ("studies", True, True, ["studies_select"], False),
        ("study_overlap_flags", True, True, ["study_overlap_flags_select"], False),
        ("study_reports", True, True, ["study_reports_select"], False),
    ]

    async def posture() -> list[tuple[object, ...]]:
        rows = [tuple(row) for row in (await session.execute(_STUDIES_POSTURE)).all()]
        await session.rollback()
        return rows

    assert await posture() == expected
    try:
        _run_alembic("downgrade", "0099_screening_ai", database_url=migration_db_url)
        assert [row[1] for row in await posture()] == [False, False, False]
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await posture() == expected


# --- 0101: analysis roles --------------------------------------------------------
_ROLE_STATE = text(
    "SELECT (SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
    " AND table_name = 'extraction_fields' AND column_name IN ('analysis_role', 'measure')), "
    "(SELECT array_agg(conname::text || ':' || convalidated::text ORDER BY conname) "
    " FROM pg_constraint WHERE conrelid = 'public.extraction_fields'::regclass "
    " AND conname IN ('ck_extraction_fields_analysis_role_enum', "
    "                 'ck_extraction_fields_measure_len'))"
)


@pytest.mark.asyncio
async def test_0101_analysis_roles_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head both columns and both CHECKs exist and are VALIDATED (added NOT VALID, then
    validated); the downgrade to 0100 drops them; the re-upgrade restores all of it."""
    session = migration_session
    expected = (
        2,
        [
            "ck_extraction_fields_analysis_role_enum:true",
            "ck_extraction_fields_measure_len:true",
        ],
    )

    async def state() -> tuple[object, ...]:
        row = tuple((await session.execute(_ROLE_STATE)).one())
        await session.rollback()
        return row

    assert await state() == expected
    try:
        _run_alembic("downgrade", "0100_related_publications", database_url=migration_db_url)
        assert await state() == (0, None)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await state() == expected


_PRIVILEGE_STATE = text(
    "SELECT "
    "(SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname = 'deny_all' "
    " AND tablename IN ('extraction_attempts', 'extraction_batches', 'extraction_batch_items')), "
    "has_function_privilege('anon', 'public.set_updated_at()', 'EXECUTE'), "
    "has_function_privilege('authenticated', 'public.refuse_append_only_change()', 'EXECUTE'), "
    "has_table_privilege('authenticated', 'public.alembic_version', 'SELECT')"
)


@pytest.mark.asyncio
async def test_0102_default_privileges_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the three tables carry a deny_all policy, the trigger functions and
    ``alembic_version`` are closed to client roles; 0101 has them open; re-upgrade re-closes."""
    session = migration_session
    closed = (3, False, False, False)

    async def state() -> tuple[object, ...]:
        row = tuple((await session.execute(_PRIVILEGE_STATE)).one())
        await session.rollback()
        return row

    assert await state() == closed
    try:
        _run_alembic("downgrade", "0101_analysis_roles", database_url=migration_db_url)
        assert await state() == (0, True, True, True)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await state() == closed


_ARTICLE_FILE_POLICIES = text(
    "SELECT polname, polcmd::text, coalesce(pg_get_expr(polqual, polrelid), ''), "
    "coalesce(pg_get_expr(polwithcheck, polrelid), '') FROM pg_policy "
    "WHERE (polrelid = 'public.article_files'::regclass AND polname = 'article_files_delete') "
    "OR (polrelid = 'storage.objects'::regclass AND polname IN ("
    "'Authenticated users can upload article files', 'Members can update article files', "
    "'Members can delete article files')) ORDER BY polname"
)


@pytest.mark.asyncio
async def test_0103_article_file_reviewer_rls_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the four article-file write policies ask for a reviewer (the storage
    INSERT reads the project from the key); 0102 has the 0003 member / any-user
    predicates, exactly; re-upgrade restores head."""
    session = migration_session

    async def policies() -> dict[str, tuple[str, str, str]]:
        rows = (await session.execute(_ARTICLE_FILE_POLICIES)).all()
        await session.rollback()
        return {str(r[0]): (str(r[1]), str(r[2]), str(r[3])) for r in rows}

    heads = await policies()
    assert len(heads) == 4
    for name, (_cmd, qual, check) in heads.items():
        assert "is_project_reviewer" in qual + check, name
        assert "is_project_member" not in qual + check, name
    upload = heads["Authenticated users can upload article files"]
    assert upload[0] == "a" and "split_part" in upload[2] and "[0-9a-f]{8}" in upload[2]
    try:
        _run_alembic("downgrade", "0102_default_privileges", database_url=migration_db_url)
        olds = await policies()
        assert set(olds) == set(heads)
        for name, (_cmd, qual, check) in olds.items():
            if name == "Authenticated users can upload article files":
                assert "auth.uid() IS NOT NULL" in check and "is_project_" not in check
            else:
                assert "is_project_member" in qual + check, name
                assert "is_project_reviewer" not in qual + check, name
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await policies() == heads


_TOUCHED = (
    "'articles', 'article_annotations', 'article_boxes', 'article_highlights', "
    "'article_author_links', 'article_authors', 'extraction_instances', 'extraction_runs'"
)
_ARTICLE_WRITE_POLICIES = text(
    "SELECT tablename, policyname FROM pg_policies "
    f"WHERE schemaname = 'public' AND cmd <> 'SELECT' AND tablename IN ({_TOUCHED}) "
    "AND (coalesce(qual, '') || coalesce(with_check, '')) ~ :pattern ORDER BY 1, 2"
)
# Role list and WITH CHECK presence of every write policy on the touched tables.
_ARTICLE_WRITE_SHAPE = text(
    "SELECT p.tablename, p.policyname, "
    "CASE WHEN pp.polroles = '{0}' THEN 'public' ELSE (SELECT string_agg(rolname, ',' "
    "ORDER BY rolname) FROM pg_roles WHERE oid = ANY (pp.polroles)) END, "
    "pp.polwithcheck IS NOT NULL FROM pg_policies p JOIN pg_policy pp "
    "ON pp.polname = p.policyname AND pp.polrelid = format('public.%I', p.tablename)::regclass "
    f"WHERE p.schemaname = 'public' AND p.cmd <> 'SELECT' AND p.tablename IN ({_TOUCHED}) "
    "ORDER BY 1, 2"
)
_AUTHENTICATED_ONLY = {
    "article_author_links_insert",
    "article_author_links_update",
    "article_author_links_delete",
    "article_authors_update",
    "article_authors_delete",
}


@pytest.mark.asyncio
async def test_0104_article_write_reviewer_rls_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head no article-side write policy asks for plain membership (the manager
    DELETE policies stay); 0103 has the member predicates, so a viewer's write is
    allowed again; every policy keeps its baseline role list in both directions and
    every INSERT/UPDATE policy of the head states a WITH CHECK; re-upgrade restores head."""
    session = migration_session

    async def policies(pattern: str) -> list[tuple[str, str]]:
        rows = (await session.execute(_ARTICLE_WRITE_POLICIES, {"pattern": pattern})).all()
        await session.rollback()
        return [(str(r[0]), str(r[1])) for r in rows]

    async def shape() -> list[tuple[str, str, str, bool]]:
        rows = (await session.execute(_ARTICLE_WRITE_SHAPE)).all()
        await session.rollback()
        return [(str(r[0]), str(r[1]), str(r[2]), bool(r[3])) for r in rows]

    def roles_ok(rows: list[tuple[str, str, str, bool]]) -> None:
        assert len(rows) == 22
        for _table, name, roles, _check in rows:
            assert roles == ("authenticated" if name in _AUTHENTICATED_ONLY else "public"), name

    member = "is_project_member|project_members"
    assert await policies(member) == []
    reviewer = await policies("is_project_reviewer")
    assert len(reviewer) == 19
    head_shape = await shape()
    roles_ok(head_shape)
    for _table, name, _roles, has_check in head_shape:
        if name.endswith(("_insert", "_update")):
            assert has_check, name
    try:
        _run_alembic("downgrade", "0103_article_file_reviewer_rls", database_url=migration_db_url)
        assert await policies(member) != []
        assert await policies("is_project_reviewer") == []
        old_shape = await shape()
        roles_ok(old_shape)
        assert [r[:3] for r in old_shape] == [r[:3] for r in head_shape]
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await policies("is_project_reviewer") == reviewer
    assert await shape() == head_shape


_PROTOCOL_VERSIONS_STATE = text(
    "SELECT to_regclass('public.protocol_versions') IS NOT NULL, "
    "coalesce((SELECT relrowsecurity FROM pg_class "
    "WHERE oid = to_regclass('public.protocol_versions')), false), "
    "(SELECT array_agg(polname::text ORDER BY polname) FROM pg_policy "
    "WHERE polrelid = to_regclass('public.protocol_versions')), "
    "to_regprocedure('public.refuse_protocol_version_change()') IS NOT NULL"
)


@pytest.mark.asyncio
async def test_0105_protocol_versions_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the table is closed by RLS (one ``deny_all`` policy) and its trigger function
    exists; 0104 has neither; re-upgrade restores the same state."""
    session = migration_session

    async def state() -> tuple[object, ...]:
        row = tuple((await session.execute(_PROTOCOL_VERSIONS_STATE)).one())
        await session.rollback()
        return row

    head = await state()
    assert head == (True, True, ["deny_all"], True)
    try:
        _run_alembic("downgrade", "0104_article_write_reviewer_rls", database_url=migration_db_url)
        assert await state() == (False, False, None, False)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await state() == head


# --- 0106: protocol drafts --------------------------------------------------------
_R106_PROFILE = "01060000-0000-4000-8000-000000000001"
_R106_PROJECT = "01060000-0000-4000-8000-000000000002"
_R106_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R106_PROFILE}', 'draft-0106@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R106_PROFILE}', 'draft-0106@integration-test.prumo.local', 'Draft 0106')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R106_PROJECT}', 'Draft 0106', '{_R106_PROFILE}', true)",
    "INSERT INTO public.ai_usage_ledger (project_id, provider, model, pass_kind, "
    "prompt_version, prompt_tokens, completion_tokens, outcome) VALUES "
    f"('{_R106_PROJECT}', 'openai', 'm', 'draft', 'v1', 1, 1, 'ok'), "
    f"('{_R106_PROJECT}', 'openai', 'm', 'extract', 'v1', 1, 1, 'ok')",
    "INSERT INTO public.protocol_drafts (id, project_id, created_by, request_id, source, "
    "input_text, engine, prompt, seen_version, deadline) VALUES (gen_random_uuid(), "
    f"'{_R106_PROJECT}', '{_R106_PROFILE}', gen_random_uuid(), 'idea', 'a question', '{{}}', '{{}}', 0, "
    "clock_timestamp())",
    "INSERT INTO public.protocol_draft_uses (draft_id, user_id) VALUES "
    f"(gen_random_uuid(), '{_R106_PROFILE}')",
)
_R106_LEDGER = text(
    "SELECT count(*) FILTER (WHERE pass_kind = 'draft'), count(*) "
    "FROM public.ai_usage_ledger WHERE project_id = :pid"
)
_R106_STATE = text(
    "SELECT to_regclass('public.protocol_drafts') IS NOT NULL, "
    "coalesce((SELECT relrowsecurity FROM pg_class "
    "WHERE oid = to_regclass('public.protocol_drafts')), false), "
    "(SELECT array_agg(polname::text ORDER BY polname) FROM pg_policy "
    "WHERE polrelid = to_regclass('public.protocol_drafts')), "
    "(SELECT pg_get_constraintdef(oid) LIKE '%''draft''%' AND convalidated FROM pg_constraint "
    " WHERE conname = 'ck_ai_usage_ledger_pass_kind'), "
    "(SELECT relrowsecurity FROM pg_class "
    "WHERE oid = to_regclass('public.protocol_draft_uses')), "
    "(SELECT array_agg(polname::text ORDER BY polname) FROM pg_policy "
    "WHERE polrelid = to_regclass('public.protocol_draft_uses'))"
)


@pytest.mark.asyncio
async def test_0106_protocol_drafts_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head the drafts table and the uses table are closed by RLS (one ``deny_all`` policy each) and the ledger
    takes the ``draft`` pass kind; the downgrade to 0105 drops both (a row in
    each), deletes the ``draft`` ledger rows (keeping the others) and narrows the CHECK; the re-upgrade
    restores all of it."""
    session = migration_session
    params = {"pid": _R106_PROJECT}

    async def state() -> tuple[object, ...]:
        row = tuple((await session.execute(_R106_STATE)).one())
        await session.rollback()
        return row

    async def ledger() -> tuple[object, ...]:
        row = tuple((await session.execute(_R106_LEDGER, params)).one())
        await session.rollback()
        return row

    for stmt in _R106_SEED:
        await session.execute(text(stmt))
    await session.commit()
    head = (True, True, ["deny_all"], True, True, ["deny_all"])
    assert await state() == head
    assert await ledger() == (1, 2)

    try:
        _run_alembic("downgrade", "0105_protocol_versions", database_url=migration_db_url)
        assert await state() == (False, False, None, False, None, None)
        assert await ledger() == (0, 1)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await state() == head


# --- 0107: duplicate rules ----------------------------------------------------
_R107_PROFILE = "01070000-0000-4000-8000-00000000000a"
_R107_PROJECT = "01070000-0000-4000-8000-000000000001"
_R107_ARTICLES = tuple(f"01070000-0000-4000-8000-0000000000a{n}" for n in (1, 2, 3))
_R107_ASSIGNMENT = "01070000-0000-4000-8000-0000000000b1"
_R107_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R107_PROFILE}', 'dedup-0107@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R107_PROFILE}', 'dedup-0107@integration-test.prumo.local', 'Dedup 0107')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R107_PROJECT}', 'Dedup 0107', '{_R107_PROFILE}', true)",
    *(
        "INSERT INTO public.articles (id, project_id, title) VALUES "
        f"('{article}', '{_R107_PROJECT}', 'Record {article[-2:]}')"
        for article in _R107_ARTICLES
    ),
    "INSERT INTO public.screening_assignments (id, project_id, article_id, phase) VALUES "
    f"('{_R107_ASSIGNMENT}', '{_R107_PROJECT}', '{_R107_ARTICLES[0]}', 'title_abstract') "
    "ON CONFLICT (project_id, article_id, phase) DO UPDATE SET id = EXCLUDED.id",
    "INSERT INTO public.screening_decisions (assignment_id, reviewer_id, decision) VALUES "
    f"('{_R107_ASSIGNMENT}', '{_R107_PROFILE}', 'include')",
    "INSERT INTO public.article_duplicate_verdicts "
    "(project_id, article_id, kept_article_id, verdict, basis, decided_by) VALUES "
    f"('{_R107_PROJECT}', '{_R107_ARTICLES[1]}', '{_R107_ARTICLES[0]}', 'duplicate', 'title', "
    f"'{_R107_PROFILE}')",
)
_R107_RULE_ROW = text(
    "INSERT INTO public.article_duplicate_verdicts (project_id, article_id, kept_article_id, "
    "verdict, basis, decided_by, rule, rule_version, score) "
    f"VALUES ('{_R107_PROJECT}', '{_R107_ARTICLES[2]}', '{_R107_ARTICLES[0]}', 'duplicate', "
    "'pmid', CAST(:decided_by AS uuid), CAST(:rule AS text), 1, 1.0)"
)
# (assignments, decisions, person verdicts, all verdicts); 0114 gives each article its
# title/abstract assignment and the include its full-text one
_R107_COUNTS = text(
    "SELECT "
    "(SELECT count(*) FROM public.screening_assignments WHERE project_id = :pid), "
    "(SELECT count(*) FROM public.screening_decisions d "
    " JOIN public.screening_assignments a ON a.id = d.assignment_id WHERE a.project_id = :pid), "
    "(SELECT count(*) FROM public.article_duplicate_verdicts "
    " WHERE project_id = :pid AND decided_by IS NOT NULL), "
    "(SELECT count(*) FROM public.article_duplicate_verdicts WHERE project_id = :pid)"
)
_R107_STATE = text(
    "SELECT "
    "(SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
    " AND table_name = 'article_duplicate_verdicts' "
    " AND column_name IN ('rule', 'rule_version', 'score')), "
    "(SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' "
    " AND table_name = 'article_duplicate_verdicts' AND column_name = 'decided_by'), "
    "(SELECT count(*) FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace "
    " AND c.relname IN ('article_duplicate_pairs', 'article_duplicate_checks') "
    " AND c.relrowsecurity), "
    "(SELECT count(*) FROM pg_policies WHERE schemaname = 'public' AND policyname = 'deny_all' "
    " AND tablename IN ('article_duplicate_pairs', 'article_duplicate_checks')), "
    "(SELECT count(*) FROM information_schema.role_table_grants WHERE table_schema = 'public' "
    " AND table_name IN ('article_duplicate_pairs', 'article_duplicate_checks') "
    " AND grantee IN ('anon', 'authenticated'))"
)


@pytest.mark.asyncio
async def test_0107_duplicate_rules_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """At head a verdict has one author, a person or a rule, and the two new tables are
    closed to client roles; the downgrade to 0106 deletes the rule rows only (the
    assignment, its decision and the person's verdict stay) and restores ``decided_by``."""
    session = migration_session
    params = {"pid": _R107_PROJECT}
    head = (3, "YES", 2, 2, 0)

    async def one(statement: object) -> tuple[object, ...]:
        row = tuple((await session.execute(statement, params)).one())
        await session.rollback()
        return row

    for stmt in _R107_SEED:
        await session.execute(text(stmt))
    await session.commit()
    assert await one(_R107_STATE) == head

    for author in (
        {"decided_by": _R107_PROFILE, "rule": "pmid"},
        {"decided_by": None, "rule": None},
    ):
        with pytest.raises(IntegrityError, match="ck_article_duplicate_verdicts_one_author"):
            await session.execute(_R107_RULE_ROW, author)
        await session.rollback()
    await session.execute(_R107_RULE_ROW, {"decided_by": None, "rule": "pmid"})
    await session.commit()
    assert await one(_R107_COUNTS) == (4, 1, 1, 2)

    try:
        _run_alembic("downgrade", "0106_protocol_drafts", database_url=migration_db_url)
        assert await one(_R107_STATE) == (0, "NO", 0, 0, 0)
        assert await one(_R107_COUNTS) == (4, 1, 1, 1)
    finally:
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await one(_R107_STATE) == head
    assert await one(_R107_COUNTS) == (4, 1, 1, 1)


# --- 0109: search runs --------------------------------------------------------
_R109_PROFILE = "01090000-0000-4000-8000-000000000001"
_R109_PROJECT = "01090000-0000-4000-8000-000000000002"
_R109_SHA = "c" * 64
_R109_IMPORT = "01090000-0000-4000-8000-000000000003"
_R109_FILE = {"file": {"name": "a.ris", "sha256": _R109_SHA, "import_id": _R109_IMPORT}}
_R109_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R109_PROFILE}', 'search-0109@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R109_PROFILE}', 'search-0109@integration-test.prumo.local', 'Search 0109')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R109_PROJECT}', 'Search 0109', '{_R109_PROFILE}', true)",
)
# label -> (source, status, total_received, failure_summary), all written at 0108.
_R109_OLD: dict[str, tuple[str, str, int, dict[str, object] | None]] = {
    "completed": ("ris", "completed", 1, _R109_FILE),
    "running": ("ris", "running", 1000, _R109_FILE),
    "pubmed": ("pubmed", "failed", 0, {"error_code": "NCBI_UNAVAILABLE"}),
    "zotero": ("zotero", "completed", 0, {"truncated_at": 1000}),
    "bare": ("ris", "completed", 3, None),
}
_R109_COPIED = ("completed", "running")
_R109_RUN = text(
    "INSERT INTO public.article_sync_runs "
    "(id, project_id, requested_by_user_id, started_at, status, source, total_received, "
    "persisted, updated, skipped, failed, removed_at_source, reactivated, failure_summary) "
    "VALUES (gen_random_uuid(), :pid, :uid, now(), :status, :source, :total, "
    "0, 0, 0, 0, 0, 0, CAST(:summary AS jsonb)) RETURNING id"
)
_R109_LINK = text(
    "WITH search AS (INSERT INTO public.search_runs "
    "(project_id, created_by, source, kind, searched_on, query_origin) "
    "VALUES (:p, :u, 'embase', 'database', '2026-01-02', 'not_recorded') RETURNING id) "
    "UPDATE public.article_sync_runs r SET search_run_id = search.id FROM search WHERE r.id = :i"
)
_R109_EVENTS = text(
    "INSERT INTO public.article_sync_events "
    "(id, project_id, sync_run_id, status, processed_at, event_payload) "
    "SELECT gen_random_uuid(), :pid, :run, 'inserted', now(), "
    "jsonb_build_object('position', n) FROM generate_series(0, 499) AS n"
)
_R109_STATE = text(
    "SELECT to_regclass('public.search_runs') IS NOT NULL, "
    "(SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
    " AND ((table_name = 'article_sync_runs' "
    "       AND column_name IN ('search_run_id', 'file_name', 'file_sha256')) "
    "  OR (table_name = 'article_sync_events' AND column_name = 'source_record_id'))), "
    "(SELECT count(*) FROM pg_indexes WHERE schemaname = 'public' AND indexname IN ("
    " 'ix_article_sync_runs_project_search', 'ix_article_sync_events_article_id', "
    " 'ix_article_sync_events_project_record'))"
)


@pytest.mark.asyncio
async def test_0109_search_runs_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The upgrade copies a RIS run's file name and hash into columns and keeps the JSON keys
    (the old container still reads them); the downgrade puts back into the JSON only what the
    new code wrote in the columns alone, and drops the table, columns and indexes."""
    session = migration_session
    ids: dict[str, UUID] = {}

    async def schema() -> tuple[object, ...]:
        row = tuple((await session.execute(_R109_STATE)).one())
        await session.rollback()
        return row

    async def summaries() -> dict[str, object]:
        query = text(
            "SELECT id, failure_summary FROM public.article_sync_runs WHERE project_id = :p"
        )
        rows = dict((await session.execute(query, {"p": _R109_PROJECT})).all())
        await session.rollback()
        return {label: rows[run_id] for label, run_id in ids.items()}

    async def columns() -> dict[str, tuple[object, object]]:
        query = text(
            "SELECT id, file_name, file_sha256 FROM public.article_sync_runs WHERE project_id = :p"
        )
        rows = {r[0]: (r[1], r[2]) for r in await session.execute(query, {"p": _R109_PROJECT})}
        await session.rollback()
        return {label: rows[run_id] for label, run_id in ids.items()}

    async def add(label: str, source: str, status: str, total: int, summary: object) -> None:
        ids[label] = (
            await session.execute(
                _R109_RUN,
                {
                    "pid": _R109_PROJECT,
                    "uid": _R109_PROFILE,
                    "source": source,
                    "status": status,
                    "total": total,
                    "summary": None if summary is None else json.dumps(summary),
                },
            )
        ).scalar_one()

    old = {label: row[3] for label, row in _R109_OLD.items()}
    head = (True, 4, 3)
    assert await schema() == head
    try:
        _run_alembic("downgrade", "0108_review_type_scoping", database_url=migration_db_url)
        assert await schema() == (False, 0, 0)
        for stmt in _R109_SEED:
            await session.execute(text(stmt))
        for label, row in _R109_OLD.items():
            await add(label, *row)
        await session.execute(_R109_EVENTS, {"pid": _R109_PROJECT, "run": ids["running"]})
        await session.commit()

        # 0112 takes the file keys out of the JSON; these assertions are about 0109.
        _run_alembic("upgrade", "0109_search_runs", database_url=migration_db_url)
        assert await schema() == head
        assert await summaries() == old
        assert await columns() == {
            label: ("a.ris", _R109_SHA) if label in _R109_COPIED else (None, None)
            for label in _R109_OLD
        }
        # What the new code writes: the columns, and only the import id in the JSON.
        await add("new", "ris", "completed", 1, {"file": {"import_id": _R109_IMPORT}})
        await session.execute(
            text(
                "UPDATE public.article_sync_runs SET file_name = 'a.ris', file_sha256 = :s "
                "WHERE id = :i"
            ),
            {"s": _R109_SHA, "i": ids["new"]},
        )
        # The downgrade loses the search, not the run that belongs to it.
        await session.execute(_R109_LINK, {"p": _R109_PROJECT, "u": _R109_PROFILE, "i": ids["new"]})
        await session.commit()

        _run_alembic("downgrade", "0108_review_type_scoping", database_url=migration_db_url)
        assert await schema() == (False, 0, 0)
        assert await summaries() == {**old, "new": _R109_FILE}
    finally:
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        await session.execute(
            text("DELETE FROM public.projects WHERE id = :p"), {"p": _R109_PROJECT}
        )
        await session.commit()
    assert await schema() == head


# --- protocol draft ask ---------------------------------------------------------
_ASK_PARENT = "0109_search_runs"
_ASK_PROFILE = "0a5c0000-0000-4000-8000-000000000001"
_ASK_PROJECT = "0a5c0000-0000-4000-8000-000000000002"
_ASK_DONE = "0a5c0000-0000-4000-8000-0000000000d1"
_ASK_ASKED = "0a5c0000-0000-4000-8000-0000000000a1"
_ASK_DRAFT_COLUMNS = (
    "INSERT INTO public.protocol_drafts (id, project_id, created_by, request_id, source, "
    "input_text, engine, prompt, seen_version, created_at, deadline, finished_at, outcome, "
)
_ASK_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_ASK_PROFILE}', 'draft-ask@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_ASK_PROFILE}', 'draft-ask@integration-test.prumo.local', 'Draft Ask')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_ASK_PROJECT}', 'Draft Ask', '{_ASK_PROFILE}', true)",
    _ASK_DRAFT_COLUMNS + "result, generation_snapshot, kind, choice) VALUES "
    f"('{_ASK_DONE}', '{_ASK_PROJECT}', '{_ASK_PROFILE}', gen_random_uuid(), 'idea', "
    "'a question', '{}', '{}', 0, now() - interval '30 days', now() - interval '30 days', "
    "now() - interval '30 days', "
    "'done', '{}', '{}', 'draft', '{}')",
    _ASK_DRAFT_COLUMNS + "kind, question) VALUES "
    f"('{_ASK_ASKED}', '{_ASK_PROJECT}', '{_ASK_PROFILE}', gen_random_uuid(), 'idea', "
    "'a vague idea', '{}', '{}', 0, now() - interval '30 days', now() - interval '30 days', "
    "now() - interval '30 days', 'asked', 'ask', '{}')",
    "INSERT INTO public.protocol_draft_uses (draft_id, user_id, kind) VALUES "
    f"('{_ASK_DONE}', '{_ASK_PROFILE}', 'draft'), "
    f"('{_ASK_DONE}', '{_ASK_PROFILE}', 'question'), "
    f"('{_ASK_ASKED}', '{_ASK_PROFILE}', 'question')",
)
_ASK_CLEANUP = (
    f"DELETE FROM public.protocol_draft_uses WHERE user_id = '{_ASK_PROFILE}'",
    f"DELETE FROM public.projects WHERE id = '{_ASK_PROJECT}'",
    f"DELETE FROM public.profiles WHERE id = '{_ASK_PROFILE}'",
    f"DELETE FROM auth.users WHERE id = '{_ASK_PROFILE}'",
)
_ASK_SHAPE = text(
    "SELECT (SELECT array_agg(table_name || '.' || column_name ORDER BY table_name, column_name) "
    " FROM information_schema.columns WHERE table_schema = 'public' "
    " AND table_name IN ('protocol_drafts', 'protocol_draft_uses') "
    " AND column_name IN ('kind', 'may_replace', 'question', 'choice')), "
    "(SELECT array_agg(conname || ' ' || pg_get_constraintdef(oid) ORDER BY conname) "
    " FROM pg_constraint WHERE contype IN ('c', 'p') AND conrelid IN "
    " ('public.protocol_drafts'::regclass, 'public.protocol_draft_uses'::regclass)), "
    "(SELECT array_agg(indexdef ORDER BY indexname) FROM pg_indexes "
    " WHERE schemaname = 'public' AND tablename = 'protocol_draft_uses')"
)
_ASK_DRAFTS = text(
    "SELECT id::text, outcome, error_code, input_text, "
    "deadline BETWEEN clock_timestamp() - interval '1 minute' AND clock_timestamp() "
    f"FROM public.protocol_drafts WHERE project_id = '{_ASK_PROJECT}' ORDER BY id"
)
_ASK_USES = text(
    "SELECT draft_id::text FROM public.protocol_draft_uses "
    f"WHERE user_id = '{_ASK_PROFILE}' ORDER BY draft_id"
)


@pytest.mark.asyncio
async def test_protocol_draft_ask_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The downgrade ends every ``asked`` draft as ``failed`` / ``STOPPED`` with its text and
    a deadline of now, deletes the ``question`` uses, drops the new columns and restores the
    key on ``draft_id``; the re-upgrade restores the head shape."""
    session = migration_session

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        found = [tuple(row) for row in (await session.execute(statement)).all()]
        await session.rollback()
        return found

    for statement in _ASK_SEED:
        await session.execute(text(statement))
    await session.commit()
    try:
        (head,) = await rows(_ASK_SHAPE)
        assert head[0] == [
            "protocol_draft_uses.kind",
            "protocol_drafts.choice",
            "protocol_drafts.kind",
            "protocol_drafts.may_replace",
            "protocol_drafts.question",
        ]
        assert "protocol_draft_uses_pkey PRIMARY KEY (draft_id, kind)" in head[1]
        assert any("(user_id, kind, created_at)" in index for index in head[2])

        try:
            _run_alembic("downgrade", _ASK_PARENT, database_url=migration_db_url)
            (down,) = await rows(_ASK_SHAPE)
            assert down[0] is None
            assert "protocol_draft_uses_pkey PRIMARY KEY (draft_id)" in down[1]
            assert any("(user_id, created_at)" in index for index in down[2])
            checks = " ".join(down[1])
            assert "asked" not in checks and "question" not in checks
            assert await rows(_ASK_DRAFTS) == [
                (_ASK_ASKED, "failed", "STOPPED", "a vague idea", True),
                (_ASK_DONE, "done", None, "a question", False),  # its deadline is as it was
            ]
            assert await rows(_ASK_USES) == [(_ASK_DONE,)]
        finally:
            await session.rollback()
            _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await rows(_ASK_SHAPE) == [head]
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        for statement in _ASK_CLEANUP:
            await session.execute(text(statement))
        await session.commit()


_ASK_WAITING = text(
    "SELECT count(*) FROM pg_locks WHERE NOT granted "
    "AND database = (SELECT oid FROM pg_database WHERE datname = current_database())"
)


@pytest.mark.asyncio
async def test_protocol_draft_ask_downgrade_locks_drafts_first(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """A state read holds ``protocol_drafts`` and then reads the uses. The downgrade must
    wait for it before it holds the uses, or the two deadlock."""
    reader = migration_session
    watcher = await asyncpg.connect(dsn=migration_db_url)
    downgrade: asyncio.Task[str] | None = None
    try:
        await reader.execute(text("SELECT count(*) FROM public.protocol_drafts"))
        downgrade = asyncio.create_task(
            asyncio.to_thread(_run_alembic, "downgrade", _ASK_PARENT, database_url=migration_db_url)
        )
        async with asyncio.timeout(30):
            while not await watcher.fetchval(_ASK_WAITING.text):
                assert not downgrade.done(), "the downgrade never waited for the reader"
                await asyncio.sleep(0.05)
        await reader.execute(text("SELECT count(*) FROM public.protocol_draft_uses"))
        await reader.commit()
        await downgrade
    finally:
        await reader.rollback()
        await watcher.close()
        if downgrade is not None:
            await asyncio.gather(downgrade, return_exceptions=True)
        _run_alembic("upgrade", "head", database_url=migration_db_url)


# --- 0111: screening policies -------------------------------------------------
_R111_PROFILE = "01110000-0000-4000-8000-00000000000a"
# label -> (settings.screening, (title/abstract, full text) rows the upgrade writes)
_R111_PROJECTS: dict[str, tuple[dict[str, object], tuple[str, str] | None]] = {
    "production": ({"reviewer_count": 1}, ("one_person", "none")),
    "two": ({"reviewer_count": 2, "full_text_reviewer_count": 1}, ("two_people", "one_person")),
    "three": ({"reviewer_count": 3, "full_text_reviewer_count": 3}, ("two_people", "two_people")),
    "bad_full_text": ({"reviewer_count": 1, "full_text_reviewer_count": 4}, ("one_person", "none")),
    "absent": ({"full_text_reviewer_count": 2}, None),
    "bool": ({"reviewer_count": True}, None),
    "string": ({"reviewer_count": "2"}, None),
    "float": ({"reviewer_count": 2.0}, None),
    "four": ({"reviewer_count": 4}, None),
    "unset": ({}, None),
}
# label -> whole settings that are not objects; only a choice saved later reaches them
_R111_ODD_SETTINGS: dict[str, object] = {
    "null_settings": None,
    "null_screening": {"screening": None},
    "list_screening": {"screening": [1]},
}
_R111_IDS = {
    label: f"01110000-0000-4000-8000-{n:012d}"
    for n, label in enumerate([*_R111_PROJECTS, *_R111_ODD_SETTINGS], start=1)
}
_R111_ENROLLED = datetime(2026, 1, 2, 3, 4, 5, tzinfo=UTC)
_R111_PROJECT_IDS = "(" + ", ".join(f"'{pid}'" for pid in _R111_IDS.values()) + ")"
_R111_SETTINGS = text(
    f"SELECT id::text, settings FROM public.projects WHERE id IN {_R111_PROJECT_IDS}"
)
_R111_ROWS = text(
    "SELECT project_id::text, phase, decides, set_by, created_at FROM public.screening_policies "
    f"WHERE project_id IN {_R111_PROJECT_IDS} ORDER BY project_id, phase DESC"
)
# The production rows as JSON text, without the columns 0111 and 0119 add and the full-text
# assignments 0114 adds.
_R111_ANSWERS = text(
    "SELECT to_jsonb(a)::text FROM public.screening_assignments a "
    "WHERE project_id = :pid AND phase = 'title_abstract' "
    "UNION ALL SELECT (to_jsonb(d) - 'withdraws_id' - 'sorting_version')::text "
    "FROM public.screening_decisions d "
    "JOIN public.screening_assignments a ON a.id = d.assignment_id WHERE a.project_id = :pid "
    "ORDER BY 1"
)
_R111_STATE = text(
    "SELECT to_regclass('public.screening_policies') IS NOT NULL, "
    "(SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
    " AND table_name = 'screening_decisions' AND column_name = 'withdraws_id'), "
    "(SELECT pg_get_constraintdef(oid) LIKE '%withdrawn%' FROM pg_constraint "
    " WHERE conname = 'ck_screening_decisions_decision')"
)
_R111_CHOICE = text(
    "INSERT INTO public.screening_policies (project_id, phase, decides) VALUES (:pid, :phase, :d)"
)


@pytest.mark.asyncio
async def test_0111_screening_policies_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The upgrade turns valid reviewer counts into dated choices and touches nothing else;
    the downgrade writes the current choices back to the count keys, and refuses to run
    while an answer is withdrawn."""
    session = migration_session
    production = _R111_IDS["production"]

    async def rows(statement: object, **params: object) -> list[tuple[object, ...]]:
        found = [tuple(row) for row in await session.execute(statement, params)]
        await session.rollback()
        return found

    async def settings_by_label() -> dict[str, object]:
        found = dict(await rows(_R111_SETTINGS))
        return {label: found[pid] for label, pid in _R111_IDS.items()}

    head = [(True, 1, True)]
    assert await rows(_R111_STATE) == head
    try:
        _run_alembic("downgrade", "0110_protocol_draft_ask", database_url=migration_db_url)
        assert await rows(_R111_STATE) == [(False, 0, False)]

        email = "policy-0111@integration-test.prumo.local"
        await session.execute(
            text(
                "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES (:id, :email, "
                "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')"
            ),
            {"id": _R111_PROFILE, "email": email},
        )
        await session.execute(
            text("INSERT INTO public.profiles (id, email) VALUES (:id, :email)"),
            {"id": _R111_PROFILE, "email": email},
        )
        seeded = {
            label: {"screening": {**screening, "ai_visible": False}}
            for label, (screening, _) in _R111_PROJECTS.items()
        }
        for label, settings in {**seeded, **_R111_ODD_SETTINGS}.items():
            await session.execute(
                text(
                    "INSERT INTO public.projects (id, name, created_by_id, is_active, settings) "
                    "VALUES (:id, :name, :uid, true, CAST(:settings AS jsonb))"
                ),
                {
                    "id": _R111_IDS[label],
                    "name": f"Policy 0111 {label}",
                    "uid": _R111_PROFILE,
                    "settings": json.dumps(settings),
                },
            )
        assignments = []
        for n in range(12):
            article = (
                await session.execute(
                    text(
                        "INSERT INTO public.articles (id, project_id, title) "
                        "VALUES (gen_random_uuid(), :pid, :title) RETURNING id"
                    ),
                    {"pid": production, "title": f"Record {n}"},
                )
            ).scalar_one()
            assignments.append(
                (
                    await session.execute(
                        text(
                            "INSERT INTO public.screening_assignments "
                            "(project_id, article_id, enrolled_at) "
                            "VALUES (:pid, :article, :at) RETURNING id"
                        ),
                        {
                            "pid": production,
                            "article": article,
                            "at": _R111_ENROLLED + timedelta(minutes=n),
                        },
                    )
                ).scalar_one()
            )
        for assignment, decision in zip(assignments, ("include", "exclude"), strict=False):
            await session.execute(
                text(
                    "INSERT INTO public.screening_decisions "
                    "(assignment_id, reviewer_id, decision) VALUES (:a, :r, :d)"
                ),
                {"a": assignment, "r": _R111_PROFILE, "d": decision},
            )
        await session.commit()
        before = await rows(_R111_ANSWERS, pid=production)
        settings_before = await settings_by_label()
        assert len(before) == 14

        started = datetime.now(UTC) - timedelta(seconds=5)
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await rows(_R111_STATE) == head
        assert await rows(_R111_ANSWERS, pid=production) == before
        assert await settings_by_label() == settings_before
        written = await rows(_R111_ROWS)
        assert [row[:4] for row in written] == [
            (_R111_IDS[label], phase, decides, None)
            for label, (_, expected) in _R111_PROJECTS.items()
            if expected is not None
            for phase, decides in zip(("title_abstract", "full_text"), expected, strict=True)
        ]
        for project_id, *_, created_at in written:
            if project_id == production:
                assert created_at == _R111_ENROLLED
            else:  # no assignment: dated at the upgrade
                assert started < created_at < datetime.now(UTC) + timedelta(seconds=5)

        _run_alembic("downgrade", "0110_protocol_draft_ask", database_url=migration_db_url)
        assert await rows(_R111_ANSWERS, pid=production) == before
        assert await settings_by_label() == settings_before

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        for label, phase, decides in (
            ("production", "title_abstract", "two_people"),
            ("production", "full_text", "one_person"),
            ("two", "title_abstract", "one_person"),
            ("three", "title_abstract", "two_people"),
            ("three", "full_text", "none"),
            ("unset", "title_abstract", "one_person"),
            ("unset", "full_text", "none"),
            *((label, "title_abstract", "one_person") for label in _R111_ODD_SETTINGS),
        ):
            await session.execute(
                _R111_CHOICE, {"pid": _R111_IDS[label], "phase": phase, "d": decides}
            )
        await session.commit()
        _run_alembic("downgrade", "0110_protocol_draft_ask", database_url=migration_db_url)
        changed = {
            "production": {"reviewer_count": 2, "full_text_reviewer_count": 1},
            "two": {"reviewer_count": 1, "full_text_reviewer_count": 1},
            "three": {"reviewer_count": 3},  # 3 stays under two people; none drops the key
            "unset": {"reviewer_count": 1},
        }
        assert await settings_by_label() == {
            **settings_before,
            **{
                label: {"screening": {**keys, "ai_visible": False}}
                for label, keys in changed.items()
            },
            **{label: {"screening": {"reviewer_count": 1}} for label in _R111_ODD_SETTINGS},
        }

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        await session.execute(
            text(
                "INSERT INTO public.screening_decisions "
                "(assignment_id, reviewer_id, decision, withdraws_id) "
                "SELECT assignment_id, reviewer_id, 'withdrawn', id "
                "FROM public.screening_decisions WHERE assignment_id = :a"
            ),
            {"a": assignments[0]},
        )
        await session.commit()
        with pytest.raises(RuntimeError, match="1 withdrawn answer"):
            _run_alembic("downgrade", "0110_protocol_draft_ask", database_url=migration_db_url)
        assert await rows(_R111_STATE) == head
    finally:
        await session.rollback()
        # The scratch database is shared by the whole session: a withdrawn answer
        # left behind would refuse every later downgrade.
        await session.execute(text(f"DELETE FROM public.projects WHERE id IN {_R111_PROJECT_IDS}"))
        await session.execute(
            text("DELETE FROM public.profiles WHERE id = :id"), {"id": _R111_PROFILE}
        )
        await session.execute(text("DELETE FROM auth.users WHERE id = :id"), {"id": _R111_PROFILE})
        await session.commit()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await rows(_R111_STATE) == head


# --- 0112: search strategies ----------------------------------------------------
_R112_PROFILE = "01120000-0000-4000-8000-000000000001"
_R112_PROJECT = "01120000-0000-4000-8000-000000000002"
_R112_IMPORT = "01120000-0000-4000-8000-000000000003"
_R112_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R112_PROFILE}', 'search-0112@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R112_PROFILE}', 'search-0112@integration-test.prumo.local', 'Search 0112')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R112_PROJECT}', 'Search 0112', '{_R112_PROFILE}', true)",
)


def _r112_json(name: str, sha: str) -> dict[str, object]:
    return {"file": {"name": name, "sha256": sha, "import_id": _R112_IMPORT}}


_R112_ID_ONLY: dict[str, object] = {"file": {"import_id": _R112_IMPORT}}
_R112_NO_FILE: dict[str, object] = {"error_code": "NCBI_UNAVAILABLE"}
# label -> (failure_summary, (file_name, file_sha256) columns), all written at 0111.
_R112_OLD: dict[str, tuple[dict[str, object], tuple[str | None, str | None]]] = {
    "json": (_r112_json("a.ris", "a" * 64), (None, None)),
    "both": (_r112_json("json.ris", "b" * 64), ("column.ris", "c" * 64)),
    "columns": (_R112_ID_ONLY, ("d.ris", "d" * 64)),
    "no_file": (_R112_NO_FILE, (None, None)),
}
_R112_FILES: dict[str, tuple[str | None, str | None]] = {
    "json": ("a.ris", "a" * 64),
    "both": ("column.ris", "c" * 64),
    "columns": ("d.ris", "d" * 64),
    "no_file": (None, None),
}


@pytest.mark.asyncio
async def test_0112_search_strategies_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The upgrade moves a RIS run's file name and hash out of the JSON, a column winning;
    the downgrade drops the table and keeps the columns, and 0109's writes the keys back."""
    session = migration_session
    ids: dict[str, UUID] = {}

    async def has_table() -> object:
        query = text("SELECT to_regclass('public.search_strategies') IS NOT NULL")
        found = (await session.execute(query)).scalar_one()
        await session.rollback()
        return found

    async def rows() -> dict[str, tuple[object, tuple[object, object]]]:
        query = text(
            "SELECT id, failure_summary, file_name, file_sha256 "
            "FROM public.article_sync_runs WHERE project_id = :p"
        )
        found = {
            r[0]: (r[1], (r[2], r[3])) for r in await session.execute(query, {"p": _R112_PROJECT})
        }
        await session.rollback()
        return {label: found[run_id] for label, run_id in ids.items()}

    assert await has_table() is True
    try:
        _run_alembic("downgrade", "0111_screening_policies", database_url=migration_db_url)
        assert await has_table() is False
        for stmt in _R112_SEED:
            await session.execute(text(stmt))
        for label, (summary, (name, sha)) in _R112_OLD.items():
            ids[label] = (
                await session.execute(
                    _R109_RUN,
                    {
                        "pid": _R112_PROJECT,
                        "uid": _R112_PROFILE,
                        "source": "ris",
                        "status": "completed",
                        "total": 1,
                        "summary": json.dumps(summary),
                    },
                )
            ).scalar_one()
            await session.execute(
                text(
                    "UPDATE public.article_sync_runs "
                    "SET file_name = :n, file_sha256 = :s WHERE id = :i"
                ),
                {"n": name, "s": sha, "i": ids[label]},
            )
        await session.commit()

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await has_table() is True
        upgraded = {
            label: (_R112_NO_FILE if label == "no_file" else _R112_ID_ONLY, files)
            for label, files in _R112_FILES.items()
        }
        assert await rows() == upgraded

        _run_alembic("downgrade", "0111_screening_policies", database_url=migration_db_url)
        assert await has_table() is False
        assert await rows() == upgraded

        _run_alembic("downgrade", "0108_review_type_scoping", database_url=migration_db_url)
        summaries = dict(
            (
                await session.execute(
                    text(
                        "SELECT id, failure_summary FROM public.article_sync_runs "
                        "WHERE project_id = :p"
                    ),
                    {"p": _R112_PROJECT},
                )
            ).all()
        )
        await session.rollback()
        assert {label: summaries[run_id] for label, run_id in ids.items()} == {
            "json": _r112_json("a.ris", "a" * 64),
            "both": _r112_json("column.ris", "c" * 64),
            "columns": _r112_json("d.ris", "d" * 64),
            "no_file": _R112_NO_FILE,
        }
    finally:
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        await session.execute(
            text("DELETE FROM public.projects WHERE id = :p"), {"p": _R112_PROJECT}
        )
        await session.commit()
    assert await has_table() is True


# --- 0113: protocol marks -----------------------------------------------------
_R113_PROFILE = "01130000-0000-4000-8000-00000000000a"
_R113_PROJECT = "01130000-0000-4000-8000-00000000000b"
_R113_FINAL = "01130000-0000-4000-8000-0000000000d1"
_R113_OTHER = "01130000-0000-4000-8000-0000000000d2"
_R113_DRAFT = (
    "INSERT INTO public.protocol_drafts (id, project_id, created_by, request_id, source, "
    "input_text, engine, prompt, seen_version, deadline, finished_at, outcome, error_code) "
    f"VALUES ('{{id}}', '{_R113_PROJECT}', '{_R113_PROFILE}', gen_random_uuid(), 'idea', "
    "'an idea', '{{}}', '{{}}', 0, now(), now(), 'failed', '{code}')"
)
_R113_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R113_PROFILE}', 'marks-0113@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R113_PROFILE}', 'marks-0113@integration-test.prumo.local', 'Marks')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R113_PROJECT}', 'Marks 0113', '{_R113_PROFILE}', true)",
    "INSERT INTO public.protocol_versions (id, project_id, number, origin, protocol_revision, "
    f"snapshot, changed_fields) VALUES (gen_random_uuid(), '{_R113_PROJECT}', 1, 'baseline', "
    "1, '{}', '{}')",
    "INSERT INTO public.protocol_marks (id, project_id, number, kind, version, author_id, "
    f"screening_begun, open_fields) VALUES (gen_random_uuid(), '{_R113_PROJECT}', 1, 'final', "
    f"1, '{_R113_PROFILE}', false, '{{}}')",
    _R113_DRAFT.format(id=_R113_FINAL, code="PROTOCOL_FINAL"),
    _R113_DRAFT.format(id=_R113_OTHER, code="TIMEOUT"),
)
_R113_CLEANUP = (
    f"DELETE FROM public.projects WHERE id = '{_R113_PROJECT}'",
    f"DELETE FROM public.profiles WHERE id = '{_R113_PROFILE}'",
    f"DELETE FROM auth.users WHERE id = '{_R113_PROFILE}'",
)
_R113_SHAPE = text(
    "SELECT to_regclass('public.protocol_marks') IS NOT NULL, "
    "(SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.protocol_marks')), "
    "(SELECT count(*) FROM pg_proc WHERE proname = 'refuse_protocol_mark_change'), "
    "(SELECT array_agg(policyname::text) FROM pg_policies "
    " WHERE schemaname = 'public' AND tablename = 'protocol_marks'), "
    "(SELECT array_agg(indexname::text ORDER BY indexname) FROM pg_indexes "
    " WHERE schemaname = 'public' AND tablename = 'protocol_marks')"
)
_R113_DRAFTS = text(
    "SELECT id::text, error_code FROM public.protocol_drafts "
    f"WHERE project_id = '{_R113_PROJECT}' ORDER BY id"
)
_R113_VERSIONS = text(
    f"SELECT to_jsonb(v)::text FROM public.protocol_versions v WHERE project_id = '{_R113_PROJECT}'"
)


@pytest.mark.asyncio
async def test_0113_protocol_marks_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The downgrade drops the table and its function, turns ``PROTOCOL_FINAL`` drafts into
    ``STOPPED`` and leaves the versions; the re-upgrade restores the head shape."""
    session = migration_session
    head = [
        (
            True,
            True,
            1,
            ["deny_all"],
            [
                "ix_protocol_marks_author_id",
                "protocol_marks_pkey",
                "uq_protocol_marks_project_number",
            ],
        )
    ]

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        found = [tuple(row) for row in (await session.execute(statement)).all()]
        await session.rollback()
        return found

    assert await rows(_R113_SHAPE) == head
    try:
        for statement in _R113_SEED:
            await session.execute(text(statement))
        await session.commit()
        versions = await rows(_R113_VERSIONS)
        assert len(versions) == 1

        _run_alembic("downgrade", "0113_protocol_marks-1", database_url=migration_db_url)
        assert await rows(_R113_SHAPE) == [(False, None, 0, None, None)]
        assert await rows(_R113_VERSIONS) == versions
        assert await rows(_R113_DRAFTS) == [(_R113_FINAL, "STOPPED"), (_R113_OTHER, "TIMEOUT")]

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await rows(_R113_SHAPE) == head
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        for statement in _R113_CLEANUP:
            await session.execute(text(statement))
        await session.commit()


# --- 0114: screening entry --------------------------------------------------------
_R114_PROFILE = "01140000-0000-4000-8000-000000000001"
_R114_SCREENS = "01140000-0000-4000-8000-000000000002"
_R114_NO_CHOICE = "01140000-0000-4000-8000-000000000003"
_R114_IDS = f"('{_R114_SCREENS}', '{_R114_NO_CHOICE}')"
_R114_SETTINGS = '{"screening": {"reviewer_count": 1, "full_text_reviewer_count": 1}}'


def _r113_article(n: int) -> str:
    return f"01140000-0000-4000-8000-0000000001{n:02d}"


def _r113_assignment(n: int) -> str:
    return f"01140000-0000-4000-8000-0000000002{n:02d}"


# Production's shape: articles 1 to 12 enrolled, 1 included and 2 excluded; 13 and 14 never
# enrolled, 14 a removed copy of 1. Articles 15 and 16 are in a project with no choice.
_R114_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R114_PROFILE}', 'entry-0114@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R114_PROFILE}', 'entry-0114@integration-test.prumo.local', 'Entry 0114')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active, settings) VALUES "
    f"('{_R114_SCREENS}', 'Entry 0114', '{_R114_PROFILE}', true, '{_R114_SETTINGS}'), "
    f"('{_R114_NO_CHOICE}', 'No choice 0114', '{_R114_PROFILE}', true, '{{}}')",
    "INSERT INTO public.articles (id, project_id, title) VALUES "
    + ", ".join(
        f"('{_r113_article(n)}', '{_R114_SCREENS if n < 15 else _R114_NO_CHOICE}', 'Record {n}')"
        for n in range(1, 17)
    ),
    "INSERT INTO public.screening_policies (project_id, phase, decides) VALUES "
    f"('{_R114_SCREENS}', 'title_abstract', 'one_person'), "
    f"('{_R114_SCREENS}', 'full_text', 'one_person')",
    "INSERT INTO public.screening_assignments "
    "(id, project_id, article_id, enrolled_at, enrolled_by) VALUES "
    + ", ".join(
        f"('{_r113_assignment(n)}', '{_R114_SCREENS}', '{_r113_article(n)}', "
        f"'2026-01-02 03:{n:02d}:00+00', '{_R114_PROFILE}')"
        for n in range(1, 13)
    ),
    "INSERT INTO public.screening_decisions (assignment_id, reviewer_id, decision) VALUES "
    f"('{_r113_assignment(1)}', '{_R114_PROFILE}', 'include'), "
    f"('{_r113_assignment(2)}', '{_R114_PROFILE}', 'exclude')",
    "INSERT INTO public.article_duplicate_verdicts "
    "(project_id, article_id, kept_article_id, verdict, basis, decided_by) VALUES "
    f"('{_R114_SCREENS}', '{_r113_article(14)}', '{_r113_article(1)}', 'duplicate', 'title', "
    f"'{_R114_PROFILE}')",
)
_R114_ASSIGNMENTS = text(
    "SELECT to_jsonb(a) FROM public.screening_assignments a "
    f"WHERE project_id IN {_R114_IDS} ORDER BY id"
)
# Everything the migration must leave as it is, as JSON text; 0119 adds ``sorting_version``,
# 0121 and 0122 the AI columns of a policy.
_R114_REST = text(
    "SELECT (to_jsonb(d) - 'sorting_version')::text FROM public.screening_decisions d "
    "JOIN public.screening_assignments a ON a.id = d.assignment_id "
    f"WHERE a.project_id IN {_R114_IDS} "
    "UNION ALL SELECT (to_jsonb(p) - 'ai_match' - 'line' - 'match_shows')::text "
    "FROM public.screening_policies p "
    f"WHERE p.project_id IN {_R114_IDS} "
    "UNION ALL SELECT to_jsonb(v)::text FROM public.article_duplicate_verdicts v "
    f"WHERE v.project_id IN {_R114_IDS} "
    f"UNION ALL SELECT settings::text FROM public.projects WHERE id IN {_R114_IDS} "
    "ORDER BY 1"
)
_R114_STATE = text(
    "SELECT (SELECT count(*) FROM pg_trigger WHERE tgname IN "
    "('trg_articles_enter_title_abstract', 'trg_screening_decisions_enter_full_text', "
    "'trg_screening_arbitrations_enter_full_text')), "
    "(SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace "
    "AND proname IN ('enter_title_abstract', 'enter_full_text'))"
)


@pytest.mark.asyncio
async def test_0114_screening_entry_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The upgrade gives every article its title/abstract assignment and the kept record its
    full-text one; the downgrade drops the triggers and keeps every row; nothing that was
    there, settings included, changes either way."""
    session = migration_session

    async def rows(statement: TextClause) -> list[object]:
        found = [r[0] for r in await session.execute(statement)]
        await session.rollback()
        return found

    async def state() -> tuple[object, ...]:
        found = tuple((await session.execute(_R114_STATE)).one())
        await session.rollback()
        return found

    assert await state() == (3, 2)
    try:
        _run_alembic("downgrade", "0113_protocol_marks", database_url=migration_db_url)
        assert await state() == (0, 0)
        for stmt in _R114_SEED:
            await session.execute(text(stmt))
        await session.commit()
        before, rest = await rows(_R114_ASSIGNMENTS), await rows(_R114_REST)
        assert (len(before), len(rest)) == (12, 7)

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await state() == (3, 2)
        entered = await rows(_R114_ASSIGNMENTS)
        assert [row for row in entered if row in before] == before
        added = [row for row in entered if row not in before]
        assert sorted((row["phase"], row["article_id"]) for row in added) == [
            ("full_text", _r113_article(1)),
            *(("title_abstract", _r113_article(n)) for n in (13, 14, 15, 16)),
        ]
        assert {row["enrolled_by"] for row in added} == {None}
        assert await rows(_R114_REST) == rest

        _run_alembic("downgrade", "0113_protocol_marks", database_url=migration_db_url)
        assert await state() == (0, 0)
        assert (await rows(_R114_ASSIGNMENTS), await rows(_R114_REST)) == (entered, rest)

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert (await rows(_R114_ASSIGNMENTS), await rows(_R114_REST)) == (entered, rest)
    finally:
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        await session.execute(text(f"DELETE FROM public.projects WHERE id IN {_R114_IDS}"))
        await session.commit()
    assert await state() == (3, 2)


# --- 0115: search suggestions -------------------------------------------------
_R115_PROFILE = "01150000-0000-4000-8000-00000000000a"
_R115_PROJECT = "01150000-0000-4000-8000-00000000000b"
_R115_RUN = "01150000-0000-4000-8000-00000000000c"
_R115_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R115_PROFILE}', 'suggest-0115@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R115_PROFILE}', 'suggest-0115@integration-test.prumo.local', 'Suggest')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R115_PROJECT}', 'Suggest 0115', '{_R115_PROFILE}', true)",
    "INSERT INTO public.search_suggestion_runs (id, project_id, created_by, request_id, "
    "concept_id, strategy_version, sends_question, engine, prompt, deadline) VALUES "
    f"('{_R115_RUN}', '{_R115_PROJECT}', '{_R115_PROFILE}', gen_random_uuid(), 'population', "
    "1, true, '{}', '{}', clock_timestamp())",
    "INSERT INTO public.search_suggestion_decisions (project_id, run_id, candidate, verdict, "
    f"decided_by) VALUES ('{_R115_PROJECT}', '{_R115_RUN}', 0, 'accepted', '{_R115_PROFILE}')",
    "INSERT INTO public.ai_usage_ledger (project_id, provider, model, pass_kind, "
    "prompt_version, prompt_tokens, completion_tokens, outcome) VALUES "
    f"('{_R115_PROJECT}', 'openai', 'm', 'suggest', 'v1', 1, 1, 'ok'), "
    f"('{_R115_PROJECT}', 'openai', 'm', 'extract', 'v1', 1, 1, 'ok')",
)
_R115_CLEANUP = (
    f"DELETE FROM public.projects WHERE id = '{_R115_PROJECT}'",
    f"DELETE FROM public.profiles WHERE id = '{_R115_PROFILE}'",
    f"DELETE FROM auth.users WHERE id = '{_R115_PROFILE}'",
)
# One row per table that exists: RLS, policies, triggers, indexes.
_R115_TABLES = text(
    "SELECT c.relname::text, c.relrowsecurity, "
    "(SELECT array_agg(polname::text) FROM pg_policy WHERE polrelid = c.oid), "
    "(SELECT array_agg(tgname::text) FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal), "
    "(SELECT array_agg(indexname::text ORDER BY indexname) FROM pg_indexes "
    " WHERE schemaname = 'public' AND tablename = c.relname) "
    "FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' "
    "AND c.relname LIKE 'search_suggestion_%' ORDER BY c.relname"
)
_R115_CHECK = text(
    "SELECT pg_get_constraintdef(oid) LIKE '%''suggest''%', "
    "pg_get_constraintdef(oid) LIKE '%''draft''%', convalidated "
    "FROM pg_constraint WHERE conname = 'ck_ai_usage_ledger_pass_kind'"
)
_R115_LEDGER = text(
    "SELECT count(*) FILTER (WHERE pass_kind = 'suggest'), count(*) "
    f"FROM public.ai_usage_ledger WHERE project_id = '{_R115_PROJECT}'"
)


@pytest.mark.asyncio
async def test_0115_search_suggestions_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The downgrade drops both tables, deletes the ``suggest`` ledger rows only and narrows
    the CHECK; the re-upgrade restores the head shape, without the deleted row."""
    session = migration_session
    head = [
        (
            "search_suggestion_decisions",
            True,
            None,
            ["refuse_append_only_change"],
            [
                "ix_search_suggestion_decisions_decided_by",
                "ix_search_suggestion_decisions_project_id",
                "search_suggestion_decisions_pkey",
                "uq_search_suggestion_decisions_verdict",
            ],
        ),
        (
            "search_suggestion_runs",
            True,
            None,
            None,
            [
                "ix_search_suggestion_runs_concept_created",
                "ix_search_suggestion_runs_created_by",
                "search_suggestion_runs_pkey",
                "uq_search_suggestion_runs_open",
                "uq_search_suggestion_runs_request",
            ],
        ),
    ]

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        found = [tuple(row) for row in (await session.execute(statement)).all()]
        await session.rollback()
        return found

    assert await rows(_R115_TABLES) == head
    assert await rows(_R115_CHECK) == [(True, True, True)]
    try:
        for statement in _R115_SEED:
            await session.execute(text(statement))
        await session.commit()
        assert await rows(_R115_LEDGER) == [(1, 2)]

        _run_alembic("downgrade", "0114_screening_entry", database_url=migration_db_url)
        assert await rows(_R115_TABLES) == []
        assert await rows(_R115_CHECK) == [(False, True, True)]
        assert await rows(_R115_LEDGER) == [(0, 1)]

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await rows(_R115_TABLES) == head
        assert await rows(_R115_CHECK) == [(True, True, True)]
        assert await rows(_R115_LEDGER) == [(0, 1)]
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        for statement in _R115_CLEANUP:
            await session.execute(text(statement))
        await session.commit()


# --- 0116: frozen search strategies -----------------------------------------------
_R116_SHAPE = text(
    "SELECT to_regclass('public.search_strategy_versions') IS NOT NULL, "
    "(SELECT relrowsecurity FROM pg_class "
    " WHERE oid = to_regclass('public.search_strategy_versions')), "
    "(SELECT count(*) FROM pg_proc WHERE proname = 'refuse_search_strategy_version_change'), "
    "(SELECT array_agg(tgname::text) FROM pg_trigger "
    " WHERE tgrelid = to_regclass('public.search_strategy_versions') AND NOT tgisinternal), "
    "(SELECT array_agg(policyname::text) FROM pg_policies "
    " WHERE schemaname = 'public' AND tablename = 'search_strategy_versions'), "
    "(SELECT array_agg(indexname::text ORDER BY indexname) FROM pg_indexes "
    " WHERE schemaname = 'public' AND tablename = 'search_strategy_versions')"
)


@pytest.mark.asyncio
async def test_0116_search_strategy_versions_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The downgrade drops the table and its function; the re-upgrade restores the head shape."""
    session = migration_session
    head = [
        (
            True,
            True,
            1,
            ["refuse_search_strategy_version_change"],
            ["deny_all"],
            [
                "ix_search_strategy_versions_created_by",
                "ix_search_strategy_versions_project_created",
                "search_strategy_versions_pkey",
            ],
        )
    ]

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        found = [tuple(row) for row in (await session.execute(statement)).all()]
        await session.rollback()
        return found

    assert await rows(_R116_SHAPE) == head
    try:
        _run_alembic("downgrade", "0116_search_strategy_versions-1", database_url=migration_db_url)
        assert await rows(_R116_SHAPE) == [(False, None, 0, None, None, None)]

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await rows(_R116_SHAPE) == head
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)


# --- 0117: the source of a feedback report ------------------------------------
_R117_REPORT = "01170000-0000-4000-8000-00000000000a"
_R117_COLUMN = text(
    "SELECT data_type::text, character_maximum_length, is_nullable::text, column_default::text "
    "FROM information_schema.columns WHERE table_schema = 'public' "
    "AND table_name = 'feedback_reports' AND column_name = 'source'"
)
_R117_CHECK = text(
    "SELECT conname::text, convalidated FROM pg_constraint "
    "WHERE conrelid = 'public.feedback_reports'::regclass AND contype = 'c' "
    "AND pg_get_constraintdef(oid) LIKE '%in_app%'"
)


@pytest.mark.asyncio
async def test_0117_source_column_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """A report written before the upgrade reads ``in_app``; the downgrade drops the column."""
    session = migration_session
    head_column = [("character varying", 16, "NO", "'in_app'::character varying")]
    head_check = [("ck_feedback_reports_source_check", True)]

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        found = [tuple(row) for row in (await session.execute(statement)).all()]
        await session.rollback()
        return found

    assert await rows(_R117_COLUMN) == head_column
    assert await rows(_R117_CHECK) == head_check
    try:
        _run_alembic("downgrade", "0116_search_strategy_versions", database_url=migration_db_url)
        assert await rows(_R117_COLUMN) == []
        assert await rows(_R117_CHECK) == []

        await session.execute(
            text(
                "INSERT INTO public.feedback_reports (id, type, description) "
                f"VALUES ('{_R117_REPORT}', 'bug', 'Written before the upgrade')"
            )
        )
        await session.commit()

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await rows(_R117_COLUMN) == head_column
        assert await rows(_R117_CHECK) == head_check
        assert await rows(
            text(f"SELECT source FROM public.feedback_reports WHERE id = '{_R117_REPORT}'")
        ) == [("in_app",)]
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        await session.execute(
            text(f"DELETE FROM public.feedback_reports WHERE id = '{_R117_REPORT}'")
        )
        await session.commit()


# --- 0118: the translated_title label ----------------------------------------------
_R118_PROFILE = "01180000-0000-4000-8000-00000000000a"
_R118_PROJECT = "01180000-0000-4000-8000-000000000001"
_R118_ARTICLES = tuple(f"01180000-0000-4000-8000-0000000000a{n}" for n in (1, 2, 3))


def _r118_pair(copy: int, label: str) -> str:
    return (
        "INSERT INTO public.article_duplicate_pairs "
        "(id, project_id, article_id, kept_article_id, certain, label, score) VALUES "
        f"(gen_random_uuid(), '{_R118_PROJECT}', '{_R118_ARTICLES[copy]}', "
        f"'{_R118_ARTICLES[0]}', false, '{label}', 0.1)"
    )


_R118_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R118_PROFILE}', 'dedup-0118@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R118_PROFILE}', 'dedup-0118@integration-test.prumo.local', 'Dedup 0118')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R118_PROJECT}', 'Dedup 0118', '{_R118_PROFILE}', true)",
    *(
        "INSERT INTO public.articles (id, project_id, title) VALUES "
        f"('{article}', '{_R118_PROJECT}', 'Record {article[-2:]}')"
        for article in _R118_ARTICLES
    ),
    _r118_pair(1, "translated_title"),
    _r118_pair(2, "title"),
    # The first pair is answered: the row of a pair stays until the next check.
    "INSERT INTO public.article_duplicate_verdicts "
    "(project_id, article_id, kept_article_id, verdict, basis, decided_by) VALUES "
    f"('{_R118_PROJECT}', '{_R118_ARTICLES[1]}', '{_R118_ARTICLES[0]}', 'duplicate', 'title', "
    f"'{_R118_PROFILE}')",
    "INSERT INTO public.article_duplicate_checks "
    "(project_id, status, requested_at, started_at, finished_at, rule_version) VALUES "
    f"('{_R118_PROJECT}', 'done', now(), now(), now(), 3)",
)
_R118_CLEANUP = (
    f"DELETE FROM public.projects WHERE id = '{_R118_PROJECT}'",
    f"DELETE FROM public.profiles WHERE id = '{_R118_PROFILE}'",
    f"DELETE FROM auth.users WHERE id = '{_R118_PROFILE}'",
)
# (labels stored, verdicts with their author, the check's rule version)
_R118_STATE = text(
    "SELECT "
    "(SELECT array_agg(label ORDER BY label) FROM public.article_duplicate_pairs "
    " WHERE project_id = :pid), "
    "(SELECT array_agg(verdict || ' ' || decided_by) FROM public.article_duplicate_verdicts "
    " WHERE project_id = :pid), "
    "(SELECT rule_version FROM public.article_duplicate_checks WHERE project_id = :pid)"
)


@pytest.mark.asyncio
async def test_0118_translated_title_label_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The downgrade drops the pairs the older rules do not know and keeps the person's answer;
    the project reads as checked by the older rules, so the re-upgrade has it checked again."""
    session = migration_session
    answer = [f"duplicate {_R118_PROFILE}"]

    async def state() -> tuple[object, ...]:
        row = tuple((await session.execute(_R118_STATE, {"pid": _R118_PROJECT})).one())
        await session.rollback()
        return row

    try:
        for statement in _R118_SEED:
            await session.execute(text(statement))
        await session.commit()
        assert await state() == (["title", "translated_title"], answer, 3)

        _run_alembic("downgrade", "0118_translated_title_label-1", database_url=migration_db_url)
        assert await state() == (["title"], answer, 2)
        with pytest.raises(IntegrityError, match="ck_article_duplicate_pairs_label"):
            await session.execute(text(_r118_pair(1, "translated_title")))
        await session.rollback()

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await state() == (["title"], answer, 2)
        await session.execute(text(_r118_pair(1, "translated_title")))
        await session.rollback()
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        for statement in _R118_CLEANUP:
            await session.execute(text(statement))
        await session.commit()


# --- 0119: one person's order ------------------------------------------------------
_R119_PROFILE = "01190000-0000-4000-8000-000000000001"
_R119_PROJECT = "01190000-0000-4000-8000-000000000002"
_R119_ARTICLE = "01190000-0000-4000-8000-000000000003"
_R119_ANSWER = "01190000-0000-4000-8000-000000000004"
_R119_ASSIGNMENT = (
    f"(SELECT id FROM public.screening_assignments WHERE article_id = '{_R119_ARTICLE}' "
    "AND phase = 'title_abstract')"
)
_R119_SEED = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R119_PROFILE}', 'orders-0119@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R119_PROFILE}', 'orders-0119@integration-test.prumo.local', 'Orders 0119') "
    "ON CONFLICT (id) DO NOTHING",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R119_PROJECT}', 'Orders 0119', '{_R119_PROFILE}', true)",
    "INSERT INTO public.articles (id, project_id, title) VALUES "
    f"('{_R119_ARTICLE}', '{_R119_PROJECT}', 'Record')",
    "INSERT INTO public.screening_decisions "
    "(id, assignment_id, reviewer_id, decision, exclusion_reason, rationale) VALUES "
    f"('{_R119_ANSWER}', {_R119_ASSIGNMENT}, '{_R119_PROFILE}', 'exclude', 'Mice', 'a note')",
    "INSERT INTO public.screening_decisions "
    "(assignment_id, reviewer_id, decision, withdraws_id) VALUES "
    f"({_R119_ASSIGNMENT}, '{_R119_PROFILE}', 'withdrawn', '{_R119_ANSWER}')",
    "INSERT INTO public.screening_decisions (assignment_id, reviewer_id, decision, rationale) "
    f"VALUES ({_R119_ASSIGNMENT}, '{_R119_PROFILE}', 'include', 'a second note')",
)
_R119_DECISIONS = text(
    "SELECT to_jsonb(d) FROM public.screening_decisions d "
    f"WHERE reviewer_id = '{_R119_PROFILE}' ORDER BY created_at"
)
_R119_SHAPE = text(
    "SELECT to_regclass('public.screening_orders') IS NOT NULL, "
    "(SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass('public.screening_orders')), "
    "(SELECT array_agg(indexname::text ORDER BY indexname) FROM pg_indexes "
    " WHERE schemaname = 'public' AND tablename = 'screening_orders'), "
    "(SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' "
    " AND table_name = 'screening_decisions' AND column_name = 'sorting_version')"
)


@pytest.mark.asyncio
async def test_0119_screening_orders_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Up and down keep every decision, note and withdrawal; old decisions read null."""
    session = migration_session
    head = (
        True,
        True,
        ["ix_screening_orders_person_id", "screening_orders_pkey"],
        1,
    )

    async def shape() -> tuple[object, ...]:
        found = tuple((await session.execute(_R119_SHAPE)).one())
        await session.rollback()
        return found

    async def decisions() -> list[dict[str, object]]:
        found = [row[0] for row in await session.execute(_R119_DECISIONS)]
        await session.rollback()
        return found

    assert await shape() == head
    try:
        _run_alembic("downgrade", "0119_screening_orders-1", database_url=migration_db_url)
        assert await shape() == (False, None, None, 0)
        for stmt in _R119_SEED:
            await session.execute(text(stmt))
        await session.commit()
        before = await decisions()
        assert [row["decision"] for row in before] == ["exclude", "withdrawn", "include"]

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await shape() == head
        assert await decisions() == [{**row, "sorting_version": None} for row in before]

        _run_alembic("downgrade", "0119_screening_orders-1", database_url=migration_db_url)
        assert await decisions() == before
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        await session.execute(text(f"DELETE FROM public.projects WHERE id = '{_R119_PROJECT}'"))
        await session.commit()
    assert await shape() == head


# --- 0120: key terms of screening -------------------------------------------------
_R120_TABLES = text(
    "SELECT c.relname::text, c.relrowsecurity, "
    "(SELECT array_agg(polname::text) FROM pg_policy WHERE polrelid = c.oid), "
    "(SELECT array_agg(tgname::text) FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal), "
    "(SELECT array_agg(indexname::text ORDER BY indexname) FROM pg_indexes "
    " WHERE schemaname = 'public' AND tablename = c.relname) "
    "FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' "
    "AND c.relname IN ('screening_terms', 'screening_term_runs') ORDER BY c.relname"
)
_R120_PROFILE = "01200000-0000-4000-8000-000000000001"
_R120_PROJECT = "01200000-0000-4000-8000-000000000002"
_R120_ARTICLE = "01200000-0000-4000-8000-000000000003"
_R120_RECORD = "01200000-0000-4000-8000-000000000004"
_R120_RUN = "01200000-0000-4000-8000-000000000005"
_R120_PERSON = (
    "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
    f"('{_R120_PROFILE}', 'terms-0120@integration-test.prumo.local', "
    "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
    "INSERT INTO public.profiles (id, email, full_name) VALUES "
    f"('{_R120_PROFILE}', 'terms-0120@integration-test.prumo.local', 'Terms')",
    "INSERT INTO public.projects (id, name, created_by_id, is_active) VALUES "
    f"('{_R120_PROJECT}', 'Terms 0120', '{_R120_PROFILE}', true)",
    "INSERT INTO public.articles (id, project_id, title) VALUES "
    f"('{_R120_ARTICLE}', '{_R120_PROJECT}', 'Record')",
    "INSERT INTO public.screening_assignments (id, project_id, article_id, phase) VALUES "
    f"('{_R120_RECORD}', '{_R120_PROJECT}', '{_R120_ARTICLE}', 'title_abstract') "
    "ON CONFLICT ON CONSTRAINT uq_screening_assignments_article_phase DO UPDATE SET id = excluded.id",
)
_R120_WRITTEN = (
    "INSERT INTO public.screening_term_runs (id, project_id, created_by, request_id, "
    f"criteria_hash, engine, prompt, deadline) VALUES ('{_R120_RUN}', '{_R120_PROJECT}', "
    f"'{_R120_PROFILE}', gen_random_uuid(), '1-hash', '{{}}', '{{}}', clock_timestamp())",
    "INSERT INTO public.screening_terms (project_id, person_id, kind, term_id, term, term_key, "
    f"assignment_id) VALUES ('{_R120_PROJECT}', '{_R120_PROFILE}', 'added', "
    f"gen_random_uuid(), 'Usual care', 'usual care', '{_R120_RECORD}')",
    "INSERT INTO public.screening_terms (project_id, person_id, kind, run_id, candidate) "
    f"VALUES ('{_R120_PROJECT}', '{_R120_PROFILE}', 'dismissed', '{_R120_RUN}', 0)",
)
_R120_COUNTS = text(
    "SELECT (SELECT count(*) FROM public.screening_terms), "
    "(SELECT count(*) FROM public.screening_term_runs), "
    f"(SELECT count(*) FROM public.screening_assignments WHERE id = '{_R120_RECORD}')"
)


@pytest.mark.asyncio
async def test_0120_screening_terms_roundtrip(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The downgrade drops both tables with their rows and leaves the record they name; the
    re-upgrade restores the head shape, empty and writable."""
    session = migration_session
    head = [
        (
            "screening_term_runs",
            True,
            None,
            None,
            [
                "ix_screening_term_runs_created_by",
                "screening_term_runs_pkey",
                "uq_screening_term_runs_open",
                "uq_screening_term_runs_request",
            ],
        ),
        (
            "screening_terms",
            True,
            None,
            ["refuse_append_only_change"],
            [
                "ix_screening_terms_assignment_id",
                "ix_screening_terms_person_id",
                "ix_screening_terms_project_created",
                "ix_screening_terms_run_id",
                "screening_terms_pkey",
            ],
        ),
    ]

    async def rows(statement: TextClause = _R120_TABLES) -> list[tuple[object, ...]]:
        found = [tuple(row) for row in (await session.execute(statement)).all()]
        await session.rollback()
        return found

    async def write(statements: tuple[str, ...]) -> None:
        for statement in statements:
            await session.execute(text(statement))
        await session.commit()

    assert await rows() == head
    try:
        await write(_R120_PERSON + _R120_WRITTEN)
        assert await rows(_R120_COUNTS) == [(2, 1, 1)]

        _run_alembic("downgrade", "0120_screening_terms-1", database_url=migration_db_url)
        assert await rows() == []

        _run_alembic("upgrade", "head", database_url=migration_db_url)
        assert await rows() == head
        assert await rows(_R120_COUNTS) == [(0, 0, 1)]
        await write(_R120_WRITTEN)
        assert await rows(_R120_COUNTS) == [(2, 1, 1)]
    finally:
        # The scratch database is shared by the whole session.
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        await write(
            (
                f"DELETE FROM public.projects WHERE id = '{_R120_PROJECT}'",
                f"DELETE FROM public.profiles WHERE id = '{_R120_PROFILE}'",
                f"DELETE FROM auth.users WHERE id = '{_R120_PROFILE}'",
            )
        )


# --- 0121: AI match of screening --------------------------------------------------
_R121_ID = "01210000-0000-4000-8000-0000000000{:02x}".format
_R121_PROFILE, _R121_COLLEAGUE, _R121_PROJECT, _R121_RUN = (_R121_ID(n) for n in range(1, 5))
_R121_SUGGESTION, _R121_MARKED, _R121_MARKED_AGAIN, _R121_CONSENT = (
    _R121_ID(n) for n in range(5, 9)
)
_R121_OLD_SHAPE = (
    "outcome, suggestion, criteria, confidence, reason, error_code, input_text, generation_snapshot"
)


def _r121_article(n: int) -> str:
    return _R121_ID(0x20 + n)


def _r121_record(n: int) -> str:
    return (
        "(SELECT id FROM public.screening_assignments WHERE phase = 'title_abstract' "
        f"AND article_id = '{_r121_article(n)}')"
    )


_R121_SEED = (
    *(
        statement
        for person, name in ((_R121_PROFILE, "one"), (_R121_COLLEAGUE, "two"))
        for statement in (
            "INSERT INTO auth.users (id, email, instance_id, aud, role) VALUES "
            f"('{person}', 'match-{name}-0121@integration-test.prumo.local', "
            "'00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated')",
            "INSERT INTO public.profiles (id, email) VALUES "
            f"('{person}', 'match-{name}-0121@integration-test.prumo.local')",
        )
    ),
    "INSERT INTO public.projects (id, name, created_by_id, is_active, settings) VALUES "
    f"('{_R121_PROJECT}', 'Match 0121', '{_R121_PROFILE}', true, "
    '\'{"screening": {"ai_visible": true, "ai_visible_since": "2026-11-03"}}\')',
    *(
        "INSERT INTO public.articles (id, project_id, title) VALUES "
        f"('{_r121_article(n)}', '{_R121_PROJECT}', 'Record {n}')"
        for n in range(12)
    ),
    "INSERT INTO public.screening_policies (project_id, phase, decides) VALUES "
    f"('{_R121_PROJECT}', 'title_abstract', 'one_person'), ('{_R121_PROJECT}', 'full_text', 'none')",
    # The two answers of production, which no AI touched.
    "INSERT INTO public.screening_decisions (assignment_id, reviewer_id, decision, rationale) "
    f"VALUES ({_r121_record(0)}, '{_R121_PROFILE}', 'include', 'a note'), "
    f"({_r121_record(1)}, '{_R121_PROFILE}', 'exclude', NULL)",
    # An old run with a row of each old outcome.
    "INSERT INTO public.screening_ai_runs (id, project_id, created_by, engine, prompt, "
    f"assignment_ids) SELECT '{_R121_RUN}', '{_R121_PROJECT}', '{_R121_PROFILE}', "
    '\'{"provider": "openai", "model": "m"}\', \'{"name": "screening_title_abstract", '
    '"version": "v1", "protocol_revision": 1}\', array_agg(id) '
    f"FROM public.screening_assignments WHERE project_id = '{_R121_PROJECT}'",
    f"INSERT INTO public.screening_ai_suggestions (id, run_id, assignment_id, {_R121_OLD_SHAPE}) "
    f"VALUES ('{_R121_SUGGESTION}', '{_R121_RUN}', {_r121_record(2)}, 'ok', 'include', '[]', 0.8, "
    "'because', NULL, 'text', '{}')",
    f"INSERT INTO public.screening_ai_suggestions (run_id, assignment_id, {_R121_OLD_SHAPE}) "
    f"VALUES ('{_R121_RUN}', {_r121_record(3)}, 'failed', NULL, NULL, NULL, NULL, 'X', 'text', "
    f"NULL), ('{_R121_RUN}', {_r121_record(4)}, 'no_abstract', NULL, NULL, NULL, NULL, NULL, NULL, "
    "NULL)",
    # Two marked answers of one person on one suggestion, and a marked ruling of another.
    "INSERT INTO public.screening_decisions (id, assignment_id, reviewer_id, decision, "
    "ai_suggestion_id, ai_visible_at_decision, created_at) VALUES "
    f"('{_R121_MARKED}', {_r121_record(2)}, '{_R121_PROFILE}', 'include', '{_R121_SUGGESTION}', "
    f"true, '2026-11-03 10:00+00'), ('{_R121_MARKED_AGAIN}', {_r121_record(2)}, "
    f"'{_R121_PROFILE}', 'maybe', '{_R121_SUGGESTION}', true, '2026-11-03 11:00+00')",
    "INSERT INTO public.screening_arbitrations (assignment_id, decision, decided_by, "
    "ai_suggestion_id, ai_visible_at_decision, created_at) VALUES "
    f"({_r121_record(2)}, 'include', '{_R121_COLLEAGUE}', '{_R121_SUGGESTION}', true, "
    "'2026-11-03 12:00+00')",
)
# Every row that was there, without the columns the migration adds.
_R121_OLD_ROWS = text(
    "SELECT to_jsonb(a)::text FROM public.screening_assignments a WHERE project_id = :p "
    "UNION ALL SELECT to_jsonb(d)::text FROM public.screening_decisions d "
    "JOIN public.screening_assignments a ON a.id = d.assignment_id WHERE a.project_id = :p "
    "UNION ALL SELECT to_jsonb(r)::text FROM public.screening_arbitrations r "
    "JOIN public.screening_assignments a ON a.id = r.assignment_id WHERE a.project_id = :p "
    "UNION ALL SELECT (to_jsonb(p) - 'ai_match' - 'line' - 'match_shows')::text "
    "FROM public.screening_policies p WHERE p.project_id = :p "
    "UNION ALL SELECT (to_jsonb(r) - 'phase' - 'identity' - 'consent_id')::text "
    "FROM public.screening_ai_runs r WHERE r.project_id = :p AND r.id = :run "
    "UNION ALL SELECT (to_jsonb(s) - 'side' - 'match' - 'input_hash')::text "
    "FROM public.screening_ai_suggestions s WHERE s.run_id = :run "
    "UNION ALL SELECT settings::text FROM public.projects WHERE id = :p "
    "ORDER BY 1"
)
_R121_ADDED = text(
    "SELECT (SELECT array_agg(DISTINCT (phase, identity, consent_id)::text) "
    " FROM public.screening_ai_runs WHERE project_id = :p), "
    "(SELECT array_agg(DISTINCT (s.side, s.match, s.input_hash)::text) "
    " FROM public.screening_ai_suggestions s WHERE s.run_id = :run), "
    "(SELECT array_agg(DISTINCT (ai_match, line)::text) "
    " FROM public.screening_policies WHERE project_id = :p)"
)
_R121_VIEWS = text(
    "SELECT v.person_id::text, v.suggestion_id::text, v.what, v.show_now, v.first_seen_at "
    "FROM public.screening_ai_views v "
    "JOIN public.screening_assignments a ON a.id = v.assignment_id "
    "WHERE a.project_id = :p ORDER BY v.first_seen_at"
)
_R121_STATE = text(
    "SELECT to_regclass('public.screening_ai_consents') IS NOT NULL, "
    "to_regclass('public.screening_ai_views') IS NOT NULL, "
    "to_regprocedure('public.refuse_screening_ai_consent_change()') IS NOT NULL, "
    "(SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND "
    " (table_name, column_name) IN (('screening_ai_runs', 'phase'), "
    " ('screening_ai_runs', 'identity'), ('screening_ai_runs', 'consent_id'), "
    " ('screening_ai_suggestions', 'side'), ('screening_ai_suggestions', 'match'), "
    " ('screening_ai_suggestions', 'input_hash'), ('screening_policies', 'ai_match'), "
    " ('screening_policies', 'line'))), "
    "(SELECT count(*) FROM pg_constraint WHERE conname IN "
    " ('ck_screening_decisions_ai_flag', 'ck_screening_arbitrations_ai_flag'))"
)
# What the new server stores: a policy with AI and a line, a consent, its run, a scored record,
# one that cannot be scored, a failed one and a view.
_R121_NEW_ROWS = (
    "INSERT INTO public.screening_policies (project_id, phase, decides, ai_match, line) VALUES "
    f"('{_R121_PROJECT}', 'title_abstract', 'one_person', true, 45)",
    "INSERT INTO public.screening_ai_consents (id, project_id, phase, created_by, engine, "
    f"key_owner, identity, record_limit) VALUES ('{_R121_CONSENT}', '{_R121_PROJECT}', "
    f"'title_abstract', '{_R121_PROFILE}', '{{}}', 'user', 'i', 500)",
    "INSERT INTO public.screening_ai_runs (id, project_id, created_by, engine, prompt, identity, "
    f"consent_id, assignment_ids) SELECT '{_R121_ID(9)}', '{_R121_PROJECT}', '{_R121_PROFILE}', "
    f"'{{}}', '{{}}', 'i', '{_R121_CONSENT}', array_agg(id) "
    f"FROM public.screening_assignments WHERE project_id = '{_R121_PROJECT}'",
    "INSERT INTO public.screening_ai_suggestions (id, run_id, assignment_id, outcome, criteria, "
    "reason, side, match, input_hash, generation_snapshot) VALUES "
    f"('{_R121_ID(10)}', '{_R121_ID(9)}', {_r121_record(5)}, 'read', '[]', 'because', 'exclude', "
    "18, 'h', '{}')",
    "INSERT INTO public.screening_ai_suggestions (run_id, assignment_id, outcome, error_code, "
    f"input_hash) VALUES ('{_R121_ID(9)}', {_r121_record(6)}, 'too_long', NULL, 'h'), "
    f"('{_R121_ID(9)}', {_r121_record(7)}, 'failed', 'X', 'h')",
    "INSERT INTO public.screening_ai_views (assignment_id, person_id, suggestion_id, what) VALUES "
    f"({_r121_record(5)}, '{_R121_PROFILE}', '{_R121_ID(10)}', 'match')",
)


@pytest_asyncio.fixture
async def match_0121(
    migration_db_url: str, migration_session: AsyncSession
) -> AsyncGenerator[None, None]:
    """The scratch database one step before 0121 with the rows a project can hold there,
    upgraded; cleaned after the test, since the whole session shares it."""
    session = migration_session
    try:
        _run_alembic("downgrade", "0121_screening_ai_match-1", database_url=migration_db_url)
        for statement in _R121_SEED:
            await session.execute(text(statement))
        await session.commit()
        yield
    finally:
        await session.rollback()
        _run_alembic("upgrade", "head", database_url=migration_db_url)
        people = f"('{_R121_PROFILE}', '{_R121_COLLEAGUE}')"
        for statement in (
            f"DELETE FROM public.projects WHERE id = '{_R121_PROJECT}'",
            f"DELETE FROM public.profiles WHERE id IN {people}",
            f"DELETE FROM auth.users WHERE id IN {people}",
        ):
            await session.execute(text(statement))
        await session.commit()


@pytest.mark.asyncio
@pytest.mark.usefixtures("match_0121")
async def test_the_two_production_answers_and_every_old_ai_row_survive(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Up, down and up, the second time with the rows of the new server: nothing that was
    there changes, and the AI is off. The downgrade takes only what the new server stored."""
    session = migration_session

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        params = {"p": _R121_PROJECT, "run": _R121_RUN}
        wanted = {name: params[name] for name in params if f":{name}" in statement.text}
        found = [tuple(row) for row in await session.execute(statement, wanted)]
        await session.rollback()
        return found

    assert await rows(_R121_STATE) == [(False, False, False, 0, 2)]
    before = await rows(_R121_OLD_ROWS)
    # 12 records and the full-text one of each record with a counted Include, 4 answers,
    # a ruling, 2 choices, a run with 3 rows, the settings.
    assert len(before) >= 24

    head = [(True, True, True, 8, 0)]
    added = [(["(title_abstract,,)"], ["(,,)"], ["(f,)"])]
    _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await rows(_R121_STATE) == head
    assert await rows(_R121_OLD_ROWS) == before
    assert await rows(_R121_ADDED) == added

    for statement in _R121_NEW_ROWS:
        await session.execute(text(statement))
    await session.commit()
    _run_alembic("downgrade", "0121_screening_ai_match-1", database_url=migration_db_url)
    assert await rows(_R121_STATE) == [(False, False, False, 0, 2)]
    left = await rows(_R121_OLD_ROWS)
    assert [row for row in left if row in before] == before
    assert len(left) == len(before) + 1, "only the choice of who decides stays"
    runs = text("SELECT id::text FROM public.screening_ai_runs WHERE project_id = :p")
    assert await rows(runs) == [(_R121_RUN,)]

    _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await rows(_R121_STATE) == head
    assert await rows(_R121_OLD_ROWS) == left
    assert await rows(_R121_ADDED) == added


@pytest.mark.asyncio
@pytest.mark.usefixtures("match_0121")
async def test_a_marked_answer_gets_one_earlier_view(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """One mark for a person and a suggestion, at that person's first marked answer, so that
    no marked answer is older than its view. A ruling marks who ruled."""
    _run_alembic("upgrade", "head", database_url=migration_db_url)
    found = await migration_session.execute(_R121_VIEWS, {"p": _R121_PROJECT})
    assert [tuple(row) for row in found] == [
        (_R121_PROFILE, _R121_SUGGESTION, "earlier", False, datetime(2026, 11, 3, 10, tzinfo=UTC)),
        (
            _R121_COLLEAGUE,
            _R121_SUGGESTION,
            "earlier",
            False,
            datetime(2026, 11, 3, 12, tzinfo=UTC),
        ),
    ]


# --- 0122: one person, AI first ----------------------------------------------------------
_R122_ROWS = text(
    "SELECT (to_jsonb(p) - 'match_shows')::text FROM public.screening_policies p "
    "WHERE p.project_id = :p "
    "UNION ALL SELECT to_jsonb(v)::text FROM public.screening_ai_views v "
    "JOIN public.screening_assignments a ON a.id = v.assignment_id WHERE a.project_id = :p "
    "ORDER BY 1"
)
_R122_SHOWS = text(
    "SELECT array_agg(DISTINCT match_shows) FROM public.screening_policies WHERE project_id = :p"
)
_R122_CHECKS = text(
    "SELECT conname, pg_get_constraintdef(oid) LIKE '%order%' FROM pg_constraint "
    "WHERE conrelid IN ('public.screening_policies'::regclass, "
    " 'public.screening_ai_views'::regclass) "
    "AND conname IN ('ck_screening_ai_views_what', 'ck_screening_policies_match_shows', "
    " 'ck_screening_policies_before_needs_ai') ORDER BY 1"
)
# What the new server stores: the choice of AI first, a record it placed, and a side shown.
_R122_NEW_ROWS = (
    "INSERT INTO public.screening_policies (project_id, phase, decides, ai_match, match_shows, "
    f"line) VALUES ('{_R121_PROJECT}', 'title_abstract', 'one_person', true, 'before', 45)",
    "INSERT INTO public.screening_ai_views (assignment_id, person_id, suggestion_id, what) VALUES "
    f"({_r121_record(5)}, '{_R121_PROFILE}', '{_R121_ID(10)}', 'order'), "
    f"({_r121_record(5)}, '{_R121_PROFILE}', '{_R121_ID(10)}', 'suggestion')",
)


@pytest.mark.asyncio
@pytest.mark.usefixtures("match_0121")
async def test_ai_first_goes_up_and_down_over_the_rows_of_the_ai_match(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Up changes no row, and every choice shows the match after the answer. Down takes the
    marks of both new kinds alone, and an AI first choice stays as the tick with its line."""
    session, project = migration_session, {"p": _R121_PROJECT}

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        found = [
            tuple(row)
            for row in await session.execute(statement, project if ":p" in statement.text else {})
        ]
        await session.rollback()
        return found

    _run_alembic("upgrade", "0121_screening_ai_match", database_url=migration_db_url)
    for statement in _R121_NEW_ROWS:
        await session.execute(text(statement))
    await session.commit()
    before = await rows(_R122_ROWS)
    assert await rows(_R122_CHECKS) == [("ck_screening_ai_views_what", False)]

    head = [
        ("ck_screening_ai_views_what", True),
        ("ck_screening_policies_before_needs_ai", False),
        ("ck_screening_policies_match_shows", False),
    ]
    _run_alembic("upgrade", "0122_screening_ai_first", database_url=migration_db_url)
    assert await rows(_R122_CHECKS) == head
    assert await rows(_R122_ROWS) == before
    assert await rows(_R122_SHOWS) == [(["after"],)]

    for statement in _R122_NEW_ROWS:
        await session.execute(text(statement))
    await session.commit()
    _run_alembic("downgrade", "0121_screening_ai_match", database_url=migration_db_url)
    assert await rows(_R122_CHECKS) == [("ck_screening_ai_views_what", False)]
    left = await rows(text(_R122_ROWS.text.replace(" - 'match_shows'", "")))
    assert [row for row in left if row in before] == before
    assert len(left) == len(before) + 1, "only the choice stays, without what it showed"

    _run_alembic("upgrade", "0122_screening_ai_first", database_url=migration_db_url)
    assert await rows(_R122_SHOWS) == [(["after"],)]


# --- 0123: the random check -----------------------------------------------------------------
_R123_STATE = text(
    "SELECT to_regclass('public.screening_ai_checks') IS NOT NULL, "
    "to_regclass('public.screening_ai_check_records') IS NOT NULL, "
    "(SELECT count(*) FROM pg_proc WHERE proname IN "
    " ('refuse_screening_ai_check_change', 'refuse_ai_check_record_change'))"
)
_R123_ROWS = text(
    "SELECT to_jsonb(p)::text FROM public.screening_policies p WHERE p.project_id = :p "
    "UNION ALL SELECT to_jsonb(a)::text FROM public.screening_assignments a "
    "WHERE a.project_id = :p "
    "UNION ALL SELECT to_jsonb(d)::text FROM public.screening_decisions d "
    "JOIN public.screening_assignments a ON a.id = d.assignment_id WHERE a.project_id = :p "
    "UNION ALL SELECT to_jsonb(s)::text FROM public.screening_ai_suggestions s "
    "JOIN public.screening_assignments a ON a.id = s.assignment_id WHERE a.project_id = :p "
    "UNION ALL SELECT to_jsonb(v)::text FROM public.screening_ai_views v "
    "JOIN public.screening_assignments a ON a.id = v.assignment_id WHERE a.project_id = :p "
    "ORDER BY 1"
)
_R123_COUNTS = text(
    "SELECT (SELECT count(*) FROM public.screening_ai_checks), "
    "(SELECT count(*) FROM public.screening_ai_check_records)"
)
# What the new server stores: a finished check with a judged record and one whose reading failed,
# and an open one.
_R123_NEW_ROWS = (
    "INSERT INTO public.screening_ai_checks (id, project_id, number, identity, needed, drawn, "
    f"started_by) VALUES ('{_R121_ID(11)}', '{_R121_PROJECT}', 1, 'i', 1, 2, '{_R121_PROFILE}')",
    "INSERT INTO public.screening_ai_check_records (check_id, position, assignment_id, "
    f"suggestion_id) VALUES ('{_R121_ID(11)}', 1, {_r121_record(5)}, '{_R121_ID(10)}'), "
    f"('{_R121_ID(11)}', 2, {_r121_record(7)}, NULL)",
    "UPDATE public.screening_ai_check_records SET person_outcome = 'include', would_drop = true "
    f"WHERE check_id = '{_R121_ID(11)}' AND position = 1",
    "UPDATE public.screening_ai_checks SET ended_at = now(), ended_by = started_by, "
    "ended_how = 'too_few', answered = 2, kept = 1, left_review = 0, dropped = 1, "
    f"placed_before = 0, seen_before = 0 WHERE id = '{_R121_ID(11)}'",
    "INSERT INTO public.screening_ai_checks (project_id, number, identity, needed, drawn, "
    f"started_by) VALUES ('{_R121_PROJECT}', 2, 'j', 2, 1, '{_R121_PROFILE}')",
)


@pytest.mark.asyncio
@pytest.mark.usefixtures("match_0121")
async def test_the_random_check_goes_up_and_down_over_the_rows_of_the_ai(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """Up changes no row; down takes the checks and nothing else; up again starts empty."""
    session = migration_session

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        params = {"p": _R121_PROJECT} if ":p" in statement.text else {}
        found = [tuple(row) for row in await session.execute(statement, params)]
        await session.rollback()
        return found

    async def store(statements: tuple[str, ...]) -> None:
        for statement in statements:
            await session.execute(text(statement))
        await session.commit()

    _run_alembic("upgrade", "0122_screening_ai_first", database_url=migration_db_url)
    await store(_R121_NEW_ROWS + _R122_NEW_ROWS)
    before = await rows(_R123_ROWS)
    assert await rows(_R123_STATE) == [(False, False, 0)]

    _run_alembic("upgrade", "0123_ai_random_check", database_url=migration_db_url)
    assert await rows(_R123_STATE) == [(True, True, 2)]
    assert await rows(_R123_ROWS) == before
    await store(_R123_NEW_ROWS)
    assert await rows(_R123_COUNTS) == [(2, 2)]

    _run_alembic("downgrade", "0122_screening_ai_first", database_url=migration_db_url)
    assert await rows(_R123_STATE) == [(False, False, 0)]
    assert await rows(_R123_ROWS) == before

    _run_alembic("upgrade", "0123_ai_random_check", database_url=migration_db_url)
    assert await rows(_R123_STATE) == [(True, True, 2)]
    assert await rows(_R123_COUNTS) == [(0, 0)]


# --- 0124: AI only ---------------------------------------------------------------------------
_R124_STATE = text(
    "SELECT to_regclass('public.screening_ai_decisions') IS NOT NULL, "
    "to_regprocedure('public.refuse_screening_ai_decision_change()') IS NOT NULL, "
    "(SELECT count(*) FROM information_schema.columns WHERE table_schema = 'public' AND "
    " (table_name, column_name) IN (('screening_ai_checks', 'stopped_at'), "
    " ('screening_ai_checks', 'stopped_why'), ('screening_ai_check_records', 'handled_at'), "
    " ('screening_ai_check_records', 'left_because'))), "
    "(SELECT pg_get_constraintdef(oid) LIKE '%ai_only%' FROM pg_constraint "
    " WHERE conname = 'ck_screening_policies_decides'), "
    "(SELECT count(*) FROM pg_proc WHERE proname IN ('refuse_screening_ai_check_change', "
    " 'refuse_ai_check_record_change') AND prosrc ~ 'stopping|handled_at')"
)
_R124_ROWS = text(
    _R123_ROWS.text.replace(
        "ORDER BY 1",
        "UNION ALL SELECT (to_jsonb(c) - 'stopped_at' - 'stopped_why')::text "
        "FROM public.screening_ai_checks c WHERE c.project_id = :p "
        "UNION ALL SELECT (to_jsonb(r) - 'handled_at' - 'left_because')::text "
        "FROM public.screening_ai_check_records r "
        "JOIN public.screening_ai_checks c ON c.id = r.check_id WHERE c.project_id = :p "
        "ORDER BY 1",
    )
)
_R124_CHOICES = text(
    "SELECT decides, ai_match, line FROM public.screening_policies "
    "WHERE project_id = :p AND phase = 'title_abstract' ORDER BY created_at DESC LIMIT 1"
)
# What the new server stores: the choice, a decision, its withdrawal and a record left to a person.
_R124_NEW_ROWS = (
    "INSERT INTO public.screening_policies (project_id, phase, decides, ai_match) VALUES "
    f"('{_R121_PROJECT}', 'title_abstract', 'ai_only', true)",
    "INSERT INTO public.screening_ai_decisions (id, check_id, assignment_id, suggestion_id, "
    f"decision, criterion, quote) VALUES ('{_R121_ID(12)}', '{_R121_ID(11)}', {_r121_record(5)}, "
    f"'{_R121_ID(10)}', 'exclude', 'Adults', 'in mice')",
    "INSERT INTO public.screening_ai_decisions (check_id, assignment_id, suggestion_id, decision, "
    f"withdraws_id, withdrawn_by) VALUES ('{_R121_ID(11)}', {_r121_record(5)}, '{_R121_ID(10)}', "
    f"'withdrawn', '{_R121_ID(12)}', '{_R121_PROFILE}')",
    "UPDATE public.screening_ai_check_records SET handled_at = now(), left_because = 'rule' "
    f"WHERE check_id = '{_R121_ID(11)}' AND position = 2",
)


@pytest.mark.asyncio
@pytest.mark.usefixtures("match_0121")
async def test_ai_only_goes_up_and_down_over_a_check_and_its_result(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    """The results of the checks survive both ways. Down takes what the AI decided, and the
    choice of AI only stays as one person with the AI match."""
    session = migration_session

    async def rows(statement: TextClause) -> list[tuple[object, ...]]:
        params = {"p": _R121_PROJECT} if ":p" in statement.text else {}
        found = [tuple(row) for row in await session.execute(statement, params)]
        await session.rollback()
        return found

    async def store(statements: tuple[str, ...]) -> None:
        for statement in statements:
            await session.execute(text(statement))
        await session.commit()

    old, new = [(False, False, 0, False, 0)], [(True, True, 4, True, 2)]
    _run_alembic("upgrade", "0123_ai_random_check", database_url=migration_db_url)
    await store(_R121_NEW_ROWS + _R122_NEW_ROWS + _R123_NEW_ROWS)
    before = await rows(_R124_ROWS)
    assert await rows(_R124_STATE) == old

    _run_alembic("upgrade", "0124_ai_only", database_url=migration_db_url)
    assert await rows(_R124_STATE) == new
    assert await rows(_R124_ROWS) == before
    await store(_R124_NEW_ROWS)
    assert await rows(_R124_CHOICES) == [("ai_only", True, None)]

    _run_alembic("downgrade", "0123_ai_random_check", database_url=migration_db_url)
    assert await rows(_R124_STATE) == old
    assert await rows(_R124_CHOICES) == [("one_person", True, None)]
    left = await rows(_R124_ROWS)
    assert [row for row in left if row in before] == before
    assert len(left) == len(before) + 1, "only the choice stays, as one person"

    _run_alembic("upgrade", "0124_ai_only", database_url=migration_db_url)
    assert await rows(_R124_STATE) == new
    count = text("SELECT count(*) FROM public.screening_ai_decisions")
    assert await rows(count) == [(0,)]


# --- 0125: invitations to a project ----------------------------------------------------------
_R125_STATE = text(
    "SELECT to_regclass('public.project_invitations') IS NOT NULL, "
    "to_regprocedure('public.find_user_id_by_email(text, uuid)') IS NOT NULL, "
    "has_table_privilege('authenticated', 'public.project_members', 'INSERT, UPDATE, DELETE'), "
    "(SELECT prosrc LIKE '%is_project_member%' FROM pg_proc WHERE proname = 'get_project_members'), "
    "(SELECT prosrc LIKE '%auth.uid()%' FROM pg_proc WHERE proname = 'create_project_with_member')"
)


@pytest.mark.asyncio
async def test_0125_gives_the_team_one_door_and_takes_it_back(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def state() -> tuple[object, ...]:
        found = tuple((await migration_session.execute(_R125_STATE)).one())
        await migration_session.rollback()
        return found

    new, old = (True, False, False, True, True), (False, True, True, False, False)
    _run_alembic("upgrade", "0125_project_invitations", database_url=migration_db_url)
    assert await state() == new
    _run_alembic("downgrade", "0124_ai_only", database_url=migration_db_url)
    assert await state() == old
    _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await state() == new


# --- 0126: what the browser may do -----------------------------------------------------------
_R126_ACL = text(
    "SELECT c.relname, x.privilege_type FROM pg_class c "
    "CROSS JOIN LATERAL aclexplode(c.relacl) x "
    "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'r' "
    "AND x.grantee = 'authenticated'::regrole "
    "UNION SELECT c.relname || '.' || a.attname, x.privilege_type FROM pg_class c "
    "JOIN pg_attribute a ON a.attrelid = c.oid "
    "CROSS JOIN LATERAL aclexplode(a.attacl) x "
    "WHERE c.relnamespace = 'public'::regnamespace AND x.grantee = 'authenticated'::regrole "
    "UNION SELECT p.proname, 'EXECUTE' FROM pg_proc p WHERE p.pronamespace = "
    "'public'::regnamespace AND p.proname = 'calculate_model_progress' "
    "AND has_function_privilege('authenticated', p.oid, 'EXECUTE')"
)


@pytest.mark.asyncio
async def test_0126_narrows_the_rights_of_the_browser_and_gives_them_back(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def rights() -> set[tuple[str, str]]:
        found = {(row[0], row[1]) for row in await migration_session.execute(_R126_ACL)}
        await migration_session.rollback()
        return found

    _run_alembic("downgrade", "0125_project_invitations", database_url=migration_db_url)
    before = await rights()
    _run_alembic("upgrade", "0126_browser_rights", database_url=migration_db_url)
    after = await rights()
    assert {("extraction_runs", "INSERT"), ("calculate_model_progress", "EXECUTE")} <= before
    assert ("profiles.full_name", "UPDATE") in after
    assert not [r for r in after if r[0] in {"extraction_runs", "calculate_model_progress"}]
    _run_alembic("downgrade", "0125_project_invitations", database_url=migration_db_url)
    assert await rights() == before
    _run_alembic("upgrade", "0126_browser_rights", database_url=migration_db_url)
    assert await rights() == after
    _run_alembic("upgrade", "head", database_url=migration_db_url)


# --- 0127: an article stays in its project; the role helpers answer for oneself --------------

_R127_RULES = text(
    """
    SELECT p.proname, md5(regexp_replace(p.prosrc, '\\s+', '', 'g')), p.proacl::text
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND (p.proname ~ '^is_project_' OR p.proname = 'refuse_article_project_change')
    UNION ALL
    SELECT tgname, 'trigger', NULL FROM pg_trigger
    WHERE NOT tgisinternal AND tgrelid = 'public.articles'::regclass
    """
)


@pytest.mark.asyncio
async def test_0127_adds_two_rules_and_takes_them_back(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def rules() -> dict[str, set[tuple[str, str | None]]]:
        found: dict[str, set[tuple[str, str | None]]] = {}
        for name, body, grants in await migration_session.execute(_R127_RULES):
            found.setdefault(name, set()).add((body, grants))
        await migration_session.rollback()
        return found

    helpers = {f"is_project_{who}" for who in ("member", "manager", "reviewer", "arbitrator")}

    def grants(found: dict[str, set[tuple[str, str | None]]]) -> dict[str, set[str | None]]:
        return {name: {acl for _, acl in found[name]} for name in helpers}

    _run_alembic("downgrade", "0126_browser_rights", database_url=migration_db_url)
    before = await rules()
    _run_alembic("upgrade", "0127_two_rules", database_url=migration_db_url)
    after = await rules()
    assert set(after) - set(before) == {"refuse_article_project_change"}
    assert all(before[name] != after[name] for name in helpers)
    assert grants(before) == grants(after)
    _run_alembic("downgrade", "0126_browser_rights", database_url=migration_db_url)
    assert set(await rules()) == set(before)
    assert grants(await rules()) == grants(before)
    _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert await rules() == after


# --- 0128: an entry is removed by the API alone ----------------------------------------------


@pytest.mark.asyncio
async def test_0128_takes_the_right_to_remove_an_entry_and_gives_it_back(
    migration_db_url: str, migration_session: AsyncSession
) -> None:
    async def may_delete() -> bool:
        found = await migration_session.execute(
            text(
                "SELECT has_table_privilege('authenticated', 'public.extraction_instances', "
                "'DELETE')"
            )
        )
        await migration_session.rollback()
        return found.scalar_one()

    _run_alembic("downgrade", "0127_two_rules", database_url=migration_db_url)
    assert await may_delete()
    _run_alembic("upgrade", "0128_entry_removal_api_only", database_url=migration_db_url)
    assert not await may_delete()
    _run_alembic("downgrade", "0127_two_rules", database_url=migration_db_url)
    assert await may_delete()
    _run_alembic("upgrade", "head", database_url=migration_db_url)
    assert not await may_delete()
