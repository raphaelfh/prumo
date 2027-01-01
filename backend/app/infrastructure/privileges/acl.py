"""Read, compare and repair the ACLs of schema ``public`` against the manifest.

Why this exists: ``pg_restore --no-owner --no-privileges`` drops every ACL, and
Supabase's default privileges then re-grant everything to ``anon`` and
``authenticated``, silently undoing every REVOKE a migration ever made. The
manifest names the intended grants; ``apply`` converges a database to it and
``check`` reports what it would do without touching anything.
"""

from __future__ import annotations

import json
from pathlib import Path

from sqlalchemy.ext.asyncio import AsyncConnection

from app.infrastructure.privileges.plan import (
    COLUMNS,
    GRANTEES,
    KINDS,
    Change,
    Live,
    Plan,
    Snapshot,
    plan,
)

MIN_SERVER_VERSION = 170000  # the manifest names MAINTAIN, new in PostgreSQL 17
_ROLES = ("anon", "authenticated")

_NOT_EXTENSION = (
    "NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '{catalog}'::regclass "
    "AND d.objid = {alias}.oid AND d.deptype = 'e')"
)
_RELATIONS = "c.relnamespace = 'public'::regnamespace AND c.relkind {kinds}"
# acldefault() stands in for a NULL ACL (an untouched object keeps the built-in
# default, which for a function includes EXECUTE for PUBLIC). Columns:
# identity, grantee oid, privilege, grantable, owner name, owner is ours.
_LIVE_SQL = {
    "tables": (
        "SELECT c.relname, a.grantee, a.privilege_type, a.is_grantable, "
        "pg_get_userbyid(c.relowner), pg_has_role(c.relowner, 'USAGE') "
        "FROM pg_class c "
        "LEFT JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a ON true "
        "WHERE "
        + _RELATIONS.format(kinds="IN ('r','p','v','m','f')")
        + " AND "
        + _NOT_EXTENSION.format(catalog="pg_class", alias="c")
    ),
    "sequences": (
        "SELECT c.relname, a.grantee, a.privilege_type, a.is_grantable, "
        "pg_get_userbyid(c.relowner), pg_has_role(c.relowner, 'USAGE') "
        "FROM pg_class c "
        "LEFT JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('s', c.relowner))) a ON true "
        "WHERE "
        + _RELATIONS.format(kinds="= 'S'")
        + " AND "
        + _NOT_EXTENSION.format(catalog="pg_class", alias="c")
    ),
    "functions": (
        "SELECT p.oid::regprocedure::text, a.grantee, a.privilege_type, a.is_grantable, "
        "pg_get_userbyid(p.proowner), pg_has_role(p.proowner, 'USAGE') "
        "FROM pg_proc p "
        "LEFT JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a ON true "
        "WHERE p.pronamespace = 'public'::regnamespace AND "
        + _NOT_EXTENSION.format(catalog="pg_proc", alias="p")
    ),
}
# One row per (table, column, grantee oid, privilege, grantable) of a column-level ACL.
_COLUMN_ACL_SQL = (
    "SELECT c.relname, a.attname, x.grantee, x.privilege_type, x.is_grantable "
    "FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid "
    "CROSS JOIN LATERAL aclexplode(a.attacl) x "
    "WHERE "
    + _RELATIONS.format(kinds="IN ('r','p','v','m','f')")
    + " AND a.attnum > 0 AND NOT a.attisdropped AND a.attacl IS NOT NULL AND "
    + _NOT_EXTENSION.format(catalog="pg_class", alias="c")
    + " ORDER BY 1, 2, 3, 4"
)


class PrivilegeManifestError(Exception):
    """The environment, the live schema or the manifest block a safe apply."""


def manifest_path() -> Path:
    return Path(__file__).with_name("manifest.json")


def load_manifest() -> Snapshot:
    raw = manifest_path().read_text(encoding="utf-8")
    manifest: Snapshot = json.loads(raw)
    return manifest


def dump_manifest(snapshot: Snapshot) -> str:
    """Deterministic text: sorted keys, two-space indent, trailing newline."""
    return json.dumps(snapshot, indent=2, sort_keys=True) + "\n"


