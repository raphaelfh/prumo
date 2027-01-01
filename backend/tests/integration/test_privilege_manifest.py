"""The privilege manifest is the truth for who may touch ``public``.

``pg_restore --no-owner --no-privileges`` drops every ACL and Supabase's
default privileges re-grant everything to ``anon`` and ``authenticated``, so
every REVOKE a migration ever did is gone in a restored database. These tests
pin the manifest (``app/infrastructure/privileges/manifest.json``) to the
live ACLs of a migration-built database and prove the apply step repairs a
simulated restore.

Everything that opens privileges does so inside the ``db_session``
transaction, which the fixture rolls back: the shared database keeps exactly
the ACLs the manifest names.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.infrastructure.privileges import acl
from app.infrastructure.privileges.plan import KINDS, REGENERATE, Live, Snapshot, plan

pytestmark = pytest.mark.asyncio

_REGENERATE = REGENERATE
_BACKEND = Path(__file__).resolve().parents[2]


async def _live(db: AsyncSession) -> Live:
    conn = await db.connection()
    await conn.exec_driver_sql("SET LOCAL search_path = public, pg_catalog")
    return await acl.read_live(conn)


async def _held(db: AsyncSession) -> Snapshot:
    return (await _live(db)).privileges


async def test_manifest_matches_the_migration_built_database(db_session: AsyncSession) -> None:
    """The gate: a new table, sequence or function without a manifest entry fails here."""
    live = await _live(db_session)
    manifest = acl.load_manifest()

    unknown = {k: sorted(set(live.privileges[k]) - set(manifest[k])) for k in KINDS}
    gone = {k: sorted(set(manifest[k]) - set(live.privileges[k])) for k in KINDS}
    assert not any(unknown.values()), (
        f"live objects the privilege manifest does not declare: {unknown}. "
        f"Decide their grants in the migration (REVOKE what anon/authenticated must not "
        f"hold), then regenerate: {_REGENERATE} and commit the manifest diff."
    )
    assert not any(gone.values()), (
        f"manifest names objects that do not exist: {gone}. Regenerate: {_REGENERATE}"
    )
    planned = plan(manifest, live)
    assert planned.changes == [] and planned.blockers == [], (
        f"live ACLs differ from the manifest: {planned}. "
        f"If a migration changed grants on purpose, regenerate: {_REGENERATE}"
    )


async def test_apply_is_a_noop_on_a_migration_built_database(db_session: AsyncSession) -> None:
    conn = await db_session.connection()
    assert await acl.apply(conn) == []


async def test_apply_repairs_a_simulated_restore(db_session: AsyncSession) -> None:
    """Re-open what a restore re-opens, then converge back to the manifest."""
    conn = await db_session.connection()
    manifest = acl.load_manifest()
    # A table the manifest keeps closed and a SECURITY DEFINER trigger function
    # plus a SECURITY DEFINER helper, opened to everybody.
    closed_tables = [t for t, g in manifest["tables"].items() if not g["anon"]][:2]
    assert len(closed_tables) == 2
    for table in closed_tables:
        await conn.exec_driver_sql(f'GRANT ALL ON TABLE public."{table}" TO anon, authenticated')
    for fn in ("handle_new_user()", "enforce_min_one_manager()", "is_project_member(uuid,uuid)"):
        await conn.exec_driver_sql(f"GRANT EXECUTE ON FUNCTION public.{fn} TO PUBLIC, anon")
        await conn.exec_driver_sql(f"GRANT EXECUTE ON FUNCTION public.{fn} TO authenticated")
    assert plan(manifest, await _live(db_session)).changes != []

    changes = await acl.apply(conn)

    assert {(c.action, c.identity) for c in changes} >= {
        ("REVOKE", closed_tables[0]),
        ("REVOKE", "handle_new_user()"),
        ("REVOKE", "enforce_min_one_manager()"),
        ("REVOKE", "is_project_member(uuid,uuid)"),
    }
    assert await _held(db_session) == manifest
    assert await acl.apply(conn) == []


async def test_apply_grants_what_the_manifest_declares_but_is_missing(
    db_session: AsyncSession,
) -> None:
    conn = await db_session.connection()
    manifest = acl.load_manifest()
    await conn.exec_driver_sql(
        "REVOKE EXECUTE ON FUNCTION public.is_project_member(uuid,uuid) FROM authenticated"
    )
    changes = await acl.apply(conn)
    assert [(c.action, c.identity, c.grantee, c.privileges) for c in changes] == [
        ("GRANT", "is_project_member(uuid,uuid)", "authenticated", ("EXECUTE",))
    ]
    assert await _held(db_session) == manifest


async def test_apply_fails_loudly_on_an_object_the_manifest_does_not_know(
    db_session: AsyncSession,
) -> None:
    conn = await db_session.connection()
    await conn.exec_driver_sql("CREATE TABLE public.zz_privilege_unknown (id int)")
    await conn.exec_driver_sql("CREATE SEQUENCE public.zz_privilege_unknown_seq")
    await conn.exec_driver_sql(
        "CREATE FUNCTION public.zz_privilege_unknown_fn() RETURNS int LANGUAGE sql AS 'SELECT 1'"
    )
    with pytest.raises(acl.PrivilegeManifestError) as err:
        await acl.apply(conn)
    message = str(err.value)
    assert "zz_privilege_unknown" in message
    assert "zz_privilege_unknown_seq" in message
    assert "zz_privilege_unknown_fn()" in message
    assert _REGENERATE in message


async def test_apply_fails_loudly_on_a_manifest_object_that_does_not_exist(
    db_session: AsyncSession,
) -> None:
    conn = await db_session.connection()
    await conn.exec_driver_sql("DROP FUNCTION public.set_updated_at() CASCADE")
    with pytest.raises(acl.PrivilegeManifestError) as err:
        await acl.apply(conn)
    assert "set_updated_at()" in str(err.value)


async def test_apply_blocks_on_an_object_the_role_does_not_own(db_session: AsyncSession) -> None:
    """A role that does not own the object cannot revoke what the owner granted.

    Postgres answers with a warning, not an error, when the role holds some
    privilege on the object; the plan names the foreign owner up front instead.
    """
    conn = await db_session.connection()
    await conn.exec_driver_sql("CREATE ROLE zz_privilege_stranger NOLOGIN")
    await conn.exec_driver_sql("GRANT zz_privilege_stranger TO CURRENT_USER")
    await conn.exec_driver_sql("GRANT USAGE ON SCHEMA public TO zz_privilege_stranger")
    await conn.exec_driver_sql(
        "GRANT EXECUTE ON FUNCTION public.set_updated_at() TO anon, zz_privilege_stranger"
    )
    await conn.exec_driver_sql("SET LOCAL ROLE zz_privilege_stranger")
    try:
        with pytest.raises(acl.PrivilegeManifestError, match="is owned by .*run as the owner"):
            await acl.apply(conn)
    finally:
        await conn.exec_driver_sql("RESET ROLE")


async def test_apply_revokes_a_column_grant_the_manifest_does_not_declare(
    db_session: AsyncSession,
) -> None:
    conn = await db_session.connection()
    await conn.exec_driver_sql("GRANT UPDATE (email) ON TABLE public.profiles TO authenticated")
    changes = await acl.apply(conn)
    assert [(c.action, c.identity, c.grantee, c.privileges) for c in changes] == [
        ("REVOKE", "profiles.email", "authenticated", ("UPDATE",))
    ]
    assert await _held(db_session) == acl.load_manifest()


async def test_apply_narrows_a_table_grant_back_to_its_columns(db_session: AsyncSession) -> None:
    """What a restore leaves: the whole table, no column."""
    conn = await db_session.connection()
    await conn.exec_driver_sql("REVOKE UPDATE ON TABLE public.profiles FROM authenticated")
    await conn.exec_driver_sql("GRANT UPDATE ON TABLE public.profiles TO authenticated")
    assert await acl.apply(conn) != []
    assert await _held(db_session) == acl.load_manifest()


@pytest.mark.parametrize("grantee", ["anon", "authenticated"])
async def test_apply_refuses_a_grant_option_held_by_a_client_role(
    db_session: AsyncSession, grantee: str
) -> None:
    conn = await db_session.connection()
    await conn.exec_driver_sql(
        f"GRANT SELECT ON TABLE public.articles TO {grantee} WITH GRANT OPTION"
    )
    with pytest.raises(acl.PrivilegeManifestError, match="WITH GRANT OPTION on table articles"):
        await acl.apply(conn)


async def test_apply_revokes_a_public_grant_on_a_table(db_session: AsyncSession) -> None:
    conn = await db_session.connection()
    await conn.exec_driver_sql("GRANT SELECT ON TABLE public.articles TO PUBLIC")
    changes = await acl.apply(conn)
    assert [(c.action, c.identity, c.grantee, c.privileges) for c in changes] == [
        ("REVOKE", "articles", "public", ("SELECT",))
    ]


async def test_apply_revokes_a_public_grant_on_a_sequence(
    db_session: AsyncSession, monkeypatch: pytest.MonkeyPatch
) -> None:
    conn = await db_session.connection()
    manifest = acl.load_manifest()
    closed = {"anon": [], "authenticated": [], "public": []}
    monkeypatch.setattr(acl, "load_manifest", lambda: {**manifest, "sequences": {"zz_seq": closed}})
    await conn.exec_driver_sql("CREATE SEQUENCE public.zz_seq")
    await conn.exec_driver_sql("GRANT USAGE ON SEQUENCE public.zz_seq TO PUBLIC, anon")
    changes = await acl.apply(conn)
    # authenticated also holds its default sequence grant, which the closed entry revokes.
    assert {(c.action, c.grantee, c.privileges) for c in changes} >= {
        ("REVOKE", "public", ("USAGE",)),
        ("REVOKE", "anon", ("USAGE",)),
    }


async def test_check_reads_in_a_read_only_transaction_and_plans_without_writing() -> None:
    engine = create_async_engine(settings.migration_database_url, poolclass=NullPool)
    try:
        async with engine.connect() as conn:
            planned = await acl.check(conn)
            assert planned.changes == [] and planned.blockers == []
            with pytest.raises(DBAPIError, match="read-only transaction"):
                await conn.exec_driver_sql("CREATE TABLE public.zz_check_must_not_write (id int)")
            await conn.rollback()
    finally:
        await engine.dispose()


async def test_check_command_exits_zero_on_a_converged_database() -> None:
    done = subprocess.run(  # noqa: S603 - fixed argv, no shell
        [sys.executable, "-m", "app.infrastructure.privileges", "check"],
        cwd=_BACKEND,
        capture_output=True,
        text=True,
        check=False,
    )
    assert (done.returncode, done.stdout.strip()) == (0, "privileges: no changes"), done.stderr


# --- invariants that hold whatever the manifest says -------------------------

_SECDEF_OPEN_TO = """
    SELECT p.oid::regprocedure::text FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prosecdef
      AND NOT EXISTS (SELECT 1 FROM pg_depend d
                      WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                        AND d.deptype = 'e')
      AND {grantee_check}
    ORDER BY 1
