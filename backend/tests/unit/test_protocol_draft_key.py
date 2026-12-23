"""The deployment's key for protocol drafts: only the draft path knows it (ADR 0028)."""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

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


_BOOTS = {
    "web": "import app.main",
    # What ``celery worker`` runs before it takes a task: its loader imports every task.
    "worker": "from app.worker.celery_app import celery_app; celery_app.loader.init_worker()",
}


@pytest.mark.parametrize("service", _BOOTS)
@pytest.mark.parametrize(
    ("name", "value", "boots"),
    [
        ("PROTOCOL_DRAFT_MODEL", "claude-sonnet-5-6", True),
        ("PROTOCOL_DRAFT_MODEL", "claude-typo", False),
        ("PROTOCOL_DRAFT_EFFORT", "max", True),
        ("PROTOCOL_DRAFT_EFFORT", "lowest", False),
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
