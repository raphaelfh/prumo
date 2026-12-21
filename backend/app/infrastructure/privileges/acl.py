"""Read, compare and repair the ACLs of schema ``public`` against the manifest.

Why this exists: ``pg_restore --no-owner --no-privileges`` drops every ACL, and
Supabase's default privileges then re-grant everything to ``anon`` and
``authenticated``, silently undoing every REVOKE a migration ever made. The
manifest names the intended grants; ``apply`` converges a database to it.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Literal, NamedTuple

from sqlalchemy.ext.asyncio import AsyncConnection

KINDS = ("tables", "sequences", "functions")
GRANTEES = {
    "tables": ("anon", "authenticated"),
    "sequences": ("anon", "authenticated"),
    "functions": ("anon", "authenticated", "public"),
}
_SQL_KIND = {"tables": "TABLE", "sequences": "SEQUENCE", "functions": "FUNCTION"}

# grantee -> sorted privileges, per object identity, per kind.
Snapshot = dict[str, dict[str, dict[str, list[str]]]]

REGENERATE = "cd backend && uv run python -m app.infrastructure.privileges regenerate"

_NOT_EXTENSION = (
    "NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = '{catalog}'::regclass "
    "AND d.objid = {alias}.oid AND d.deptype = 'e')"
)
# acldefault() stands in for a NULL ACL (an untouched object keeps the built-in
# default, which for a function includes EXECUTE for PUBLIC).
_LIVE_SQL = {
    "tables": (
        "SELECT c.relname AS identity, a.grantee, a.privilege_type "
        "FROM pg_class c "
        "LEFT JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a ON true "
        "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r','p','v','m','f') "
        "AND " + _NOT_EXTENSION.format(catalog="pg_class", alias="c")
    ),
    "sequences": (
        "SELECT c.relname, a.grantee, a.privilege_type FROM pg_class c "
        "LEFT JOIN LATERAL aclexplode(COALESCE(c.relacl, acldefault('s', c.relowner))) a ON true "
        "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' "
        "AND " + _NOT_EXTENSION.format(catalog="pg_class", alias="c")
    ),
    "functions": (
        "SELECT p.oid::regprocedure::text, a.grantee, a.privilege_type "
        "FROM pg_proc p "
        "LEFT JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a ON true "
        "WHERE p.pronamespace = 'public'::regnamespace "
        "AND " + _NOT_EXTENSION.format(catalog="pg_proc", alias="p")
    ),
}


class PrivilegeManifestError(Exception):
    """The live schema and the manifest disagree in a way apply must not paper over."""


class Change(NamedTuple):
    action: Literal["GRANT", "REVOKE"]
    kind: str
    identity: str
    grantee: str
    privileges: tuple[str, ...]

    def sql(self) -> str:
        target = f'public."{self.identity}"' if self.kind != "functions" else self.identity
        grantee = "PUBLIC" if self.grantee == "public" else f'"{self.grantee}"'
        preposition = "TO" if self.action == "GRANT" else "FROM"
        return (
            f"{self.action} {', '.join(self.privileges)} ON {_SQL_KIND[self.kind]} "
            f"{target} {preposition} {grantee}"
        )

    def __str__(self) -> str:
        return (
            f"{self.action} {', '.join(self.privileges)} ON "
            f"{_SQL_KIND[self.kind].lower()} {self.identity} "
            f"{'TO' if self.action == 'GRANT' else 'FROM'} {self.grantee}"
        )


def manifest_path() -> Path:
    return Path(__file__).with_name("manifest.json")


def load_manifest() -> Snapshot:
    raw = manifest_path().read_text(encoding="utf-8")
    manifest: Snapshot = json.loads(raw)
    return manifest


def dump_manifest(snapshot: Snapshot) -> str:
    """Deterministic text: sorted keys, two-space indent, trailing newline."""
    return json.dumps(snapshot, indent=2, sort_keys=True) + "\n"


async def read_live(conn: AsyncConnection) -> Snapshot:
    """The current ACLs of anon, authenticated and PUBLIC on every non-extension object.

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
    snapshot: Snapshot = {}
    for kind in KINDS:
        objects: dict[str, dict[str, set[str]]] = {}
        for identity, grantee, privilege in await conn.exec_driver_sql(_LIVE_SQL[kind]):
            held = objects.setdefault(identity, {g: set() for g in GRANTEES[kind]})
            name = roles.get(grantee)
            if name in held:
                held[name].add(privilege)
        snapshot[kind] = {
            identity: {g: sorted(p) for g, p in held.items()}
            for identity, held in sorted(objects.items())
        }
    return snapshot


def plan(manifest: Snapshot, live: Snapshot) -> list[Change]:
    """Changes that make ``live`` equal ``manifest``; revokes first.

    Raises when an object exists on only one side: apply never guesses what an
    undeclared object should hold, and never skips a declared one.
    """
    problems = []
    for kind in KINDS:
        unknown = sorted(set(live[kind]) - set(manifest[kind]))
        gone = sorted(set(manifest[kind]) - set(live[kind]))
        if unknown:
            problems.append(f"{kind} in the database but not in the manifest: {unknown}")
        if gone:
            problems.append(f"{kind} in the manifest but not in the database: {gone}")
    if problems:
        raise PrivilegeManifestError(
            "privilege manifest and database disagree:\n  "
            + "\n  ".join(problems)
            + f"\nDeclare the grants in the migration, then regenerate: {REGENERATE}"
        )
    revokes: list[Change] = []
    grants: list[Change] = []
    for kind in KINDS:
        for identity, wanted in manifest[kind].items():
            for grantee in GRANTEES[kind]:
                want, have = set(wanted.get(grantee, [])), set(live[kind][identity][grantee])
                if have - want:
                    revokes.append(
                        Change("REVOKE", kind, identity, grantee, tuple(sorted(have - want)))
                    )
                if want - have:
                    grants.append(
                        Change("GRANT", kind, identity, grantee, tuple(sorted(want - have)))
                    )
    return revokes + grants


async def apply(conn: AsyncConnection) -> list[Change]:
    """Make the live ACLs equal the manifest, on ``conn``'s transaction.

    Postgres turns a REVOKE on an object the role may not alter into a warning,
    so the result is re-read: anything left over fails the run instead of
    reporting a convergence that did not happen.
    """
    await conn.exec_driver_sql("SET LOCAL search_path = public, pg_catalog")
    manifest = load_manifest()
    changes = plan(manifest, await read_live(conn))
    for change in changes:
        await conn.exec_driver_sql(change.sql())
    leftover = plan(manifest, await read_live(conn))
    if leftover:
        raise PrivilegeManifestError(
            "privileges did not converge (run as the role that owns these objects): "
            + "; ".join(str(c) for c in leftover)
        )
    return changes