"""


async def test_no_security_definer_function_is_open_to_anon_or_public(
    db_session: AsyncSession,
) -> None:
    anon = _SECDEF_OPEN_TO.format(grantee_check="has_function_privilege('anon', p.oid, 'EXECUTE')")
    public = _SECDEF_OPEN_TO.format(
        grantee_check=(
            "EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a "
            "WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')"
        )
    )
    assert (await db_session.execute(text(anon))).scalars().all() == []
    assert (await db_session.execute(text(public))).scalars().all() == []


async def test_no_trigger_function_is_executable_by_a_client_role(
    db_session: AsyncSession,
) -> None:
    """A trigger function fires without any EXECUTE grant, so none may hold one.

    Left open, each is an RPC endpoint on the public API (PostgREST exposes
    every executable function in an exposed schema).
    """
    rows = (
        await db_session.execute(
            text(
                "SELECT p.oid::regprocedure::text, r.rolname FROM pg_proc p "
                "CROSS JOIN (VALUES ('anon'), ('authenticated')) AS r(rolname) "
                "WHERE p.pronamespace = 'public'::regnamespace "
                "  AND p.prorettype = 'trigger'::regtype "
                "  AND has_function_privilege(r.rolname, p.oid, 'EXECUTE') "
                "ORDER BY 1, 2"
            )
        )
    ).all()
    assert rows == []


async def test_new_objects_start_closed_to_anon_and_public(db_session: AsyncSession) -> None:
    """0102's default privileges: a throwaway object created by the migration role."""
    conn = await db_session.connection()
    await conn.exec_driver_sql("CREATE TABLE public.zz_default_t (id serial)")
    await conn.exec_driver_sql(
        "CREATE FUNCTION public.zz_default_f() RETURNS int LANGUAGE sql AS 'SELECT 1'"
    )
    probes = (
        "has_table_privilege('anon', 'public.zz_default_t', 'SELECT')",
        "has_sequence_privilege('anon', 'public.zz_default_t_id_seq', 'USAGE')",
        "has_function_privilege('anon', 'public.zz_default_f()', 'EXECUTE')",
        "EXISTS (SELECT 1 FROM aclexplode((SELECT COALESCE(proacl, acldefault('f', proowner)) "
        "FROM pg_proc WHERE proname = 'zz_default_f')) WHERE grantee = 0)",
    )
    for probe in probes:
        assert (await conn.exec_driver_sql(f"SELECT {probe}")).scalar_one() is False, probe


