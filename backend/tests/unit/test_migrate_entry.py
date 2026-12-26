"""``python -m app.migrate``: the web boot's upgrade, tried again only when a lock was in its way."""

from __future__ import annotations

import re
from collections.abc import Callable
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import pytest
import structlog
from sqlalchemy.exc import DBAPIError

from app import migrate

REPO_ROOT = Path(__file__).resolve().parents[3]
ADDRESS = "postgresql+asyncpg://owner:pa%ss@db.example:5432/postgres"


def _db_error(sqlstate: str) -> DBAPIError:
    orig = Exception("the driver's message")
    orig.sqlstate = sqlstate  # type: ignore[attr-defined]
    return DBAPIError("UPDATE t SET x = :x", {"x": "typed by a person"}, orig)


Run = Callable[..., tuple[int, MagicMock, list[float], list[Any]]]


@pytest.fixture
def run(monkeypatch: pytest.MonkeyPatch) -> Run:
    """The entry over an upgrade with these outcomes: code, upgrade, waits, log."""

    def call(*outcomes: Exception | None) -> tuple[int, MagicMock, list[float], list[Any]]:
        upgrade = MagicMock(side_effect=outcomes)
        monkeypatch.setattr(migrate.command, "upgrade", upgrade)
        waits: list[float] = []
        with structlog.testing.capture_logs() as logs:
            code = migrate.main(sleep=waits.append)
        return code, upgrade, waits, logs

    return call


def test_an_upgrade_that_works_is_run_once(run: Run) -> None:
    code, upgrade, waits, _ = run(None)
    assert (code, waits) == (0, [])
    upgrade.assert_called_once()
    assert upgrade.call_args.args[1] == "head"


@pytest.mark.parametrize("sqlstate", ["55P03", "40P01"], ids=["lock-timeout", "deadlock"])
def test_a_lock_in_the_way_is_waited_for(run: Run, sqlstate: str) -> None:
    code, upgrade, waits, logs = run(_db_error(sqlstate), None)
    assert (code, upgrade.call_count, len(waits)) == (0, 2, 1)
    assert (logs[0]["event"], logs[0]["attempt"], logs[0]["sqlstate"]) == (
        "migration_lock_busy",
        1,
        sqlstate,
    )


def test_it_gives_up_after_six_attempts_in_about_five_minutes(run: Run) -> None:
    code, upgrade, waits, logs = run(*[_db_error("55P03")] * 7)
    assert (code, upgrade.call_count, len(waits)) == (1, 6, 5)
    lock_waits = 6 * 10
    assert 280 <= sum(waits) + lock_waits <= 330
    assert [line["attempt"] for line in logs] == [1, 2, 3, 4, 5, 6]
    assert logs[-1]["event"] == "migration_gave_up"


@pytest.mark.parametrize(
    "error",
    [_db_error("42703"), _db_error("57014"), RuntimeError("a bug in a migration")],
    ids=["undefined-column", "statement-timeout", "not-the-database"],
)
def test_any_other_error_fails_at_once(run: Run, error: Exception) -> None:
    code, upgrade, waits, _ = run(error)
    assert (code, upgrade.call_count, waits) == (1, 1, [])


@pytest.mark.parametrize(
    "error",
    [_db_error("23505"), _db_error("55P03"), ValueError(f"invalid interpolation in '{ADDRESS}'")],
    ids=["other-sql-error", "lock", "address-in-the-message"],
)
def test_no_parameter_and_no_password_is_ever_shown(
    run: Run, capsys: pytest.CaptureFixture[str], error: Exception
) -> None:
    _, _, _, logs = run(*[error] * 6)
    shown = "".join(capsys.readouterr()) + str(logs)
    assert "typed by a person" not in shown
    assert "pa%ss" not in shown
    assert type(error).__name__ in shown or "55P03" in shown


def test_a_chained_error_hides_its_parameters_too(
    run: Run, capsys: pytest.CaptureFixture[str]
) -> None:
    error = RuntimeError("wrapped by the migration")
    error.__cause__ = _db_error("23505")
    code, _, _, _ = run(error)
    shown = capsys.readouterr().err
    assert code == 1
    assert "UPDATE t SET x" in shown
    assert "typed by a person" not in shown


BOOT = (
    "python -m app.migrate && python -m app.infrastructure.privileges apply"
    " && python -m app.seed && gunicorn"
)


@pytest.mark.parametrize(
    "path",
    ["backend/Dockerfile", "docs/reference/deployment.md", "docs/how-to/seed-database.md"],
)
def test_every_copy_of_the_boot_command_has_the_same_order(path: str) -> None:
    commands = re.findall(r".*&& gunicorn.*", (REPO_ROOT / path).read_text())
    assert commands
    assert all(BOOT in line for line in commands)