async def require_environment(conn: AsyncConnection) -> None:
    """One-line failures for what the manifest presupposes: PostgreSQL 17 and the two roles."""
    version = int((await conn.exec_driver_sql("SHOW server_version_num")).scalar_one())
    if version < MIN_SERVER_VERSION:
        raise PrivilegeManifestError(
            f"PostgreSQL 17 or newer is required (the manifest uses MAINTAIN); "
            f"the server is {version // 10000}"
        )
    present = {
        row[0]
        for row in await conn.exec_driver_sql(
            "SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')"
        )
    }
    for role in _ROLES:
        if role not in present:
            raise PrivilegeManifestError(f"role {role} does not exist")


async def read_live(conn: AsyncConnection) -> Live:
    """The ACLs of anon, authenticated and PUBLIC on every non-extension object.

    Call under ``search_path = public, pg_catalog`` so function identities are
    the unqualified ``name(argtypes)`` the manifest uses.
    """
    roles = {
        row.oid: row.rolname
        for row in await conn.exec_driver_sql(
            "SELECT oid, rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated')"
        )
    }
    roles[0] = "public"
    privileges: Snapshot = {}
    foreign_owner: dict[tuple[str, str], str] = {}
    blockers: list[str] = []
    for kind in KINDS:
        objects: dict[str, dict[str, set[str]]] = {}
        for identity, grantee, privilege, grantable, owner, ours in await conn.exec_driver_sql(
            _LIVE_SQL[kind]
        ):
            held = objects.setdefault(identity, {g: set() for g in GRANTEES})
            if not ours:
                foreign_owner[(kind, identity)] = owner
            name = roles.get(grantee)
            if name in held:
                held[name].add(privilege)
                if grantable:
                    blockers.append(
                        f"{name} holds {privilege} WITH GRANT OPTION on "
                        f"{kind[:-1]} {identity}: revoke it with REVOKE GRANT OPTION FOR"
                    )
        privileges[kind] = {
            identity: {g: sorted(p) for g, p in held.items()}
            for identity, held in sorted(objects.items())
        }
    columns: dict[str, dict[str, set[str]]] = {}
    for table, column, grantee, privilege, grantable in await conn.exec_driver_sql(_COLUMN_ACL_SQL):
        name = roles.get(grantee)
        if name is None:
            continue
        identity = f"{table}.{column}"
        columns.setdefault(identity, {g: set() for g in GRANTEES})[name].add(privilege)
        if grantable:
            blockers.append(
                f"{name} holds {privilege} WITH GRANT OPTION on "
                f"column {identity}: revoke it with REVOKE GRANT OPTION FOR"
            )
    privileges[COLUMNS] = {
        identity: {g: sorted(p) for g, p in held.items()}
        for identity, held in sorted(columns.items())
    }
    return Live(privileges, foreign_owner, blockers)


async def inspect(conn: AsyncConnection) -> Plan:
    """Read the database and plan the convergence; writes nothing."""
    await require_environment(conn)
    await conn.exec_driver_sql("SET LOCAL search_path = public, pg_catalog")
    return plan(load_manifest(), await read_live(conn))


async def check(conn: AsyncConnection) -> Plan:
    """``inspect`` in a read-only transaction, so it is safe against production."""
    await conn.exec_driver_sql("SET TRANSACTION READ ONLY")
    return await inspect(conn)


def _refuse(blockers: list[str]) -> PrivilegeManifestError:
    return PrivilegeManifestError("cannot apply:\n  " + "\n  ".join(blockers))


async def apply(conn: AsyncConnection) -> list[Change]:
    """Make the live ACLs equal the manifest, on ``conn``'s transaction.

    Postgres turns a REVOKE on an object the role may not alter into a warning,
    so the result is re-read: anything left over fails the run instead of
    reporting a convergence that did not happen.
    """
    planned = await inspect(conn)
    if planned.blockers:
        raise _refuse(planned.blockers)
    for change in planned.changes:
        await conn.exec_driver_sql(change.sql())
    leftover = await inspect(conn)
    if leftover.changes or leftover.blockers:
        raise PrivilegeManifestError(
            "privileges did not converge (run as the role that owns these objects): "
            + "; ".join([*map(str, leftover.changes), *leftover.blockers])
        )
    return planned.changes
