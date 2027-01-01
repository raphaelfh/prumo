"""Pure part of the privilege manifest: data shapes, the diff and the SQL it renders.

Nothing here touches a database, so the diff and the statements are unit-tested
directly; ``acl`` reads the live ACLs and runs what this module plans.
"""

from __future__ import annotations

from typing import Literal, NamedTuple

KINDS = ("tables", "sequences", "functions")
# Every grantee is tracked on every kind. PUBLIC is lower-case ``public`` in the
# manifest (the keyword PUBLIC in SQL); an empty list means "holds nothing".
GRANTEES = ("anon", "authenticated", "public")
_SQL_KIND = {
    "tables": "TABLE",
    "sequences": "SEQUENCE",
    "functions": "FUNCTION",
    "columns": "TABLE",
}
# Column grants, keyed ``table.column``: what a role holds on a column beyond its table. Only
# columns that hold something are listed, so an absent one is closed, not unknown.
COLUMNS = "columns"

# grantee -> sorted privileges, per object identity, per kind.
Snapshot = dict[str, dict[str, dict[str, list[str]]]]

REGENERATE = "cd backend && uv run python -m app.infrastructure.privileges regenerate"


class Live(NamedTuple):
    """What a database holds, as read by ``acl.read_live``."""

    privileges: Snapshot
    # (kind, identity) -> owner role, for objects the current role cannot alter.
    foreign_owner: dict[tuple[str, str], str]
    # Conditions the manifest cannot express (grant options).
    blockers: list[str]


class Plan(NamedTuple):
    changes: list[Change]
    blockers: list[str]


def quote_ident(name: str) -> str:
    """A SQL identifier: double quotes around it, embedded double quotes doubled."""
    return '"' + name.replace('"', '""') + '"'


class Change(NamedTuple):
    action: Literal["GRANT", "REVOKE"]
    kind: str
    identity: str
    grantee: str
    privileges: tuple[str, ...]

    def sql(self) -> str:
        grantee = "PUBLIC" if self.grantee == "public" else quote_ident(self.grantee)
        preposition = "TO" if self.action == "GRANT" else "FROM"
        if self.kind == COLUMNS:
            table, _, column = self.identity.partition(".")
            on_column = ", ".join(f"{p} ({quote_ident(column)})" for p in self.privileges)
            return (
                f"{self.action} {on_column} ON TABLE public.{quote_ident(table)} "
                f"{preposition} {grantee}"
            )
        # A function identity is ``regprocedure::text``: Postgres already quoted it.
        target = (
            f"public.{self.identity}"
            if self.kind == "functions"
            else f"public.{quote_ident(self.identity)}"
        )
        return (
            f"{self.action} {', '.join(self.privileges)} ON {_SQL_KIND[self.kind]} "
            f"{target} {preposition} {grantee}"
        )

    def __str__(self) -> str:
        grantee = "PUBLIC" if self.grantee == "public" else self.grantee
        return (
            f"{self.action} {', '.join(self.privileges)} ON "
            f"{'column' if self.kind == COLUMNS else _SQL_KIND[self.kind].lower()} {self.identity} "
            f"{'TO' if self.action == 'GRANT' else 'FROM'} {grantee}"
        )


def _column_changes(
    manifest: Snapshot, live: Live, table_revokes: list[Change]
) -> tuple[list[Change], list[Change]]:
    """Revokes and grants for the columns, planned after the tables.

    Postgres drops the column grants of a privilege with the table's own, so what a planned
    table revoke takes is counted as gone and granted again after it.
    """
    taken = {
        (c.identity, c.grantee, p)
        for c in table_revokes
        if c.kind == "tables"
        for p in c.privileges
    }
    wanted, held = manifest.get(COLUMNS, {}), live.privileges.get(COLUMNS, {})
    revokes: list[Change] = []
    grants: list[Change] = []
    for identity in sorted(set(wanted) | set(held)):
        table = identity.partition(".")[0]
        for grantee in GRANTEES:
            want = set(wanted.get(identity, {}).get(grantee, []))
            have = {
                p
                for p in held.get(identity, {}).get(grantee, [])
                if (table, grantee, p) not in taken
            }
            if have - want:
                revokes.append(
                    Change("REVOKE", COLUMNS, identity, grantee, tuple(sorted(have - want)))
                )
            if want - have:
                grants.append(
                    Change("GRANT", COLUMNS, identity, grantee, tuple(sorted(want - have)))
                )
    return revokes, grants


def plan(manifest: Snapshot, live: Live) -> Plan:
    """The changes that make ``live`` equal ``manifest`` (revokes first) and what blocks them.

    An object on only one side is a blocker: the plan never guesses what an
    undeclared object should hold and never skips a declared one. Objects on
    both sides are still planned, so ``check`` shows the full picture.
    """
    blockers = list(live.blockers)
    revokes: list[Change] = []
    grants: list[Change] = []
    for kind in KINDS:
        held = live.privileges[kind]
        unknown = sorted(set(held) - set(manifest[kind]))
        gone = sorted(set(manifest[kind]) - set(held))
        if unknown:
            blockers.append(
                f"{kind} in the database but not in the manifest: {unknown}. "
                f"Declare their grants in the migration, then regenerate: {REGENERATE}"
            )
        if gone:
            blockers.append(f"{kind} in the manifest but not in the database: {gone}")
        for identity in sorted(set(manifest[kind]) & set(held)):
            before = (len(revokes), len(grants))
            for grantee in GRANTEES:
                want = set(manifest[kind][identity].get(grantee, []))
                have = set(held[identity][grantee])
                if have - want:
                    revokes.append(
                        Change("REVOKE", kind, identity, grantee, tuple(sorted(have - want)))
                    )
                if want - have:
                    grants.append(
                        Change("GRANT", kind, identity, grantee, tuple(sorted(want - have)))
                    )
            owner = live.foreign_owner.get((kind, identity))
            if owner and (len(revokes), len(grants)) != before:
                blockers.append(
                    f"{kind[:-1]} {identity} is owned by {owner}, a role this connection "
                    f"is not a member of: run as the owner"
                )
    column_revokes, column_grants = _column_changes(manifest, live, revokes)
    for change in column_revokes + column_grants:
        owner = live.foreign_owner.get(("tables", change.identity.partition(".")[0]))
        if owner:
            blockers.append(
                f"column {change.identity} is owned by {owner}, a role this connection "
                f"is not a member of: run as the owner"
            )
    return Plan(revokes + column_revokes + grants + column_grants, blockers)
