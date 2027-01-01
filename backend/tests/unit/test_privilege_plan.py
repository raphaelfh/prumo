"""The pure half of the privilege manifest: the diff and the SQL it renders (no database)."""

from __future__ import annotations

from collections.abc import Iterator
from typing import TYPE_CHECKING, cast

from app.infrastructure.privileges import acl
from app.infrastructure.privileges.plan import (
    REGENERATE,
    Change,
    Live,
    Snapshot,
    plan,
    quote_ident,
)

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncConnection

_EMPTY = {"anon": [], "authenticated": [], "public": []}


def _snapshot(**kinds: dict[str, dict[str, list[str]]]) -> Snapshot:
    return {"tables": {}, "sequences": {}, "functions": {}, "columns": {}, **kinds}


def _grants(**held: list[str]) -> dict[str, list[str]]:
    return {**_EMPTY, **held}


def test_quote_ident_wraps_and_escapes_embedded_double_quotes() -> None:
    assert quote_ident("articles") == '"articles"'
    assert quote_ident('we"ird') == '"we""ird"'
    assert quote_ident('"') == '""""'
    assert quote_ident("with space; DROP TABLE x") == '"with space; DROP TABLE x"'


def test_table_statements() -> None:
    assert (
        Change("REVOKE", "tables", "articles", "anon", ("DELETE", "SELECT")).sql()
        == 'REVOKE DELETE, SELECT ON TABLE public."articles" FROM "anon"'
    )
    assert (
        Change("GRANT", "tables", 'we"ird', "authenticated", ("SELECT",)).sql()
        == 'GRANT SELECT ON TABLE public."we""ird" TO "authenticated"'
    )


def test_sequence_statement() -> None:
    assert (
        Change("REVOKE", "sequences", "articles_id_seq", "anon", ("USAGE",)).sql()
        == 'REVOKE USAGE ON SEQUENCE public."articles_id_seq" FROM "anon"'
    )


def test_function_statements_keep_the_overload_signature_unquoted() -> None:
    assert (
        Change("GRANT", "functions", "is_member(uuid,uuid)", "authenticated", ("EXECUTE",)).sql()
        == 'GRANT EXECUTE ON FUNCTION public.is_member(uuid,uuid) TO "authenticated"'
    )
    # Two overloads of one name are two identities, each rendered as written.
    assert (
        Change("REVOKE", "functions", "f(text)", "anon", ("EXECUTE",))
        .sql()
        .endswith('public.f(text) FROM "anon"')
    )
    assert (
        Change("REVOKE", "functions", "f(integer,text)", "anon", ("EXECUTE",))
        .sql()
        .endswith('public.f(integer,text) FROM "anon"')
    )


def test_public_is_a_keyword_not_a_quoted_role() -> None:
    assert (
        Change("REVOKE", "functions", "f()", "public", ("EXECUTE",)).sql()
        == "REVOKE EXECUTE ON FUNCTION public.f() FROM PUBLIC"
    )
    assert (
        Change("REVOKE", "tables", "t", "public", ("SELECT",)).sql()
        == 'REVOKE SELECT ON TABLE public."t" FROM PUBLIC'
    )
    assert str(Change("REVOKE", "tables", "t", "public", ("SELECT",))) == (
        "REVOKE SELECT ON table t FROM PUBLIC"
    )


def test_column_statements_name_the_column_per_privilege() -> None:
    assert (
        Change("GRANT", "columns", "profiles.full_name", "authenticated", ("UPDATE",)).sql()
        == 'GRANT UPDATE ("full_name") ON TABLE public."profiles" TO "authenticated"'
    )
    assert (
        Change("REVOKE", "columns", "articles.title", "anon", ("INSERT", "UPDATE")).sql()
        == 'REVOKE INSERT ("title"), UPDATE ("title") ON TABLE public."articles" FROM "anon"'
    )
    assert (
        str(Change("GRANT", "columns", "profiles.full_name", "authenticated", ("UPDATE",)))
        == "GRANT UPDATE ON column profiles.full_name TO authenticated"
    )


def test_plan_revokes_an_undeclared_column_and_grants_a_declared_one() -> None:
    manifest = _snapshot(
        tables={"t": _grants()}, columns={"t.open": _grants(authenticated=["UPDATE"])}
    )
    live = _snapshot(
        tables={"t": _grants()}, columns={"t.closed": _grants(authenticated=["UPDATE"])}
    )
    result = plan(manifest, Live(live, {}, []))
    assert [(c.action, c.kind, c.identity) for c in result.changes] == [
        ("REVOKE", "columns", "t.closed"),
        ("GRANT", "columns", "t.open"),
    ]
    assert result.blockers == []


def test_a_table_revoke_also_takes_its_column_grants_so_they_are_granted_again() -> None:
    columns = {"t.open": _grants(authenticated=["UPDATE"])}
    manifest = _snapshot(tables={"t": _grants(authenticated=["SELECT"])}, columns=columns)
    live = _snapshot(tables={"t": _grants(authenticated=["SELECT", "UPDATE"])}, columns=columns)
    result = plan(manifest, Live(live, {}, []))
    assert [(c.action, c.kind, c.privileges) for c in result.changes] == [
        ("REVOKE", "tables", ("UPDATE",)),
        ("GRANT", "columns", ("UPDATE",)),
    ]