async def test_the_manifest_covers_no_extension_object() -> None:
    """pg_trgm lives in ``public``; its functions belong to the extension."""
    assert not [
        fn for fn in acl.load_manifest()["functions"] if fn.startswith(("gtrgm_", "similarity"))
    ]


_NOT_EXTENSION = (
    "NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '{catalog}'::regclass "
    "AND d.objid = {alias}.oid AND d.deptype = 'e')"
)
_TABLE_ACL = (
    "SELECT c.relname, a.privilege_type FROM pg_class c "
    "CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a "
    "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f') "
    "AND " + _NOT_EXTENSION.format(catalog="pg_class", alias="c") + " AND {grantee} "
    "ORDER BY 1, 2"
)
_GRANTEE = "a.grantee = (SELECT oid FROM pg_roles WHERE rolname = '{role}')"


async def test_anon_holds_nothing_in_public(db_session: AsyncSession) -> None:
    """Whatever the manifest says: no table, sequence or function is open to anon."""
    anon = _GRANTEE.format(role="anon")
    rows = (await db_session.execute(text(_TABLE_ACL.format(grantee=anon)))).all()
    assert rows == [], "anon holds privileges on tables"
    sequences = (
        await db_session.execute(
            text(
                "SELECT c.relname, a.privilege_type FROM pg_class c "
                "CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('s', c.relowner))) a "
                "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' "
                "AND " + _NOT_EXTENSION.format(catalog="pg_class", alias="c") + " AND " + anon
            )
        )
    ).all()
    assert sequences == [], "anon holds privileges on sequences"
    functions = (
        await db_session.execute(
            text(
                "SELECT p.oid::regprocedure::text FROM pg_proc p "
                "CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a "
                "WHERE p.pronamespace = 'public'::regnamespace AND "
                + _NOT_EXTENSION.format(catalog="pg_proc", alias="p")
                + " AND "
                + anon
            )
        )
    ).all()
    assert functions == [], "anon holds privileges on functions"


async def test_authenticated_holds_no_privilege_that_rls_does_not_govern(
    db_session: AsyncSession,
) -> None:
    """TRUNCATE, TRIGGER, REFERENCES and MAINTAIN bypass row-level security."""
    rows = (
        await db_session.execute(
            text(_TABLE_ACL.format(grantee=_GRANTEE.format(role="authenticated")))
        )
    ).all()
    assert [r for r in rows if r[1] in {"TRUNCATE", "TRIGGER", "REFERENCES", "MAINTAIN"}] == []


async def test_public_holds_no_table_privilege(db_session: AsyncSession) -> None:
    rows = (await db_session.execute(text(_TABLE_ACL.format(grantee="a.grantee = 0")))).all()
    assert rows == []


async def test_alembic_version_is_closed_to_client_roles() -> None:
    """The migration bookkeeping table is not a client surface."""
    grants = acl.load_manifest()["tables"]["alembic_version"]
    assert grants == {"anon": [], "authenticated": [], "public": []}
