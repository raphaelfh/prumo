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

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.infrastructure.privileges import acl

pytestmark = pytest.mark.asyncio

_REGENERATE = "cd backend && uv run python -m app.infrastructure.privileges regenerate"


async def _live(db: AsyncSession) -> acl.Snapshot:
    conn = await db.connection()
    await conn.exec_driver_sql("SET LOCAL search_path = public, pg_catalog")
    return await acl.read_live(conn)


async def test_manifest_matches_the_migration_built_database(db_session: AsyncSession) -> None:
    """The gate: a new table, sequence or function without a manifest entry fails here."""
    live = await _live(db_session)
    manifest = acl.load_manifest()

    unknown = {k: sorted(set(live[k]) - set(manifest[k])) for k in acl.KINDS}
    gone = {k: sorted(set(manifest[k]) - set(live[k])) for k in acl.KINDS}
    assert not any(unknown.values()), (
        f"live objects the privilege manifest does not declare: {unknown}. "
        f"Decide their grants in the migration (REVOKE what anon/authenticated must not "
        f"hold), then regenerate: {_REGENERATE} and commit the manifest diff."
    )
    assert not any(gone.values()), (
        f"manifest names objects that do not exist: {gone}. Regenerate: {_REGENERATE}"
    )
    assert acl.plan(manifest, live) == [], (
        f"live ACLs differ from the manifest: {acl.plan(manifest, live)}. "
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
    assert acl.plan(manifest, await _live(db_session)) != []

    changes = await acl.apply(conn)

    assert {(c.action, c.identity) for c in changes} >= {
        ("REVOKE", closed_tables[0]),
        ("REVOKE", "handle_new_user()"),
        ("REVOKE", "enforce_min_one_manager()"),
        ("REVOKE", "is_project_member(uuid,uuid)"),
    }
    assert await _live(db_session) == manifest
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
    assert await _live(db_session) == manifest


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


async def test_apply_fails_when_a_grant_cannot_be_changed(db_session: AsyncSession) -> None:
    """A role that does not own the object cannot revoke what the owner granted.

    Postgres answers with a warning, not an error, when the role holds some
    privilege on the object; the apply step re-reads and refuses to report a
    convergence it did not achieve.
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
        with pytest.raises(acl.PrivilegeManifestError, match="did not converge"):
            await acl.apply(conn)
    finally:
        await conn.exec_driver_sql("RESET ROLE")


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


async def test_alembic_version_is_closed_to_client_roles() -> None:
    """The migration bookkeeping table is not a client surface."""
    grants = acl.load_manifest()["tables"]["alembic_version"]
    assert grants == {"anon": [], "authenticated": []}
