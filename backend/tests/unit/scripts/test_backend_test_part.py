"""The CI parts of the backend suite lose no test file and the workflow runs them all."""

import importlib.util
from collections import Counter
from pathlib import Path
from types import ModuleType

import pytest
import yaml

REPO_ROOT = Path(__file__).resolve().parents[4]


def _load() -> ModuleType:
    path = REPO_ROOT / "scripts" / "ci" / "backend_test_part.py"
    spec = importlib.util.spec_from_file_location("backend_test_part", path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


PART = _load()


@pytest.mark.parametrize("parts", [2, 4, 7])
def test_every_file_is_in_exactly_one_part(parts: int) -> None:
    files = Counter(name for part in range(1, parts + 1) for name in PART.part_files(part, parts))

    assert files == Counter(PART.all_files())
    assert "tests/unit/scripts/test_backend_test_part.py" in files


@pytest.mark.parametrize(("part", "parts"), [(0, 4), (5, 4), (1, 1)])
def test_a_part_that_does_not_exist_is_refused(part: int, parts: int) -> None:
    with pytest.raises(ValueError, match="no part"):
        PART.part_files(part, parts)


def test_the_workflow_runs_every_part_and_the_required_check_waits_for_them() -> None:
    jobs = yaml.safe_load((REPO_ROOT / ".github/workflows/ci.yml").read_text())["jobs"]
    matrix = jobs["backend-test-part"]["strategy"]["matrix"]["part"]

    assert matrix == list(range(1, len(matrix) + 1))
    assert jobs["backend-test-part"]["env"]["PARTS"] == len(matrix)
    # A skipped job satisfies a required check: this one runs also after a failure, and fails.
    gate = jobs["backend-test"]
    assert gate["name"] == "Backend Tests"
    assert gate["needs"] == ["backend-test-part"]
    assert gate["if"] == "${{ always() }}"
    assert "needs.backend-test-part.result" in gate["steps"][0]["env"]["RESULT"]
