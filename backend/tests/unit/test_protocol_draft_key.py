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


@pytest.mark.parametrize(("model", "boots"), [("claude-opus-5-6", True), ("claude-typo", False)])
def test_a_worker_with_an_unknown_draft_model_does_not_boot(model: str, boots: bool) -> None:
    """What ``celery worker`` runs before it takes a task: its loader imports every task."""
    worker = subprocess.run(
        [
            sys.executable,
            "-c",
            "from app.worker.celery_app import celery_app; celery_app.loader.init_worker()",
        ],
        cwd=_APP.parent,
        env={**os.environ, "PROTOCOL_DRAFT_MODEL": model},
        capture_output=True,
        text=True,
        timeout=60,
    )

    assert (worker.returncode == 0) is boots, worker.stderr[-2_000:]
    if not boots:
        assert "PROTOCOL_DRAFT_MODEL is not in" in worker.stderr
