"""Canary: a read of a protocol column outside the named modules fails the check."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[4]
SCRIPT = REPO_ROOT / "scripts" / "fitness" / "check_protocol_boundary.py"
_OTHER = "backend/app/services/other.py"

_READS = {
    "attribute": ("def f(project):\n    return project.review_title\n", "review_title"),
    "member": ("def f(member):\n    return member.project.study_design\n", "study_design"),
    "annotated": ("def f(row: 'Project | None'):\n    return row.review_type\n", "review_type"),
    "loaded": (
        "async def f(db):\n    row = await ProjectRepository(db).get_by_id(1)\n"
        "    return row.eligibility_criteria\n",
        "eligibility_criteria",
    ),
    "select": ("s = select(Project.id, Project.protocol_revision)\n", "protocol_revision"),
    "getattr": (
        "def f(project):\n    return getattr(project, 'search_strategy')\n",
        "search_strategy",
    ),
    "getattr loop": (
        "def f(project, names):\n    return [getattr(project, n) for n in names]\n",
        "getattr",
    ),
    "sql": ("s = text('SELECT p.review_keywords FROM public.projects p')\n", "review_keywords"),
    "snapshot": (
        "from app.services.protocol_fields import snapshot_of\n\n\n"
        "def f(row):\n    return snapshot_of(row)\n",
        "snapshot_of",
    ),
    "snapshot renamed": (
        "from app.services.protocol_fields import snapshot_of as snap\n\n\n"
        "def f(row):\n    return snap(row)\n",
        "snapshot_of",
    ),
    "snapshot through the module": (
        "from app.services import protocol_fields as fields\n\n\n"
        "def f(row):\n    return fields.snapshot_of(row)\n",
        "snapshot_of",
    ),
    "f-string": (
        "s = f'SELECT protocol_metadata FROM projects WHERE {x}'\n",
        "protocol_metadata",
    ),
}

_NOT_READS = {
    "article": "def f(article):\n    return article.study_design\n",
    "article column": "s = select(Article.study_design)\n",
    "version": "def f(version):\n    return version.protocol_revision\n",
    "version snapshot": "def f(version):\n    return field_values(version.snapshot)\n",
    "payload": "def f(current):\n    return current['study_design']\n",
    "other column": (
        "def f(project):\n    return project.name, project.settings, getattr(project, 'name')\n"
    ),
    "building a row": "p = Project(eligibility_criteria={}, review_type='other')\n",
    "docstring": '"""Reads review_type FROM projects through the facts."""\n',
    "other table": "s = text('SELECT study_design FROM public.articles')\n",
    "a text about a project": (
        "def f(article):\n    row = article or 'Project not found'\n    return row.study_design\n"
    ),
}


def _run(
    root: Path, source: str | None, *, listed: str | None = None, module: str = _OTHER
) -> subprocess.CompletedProcess[str]:
    (root / "backend" / "app" / "services").mkdir(parents=True, exist_ok=True)
    if source is not None:
        (root / module).write_text(source, encoding="utf-8")
    baseline = Path("/dev/null")
    if listed is not None:
        baseline = root / "list.baseline"
        baseline.write_text(listed, encoding="utf-8")
    return subprocess.run(
        [sys.executable, str(SCRIPT), "--repo-root", str(root), "--baseline", str(baseline)],
        capture_output=True,
        text=True,
        timeout=15,
    )


@pytest.mark.parametrize("name", _READS)
def test_an_outside_read_fails(name: str, tmp_path: Path) -> None:
    source, what = _READS[name]

    result = _run(tmp_path, source)

    assert result.returncode == 1, result.stdout + result.stderr
    assert f"{_OTHER}:{what}" in result.stdout
    assert "protocol_facts_service.protocol_facts" in result.stdout


@pytest.mark.parametrize("name", _NOT_READS)
def test_what_is_not_a_read_passes(name: str, tmp_path: Path) -> None:
    result = _run(tmp_path, _NOT_READS[name])

    assert result.returncode == 0, result.stdout + result.stderr


def test_a_protocol_module_may_read(tmp_path: Path) -> None:
    result = _run(
        tmp_path,
        _READS["attribute"][0],
        module="backend/app/services/protocol_facts_service.py",
    )

    assert result.returncode == 0, result.stdout + result.stderr


def test_a_listed_read_passes(tmp_path: Path) -> None:
    result = _run(tmp_path, _READS["attribute"][0], listed=f"{_OTHER}:review_title  # why\n")

    assert result.returncode == 0, result.stdout + result.stderr


def test_a_new_column_in_a_listed_file_fails(tmp_path: Path) -> None:
    source = "def f(project):\n    return project.review_title, project.review_type\n"

    result = _run(tmp_path, source, listed=f"{_OTHER}:review_title  # why\n")

    assert result.returncode == 1, result.stdout + result.stderr
    assert f"{_OTHER}:review_type" in result.stdout


def test_a_line_without_a_reason_fails(tmp_path: Path) -> None:
    result = _run(tmp_path, _READS["attribute"][0], listed=f"{_OTHER}:review_title\n")

    assert result.returncode == 1, result.stdout + result.stderr
    assert "reason" in result.stdout


def test_a_listed_read_that_is_gone_fails(tmp_path: Path) -> None:
    result = _run(tmp_path, "x = 1\n", listed=f"{_OTHER}:review_title  # why\n")

    assert result.returncode == 1, result.stdout + result.stderr
    assert f"{_OTHER}:review_title" in result.stdout
    assert "delete the line" in result.stdout


def test_an_empty_tree_is_an_error(tmp_path: Path) -> None:
    result = _run(tmp_path, None)

    assert result.returncode == 2, result.stdout + result.stderr


def test_a_file_that_does_not_parse_is_an_error(tmp_path: Path) -> None:
    result = _run(tmp_path, "def f(:\n")

    assert result.returncode == 2, result.stdout + result.stderr
