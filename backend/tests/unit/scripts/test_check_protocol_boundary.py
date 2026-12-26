"""The tree reads the protocol columns only where the check says it may."""

from __future__ import annotations

import importlib.util
import subprocess
import sys
from pathlib import Path
from types import ModuleType

from app.services.protocol_fields import SNAPSHOT_COLUMNS

REPO_ROOT = Path(__file__).resolve().parents[4]
FITNESS = REPO_ROOT / "scripts" / "fitness"
SCRIPT = FITNESS / "check_protocol_boundary.py"
_SERVICES = "backend/app/services"

#: The list on the day the check was added. It only shrinks.
_AT_THE_START = {
    f"{_SERVICES}/project_read_service.py:getattr",
    f"{_SERVICES}/project_read_service.py:protocol_revision",
    f"{_SERVICES}/project_setup_readiness.py:protocol_revision",
    f"{_SERVICES}/project_setup_readiness.py:review_type",
    f"{_SERVICES}/run_prompt_context.py:protocol_revision",
    f"{_SERVICES}/screening_ai_run_service.py:eligibility_criteria",
    f"{_SERVICES}/screening_ai_run_service.py:picots_config_ai_review",
}


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("check_protocol_boundary", SCRIPT)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_the_tree_is_clean() -> None:
    result = subprocess.run(
        [sys.executable, str(SCRIPT)], capture_output=True, text=True, timeout=60
    )

    assert result.returncode == 0, result.stdout + result.stderr


def test_the_columns_are_those_of_a_version() -> None:
    assert {*SNAPSHOT_COLUMNS, "protocol_revision"} == _load().PROTOCOL_COLUMNS


def test_every_named_module_exists() -> None:
    missing = [path for path in _load().PROTOCOL_MODULES if not (REPO_ROOT / path).is_file()]

    assert missing == []


def test_the_list_only_shrinks() -> None:
    listed = _load().load_baseline(FITNESS / "check_protocol_boundary.baseline")

    assert set(listed) <= _AT_THE_START
