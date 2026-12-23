"""The deployment's key for protocol drafts: only the draft path knows it (ADR 0028)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest
from pydantic import ValidationError

from app.core.config import Settings, settings
from app.llm.registry import REGISTRY, global_key_for
from app.services.llm_connection_service import provider_reads

_APP = Path(__file__).parents[2] / "app"
_NAME = "PROTOCOL_DRAFT_ANTHROPIC_API_KEY"
_KEY = "sk-drafts-only"


def test_it_is_off_unless_the_deployment_sets_it() -> None:
    assert Settings.model_fields[_NAME].default is None


def test_no_other_module_reads_it() -> None:
    readers = {
        str(path.relative_to(_APP))
        for path in _APP.rglob("*.py")
        if _NAME in path.read_text("utf-8")
    }
    assert readers == {"core/config.py", "services/protocol_draft_engine.py"}


def test_no_provider_has_it_as_its_global_key(monkeypatch: pytest.MonkeyPatch) -> None:
    for spec in REGISTRY:
        if spec.global_key_setting is not None:
            monkeypatch.setattr(settings, spec.global_key_setting, None)
    monkeypatch.setattr(settings, _NAME, _KEY)

    assert [global_key_for(spec.id) for spec in REGISTRY] == [None] * len(REGISTRY)
    assert not any(read.global_key_available for read in provider_reads())


def test_the_settings_do_not_print_it(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, _NAME, _KEY)

    assert _KEY not in repr(settings) + str(settings)


def test_the_defaults_of_a_draft() -> None:
    fields = Settings.model_fields
    assert fields["PROTOCOL_DRAFT_MODEL"].default == "claude-sonnet-5-6"
    assert fields["PROTOCOL_DRAFT_EFFORT"].default == "low"
    assert fields["PROTOCOL_DRAFT_DAILY_LIMIT"].default == 10


_LIMIT, _MODEL, _EFFORT = (
    "PROTOCOL_DRAFT_DAILY_LIMIT",
    "PROTOCOL_DRAFT_MODEL",
    "PROTOCOL_DRAFT_EFFORT",
)


@pytest.mark.parametrize("empty", ["", "  \t"])
def test_an_empty_draft_setting_is_a_setting_that_is_not_there(
    monkeypatch: pytest.MonkeyPatch, empty: str
) -> None:
    for name in (_NAME, _LIMIT, _MODEL, _EFFORT):
        monkeypatch.setenv(name, empty)

    read = Settings()  # type: ignore[call-arg]

    assert [getattr(read, name) for name in (_NAME, _LIMIT, _MODEL, _EFFORT)] == [
        None,
        10,
        "claude-sonnet-5-6",
        "low",
    ]


def test_the_spaces_around_a_draft_setting_do_not_count(monkeypatch: pytest.MonkeyPatch) -> None:
    written = {_NAME: f" {_KEY}\n", _LIMIT: " 5 ", _MODEL: " claude-opus-5 ", _EFFORT: "\thigh "}
    for name, value in written.items():
        monkeypatch.setenv(name, value)

    read = Settings()  # type: ignore[call-arg]

    assert [getattr(read, name) for name in written] == [_KEY, 5, "claude-opus-5", "high"]


@pytest.mark.parametrize("wrong", ["{{environment.X}}", "${X}", '"sk-quoted"', "sk-two keys"])
def test_a_key_that_cannot_be_one_is_refused_and_never_shown(
    monkeypatch: pytest.MonkeyPatch, wrong: str
) -> None:
    monkeypatch.setenv(_NAME, wrong)

    with pytest.raises(ValidationError) as refused:
        Settings()  # type: ignore[call-arg]

    assert _NAME in str(refused.value)
    assert wrong not in str(refused.value) + repr(refused.value)


# What a Coolify reference reads as when nothing resolves it.
_UNRESOLVED = "{{environment.X}}"
_BOOTS = {
    "web": "import app.main",
    # What ``celery worker`` runs before it takes a task: its loader imports every task.
    "worker": "from app.worker.celery_app import celery_app; celery_app.loader.init_worker()",
}


@pytest.mark.parametrize("service", _BOOTS)
@pytest.mark.parametrize(
    ("name", "value", "boots"),
    [
        (_MODEL, "", True),
        (_MODEL, "claude-typo", False),
        (_MODEL, _UNRESOLVED, False),
        (_EFFORT, "max", True),
        (_EFFORT, "lowest", False),
        (_EFFORT, _UNRESOLVED, False),
        (_LIMIT, "-97531", False),
        (_LIMIT, _UNRESOLVED, False),
        (_NAME, _UNRESOLVED, False),
    ],
)
def test_a_service_with_a_wrong_draft_setting_does_not_boot(
    service: str, name: str, value: str, boots: bool
) -> None:
    process = subprocess.run(
        [sys.executable, "-c", _BOOTS[service]],
        cwd=_APP.parent,
        env={**os.environ, name: value},
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert (process.returncode == 0) is boots, process.stderr[-2_000:]
    if not boots:
        assert name in process.stderr
        assert value not in process.stderr
