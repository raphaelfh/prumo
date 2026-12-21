"""The ``python -m app.infrastructure.privileges`` entry point, without a database.

The exit code is the contract: a deploy boots only when ``apply`` returns 0, and
``check`` returns 1 whenever the database is not converged. The engine and the
ACL layer are replaced so each branch is driven directly.
"""

from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import pytest

from app.core.config import _to_asyncpg_url
from app.infrastructure.privileges import __main__ as cli
from app.infrastructure.privileges import acl
from app.infrastructure.privileges.plan import Change, Live, Plan

_REVOKE = Change("REVOKE", "tables", "articles", "anon", ("SELECT",))


class _Conn:
    def __init__(self) -> None:
        self.statements: list[str] = []

    async def exec_driver_sql(self, statement: str) -> None:
        self.statements.append(statement)


class _Engine:
    def __init__(self) -> None:
        self.conn = _Conn()
        self.disposed = False

    @asynccontextmanager
    async def begin(self) -> AsyncIterator[_Conn]:
        yield self.conn

    async def dispose(self) -> None:
        self.disposed = True


@pytest.fixture(autouse=True)
def engine(monkeypatch: pytest.MonkeyPatch) -> _Engine:
    fake = _Engine()
    monkeypatch.setattr(cli, "create_async_engine", lambda *_a, **_k: fake)
    return fake


def _main(monkeypatch: pytest.MonkeyPatch, command: str) -> int:
    monkeypatch.setattr("sys.argv", ["privileges", command])
    return cli.main()


def _returning(value: Any) -> Any:
    async def call(_conn: Any) -> Any:
        return value

    return call


def test_apply_prints_each_change_and_exits_zero(
    monkeypatch: pytest.MonkeyPatch, engine: _Engine, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(acl, "apply", _returning([_REVOKE]))

    assert _main(monkeypatch, "apply") == 0

    out = capsys.readouterr().out
    assert "privileges: 1 change(s)" in out
    assert str(_REVOKE) in out
    assert engine.disposed


def test_apply_reports_no_changes(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(acl, "apply", _returning([]))

    assert _main(monkeypatch, "apply") == 0
    assert capsys.readouterr().out.strip() == "privileges: no changes"


def test_a_refused_apply_exits_one_with_one_line_and_no_traceback(
    monkeypatch: pytest.MonkeyPatch, engine: _Engine, capsys: pytest.CaptureFixture[str]
) -> None:
    async def refuse(_conn: Any) -> list[Change]:
        raise acl.PrivilegeManifestError("role anon does not exist")

    monkeypatch.setattr(acl, "apply", refuse)

    assert _main(monkeypatch, "apply") == 1

    captured = capsys.readouterr()
    assert captured.err.strip() == "privileges: role anon does not exist"
    assert engine.disposed


def test_check_exits_zero_only_when_converged(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(acl, "check", _returning(Plan([], [])))

    assert _main(monkeypatch, "check") == 0
    assert capsys.readouterr().out.strip() == "privileges: no changes"


def test_check_lists_changes_and_blockers_and_exits_one(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(acl, "check", _returning(Plan([_REVOKE], ["column ACL on articles"])))

    assert _main(monkeypatch, "check") == 1

    captured = capsys.readouterr()
    assert "privileges: 1 change(s) would be made" in captured.out
    assert str(_REVOKE) in captured.out
    assert "privileges: BLOCKED: column ACL on articles" in captured.err


def test_check_with_only_a_blocker_exits_one(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr(acl, "check", _returning(Plan([], ["unknown table x"])))

    assert _main(monkeypatch, "check") == 1
    assert "no changes" not in capsys.readouterr().out


def test_regenerate_writes_the_live_privileges_as_the_manifest(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    snapshot = {"tables": {"articles": {"anon": [], "authenticated": ["SELECT"], "public": []}}}
    target = tmp_path / "manifest.json"
    monkeypatch.setattr(acl, "require_environment", _returning(None))
    monkeypatch.setattr(acl, "read_live", _returning(Live(snapshot, {}, [])))
    monkeypatch.setattr(acl, "manifest_path", lambda: target)

    assert _main(monkeypatch, "regenerate") == 0

    assert target.read_text(encoding="utf-8") == acl.dump_manifest(snapshot)
    assert f"wrote {target}" in capsys.readouterr().out


def test_regenerate_refuses_a_database_the_manifest_cannot_express(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
) -> None:
    target = tmp_path / "manifest.json"
    monkeypatch.setattr(acl, "require_environment", _returning(None))
    monkeypatch.setattr(acl, "read_live", _returning(Live({}, {}, ["column ACL on articles"])))
    monkeypatch.setattr(acl, "manifest_path", lambda: target)

    assert _main(monkeypatch, "regenerate") == 1

    assert not target.exists()
    assert "cannot regenerate" in capsys.readouterr().err


def test_an_unknown_command_is_a_usage_error(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(SystemExit) as raised:
        _main(monkeypatch, "drop-everything")
    assert raised.value.code == 2


def test_the_migration_url_renames_sslmode_for_asyncpg() -> None:
    url = _to_asyncpg_url("postgresql://u:p@db.example.test:5432/postgres?sslmode=require")
    assert url == "postgresql+asyncpg://u:p@db.example.test:5432/postgres?ssl=require"


def test_the_checked_in_manifest_round_trips_through_dump() -> None:
    assert acl.dump_manifest(acl.load_manifest()) == acl.manifest_path().read_text(encoding="utf-8")
