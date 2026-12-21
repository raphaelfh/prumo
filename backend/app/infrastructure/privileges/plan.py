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
_SQL_KIND = {"tables": "TABLE", "sequences": "SEQUENCE", "functions": "FUNCTION"}

# grantee -> sorted privileges, per object identity, per kind.
Snapshot = dict[str, dict[str, dict[str, list[str]]]]

REGENERATE = "cd backend && uv run python -m app.infrastructure.privileges regenerate"


class Live(NamedTuple):
    """What a database holds, as read by ``acl.read_live``."""

    privileges: Snapshot
    # (kind, identity) -> owner role, for objects the current role cannot alter.
    foreign_owner: dict[tuple[str, str], str]
    # Conditions the manifest cannot express (column ACLs, grant options).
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
        # A function identity is ``regprocedure::text``: Postgres already quoted it.
        target = (
            f"public.{self.identity}"
            if self.kind == "functions"
            else f"public.{quote_ident(self.identity)}"
        )
        grantee = "PUBLIC" if self.grantee == "public" else quote_ident(self.grantee)
        preposition = "TO" if self.action == "GRANT" else "FROM"
        return (
            f"{self.action} {', '.join(self.privileges)} ON {_SQL_KIND[self.kind]} "
            f"{target} {preposition} {grantee}"
        )

    def __str__(self) -> str:
        grantee = "PUBLIC" if self.grantee == "public" else self.grantee
        return (
            f"{self.action} {', '.join(self.privileges)} ON "
            f"{_SQL_KIND[self.kind].lower()} {self.identity} "
            f"{'TO' if self.action == 'GRANT' else 'FROM'} {grantee}"
        )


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
    return Plan(revokes + grants, blockers)