def test_a_column_of_a_table_with_a_foreign_owner_blocks() -> None:
    manifest = _snapshot(tables={"t": _grants()})
    live = _snapshot(tables={"t": _grants()}, columns={"t.c": _grants(anon=["SELECT"])})
    result = plan(manifest, Live(live, {("tables", "t"): "supabase_admin"}, []))
    assert result.blockers == [
        "column t.c is owned by supabase_admin, a role this connection is not a member of: "
        "run as the owner"
    ]


def test_plan_is_empty_when_live_equals_the_manifest() -> None:
    manifest = _snapshot(tables={"t": _grants(authenticated=["SELECT"])})
    result = plan(manifest, Live(manifest, {}, []))
    assert result.changes == [] and result.blockers == []


def test_plan_revokes_before_it_grants_and_sorts_privileges() -> None:
    manifest = _snapshot(
        tables={"t": _grants(authenticated=["SELECT"])},
        functions={"f()": _grants(authenticated=["EXECUTE"])},
    )
    live = _snapshot(
        tables={"t": _grants(anon=["UPDATE", "SELECT"], public=["SELECT"])},
        functions={"f()": _grants(public=["EXECUTE"])},
    )
    result = plan(manifest, Live(live, {}, []))
    assert [(c.action, c.kind, c.identity, c.grantee, c.privileges) for c in result.changes] == [
        ("REVOKE", "tables", "t", "anon", ("SELECT", "UPDATE")),
        ("REVOKE", "tables", "t", "public", ("SELECT",)),
        ("REVOKE", "functions", "f()", "public", ("EXECUTE",)),
        ("GRANT", "tables", "t", "authenticated", ("SELECT",)),
        ("GRANT", "functions", "f()", "authenticated", ("EXECUTE",)),
    ]
    assert result.blockers == []


def test_plan_blocks_on_unknown_and_missing_objects_but_still_plans_the_rest() -> None:
    manifest = _snapshot(tables={"kept": _grants(), "gone": _grants()})
    live = _snapshot(tables={"kept": _grants(anon=["SELECT"]), "new": _grants()})
    result = plan(manifest, Live(live, {}, []))
    assert [c.identity for c in result.changes] == ["kept"]
    assert len(result.blockers) == 2
    assert "not in the manifest: ['new']" in result.blockers[0]
    assert REGENERATE in result.blockers[0]
    assert "not in the database: ['gone']" in result.blockers[1]


def test_plan_blocks_when_an_object_needing_a_change_has_a_foreign_owner() -> None:
    manifest = _snapshot(tables={"mine": _grants(), "theirs": _grants(), "fine": _grants()})
    live = _snapshot(
        tables={
            "mine": _grants(),
            "theirs": _grants(anon=["SELECT"]),
            "fine": _grants(),
        }
    )
    foreign = {("tables", "theirs"): "supabase_admin", ("tables", "fine"): "supabase_admin"}
    result = plan(manifest, Live(live, foreign, []))
    # Only the object that needs a change is blocked; an untouched foreign one is not.
    assert result.blockers == [
        "table theirs is owned by supabase_admin, a role this connection is not a member of: "
        "run as the owner"
    ]


def test_plan_carries_the_blockers_found_while_reading() -> None:
    manifest = _snapshot(tables={"t": _grants()})
    result = plan(manifest, Live(manifest, {}, ["column ACL on t.c (anon=SELECT)"]))
    assert result.blockers == ["column ACL on t.c (anon=SELECT)"]


class _Result:
    def __init__(self, rows: list[tuple[object, ...]]) -> None:
        self._rows = rows

    def scalar_one(self) -> object:
        return self._rows[0][0]

    def __iter__(self) -> Iterator[tuple[object, ...]]:
        return iter(self._rows)


class _FakeConn:
    def __init__(self, version: str, roles: list[str]) -> None:
        self._version, self._roles = version, roles

    async def exec_driver_sql(self, sql: str) -> _Result:
        if sql == "SHOW server_version_num":
            return _Result([(self._version,)])
        return _Result([(role,) for role in self._roles])


async def _environment(version: str, roles: list[str]) -> str | None:
    try:
        await acl.require_environment(cast("AsyncConnection", _FakeConn(version, roles)))
    except acl.PrivilegeManifestError as exc:
        return str(exc)
    return None


async def test_environment_accepts_postgres_17_with_both_roles() -> None:
    assert await _environment("170002", ["anon", "authenticated"]) is None


async def test_environment_names_the_missing_role_in_one_line() -> None:
    message = await _environment("170002", ["authenticated"])
    assert message == "role anon does not exist"
    assert await _environment("170002", ["anon"]) == "role authenticated does not exist"


async def test_environment_refuses_postgres_older_than_17() -> None:
    message = await _environment("160004", ["anon", "authenticated"])
    assert message is not None and "\n" not in message
    assert "MAINTAIN" in message and "17" in message
