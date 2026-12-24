#!/usr/bin/env python3
"""check_protocol_boundary.py — prumo fitness function.

AST-parses every `.py` under `backend/app/` and reports each read of a protocol
column of a project row outside `PROTOCOL_MODULES`. Other modules read the
protocol through `protocol_facts_service.protocol_facts`
(docs/reference/protocol-facts.md).

A project row is the class `Project`, a name or an attribute called `project`, a
name annotated with `Project`, or a name assigned from an expression that holds
`Project` or `ProjectRepository`. Names are collected per file. A read is:

- `<row>.<column>`, also inside `select(...)` and `load_only(...)`;
- `getattr(<row>, "<column>")`, and `getattr(<row>, <not a constant>)`, reported
  as `getattr`;
- a string, not a docstring, that holds FROM, JOIN or UPDATE `projects` and names
  a column as a whole word;
- any use of `snapshot_of`, which returns all the columns at once.

It cannot see: a row under any name other than those above, also in a file that
mentions `Project` (a loop variable, a row taken from a statement or repository
held in a variable or attribute, an aliased import); `Project.__table__.c`; the
`.snapshot` of a `LiveState` (`protocol_draft_runner.py` uses it); and SQL whose
columns and table sit in different pieces. Names are per file, so it can also
over-report: a plain write, or another row selected in a query that mentions
`Project`. SQL that joins `projects` to a table with a column of the same name is
reported.

The `.baseline` file lists the reads not yet moved, one `path:what  # reason` per
line. It only shrinks: a listed read that is gone fails too.

Exit codes: 0 clean | 1 a read not listed, a listed read that is gone, or a line
without a reason | 2 the scan cannot be trusted — no files, or one does not parse.
"""

from __future__ import annotations

import argparse
import ast
import re
import sys
from collections.abc import Iterator
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_REPO_ROOT = SCRIPT_DIR.parent.parent
APP_ROOT = "backend/app"

PROTOCOL_COLUMNS = frozenset(
    {
        "review_title",
        "condition_studied",
        "review_rationale",
        "review_context",
        "search_strategy",
        "review_type",
        "review_keywords",
        "picots_config_ai_review",
        "eligibility_criteria",
        "study_design",
        "protocol_metadata",
        "protocol_revision",
    }
)

# Exact names, no `protocol_*` pattern: a new module is added here on purpose.
PROTOCOL_MODULES = frozenset(
    f"{APP_ROOT}/services/{name}.py"
    for name in (
        "protocol_fields",
        "protocol_page_service",
        "protocol_version_service",
        "protocol_facts_service",
        "project_protocol",
        "project_ai_context",
        "project_details_service",
    )
)

_ROW_CLASSES = frozenset({"Project", "ProjectRepository"})
_ANNOTATED = frozenset({"Project"})
_SNAPSHOT = "snapshot_of"
_PROJECTS_SQL = re.compile(r"\b(?:FROM|JOIN|UPDATE)\s+(?:public\.)?projects\b", re.IGNORECASE)
_COLUMN_WORD = re.compile(rf"\b(?:{'|'.join(sorted(PROTOCOL_COLUMNS))})\b")


class ScanError(Exception):
    """The scan cannot be trusted."""


def _mentions(node: ast.AST, names: frozenset[str], *, quoted: bool = False) -> bool:
    """Whether the expression names one of ``names``; ``quoted`` reads an annotation's strings."""
    for child in ast.walk(node):
        if isinstance(child, ast.Name) and child.id in names:
            return True
        if isinstance(child, ast.Attribute) and child.attr in names:
            return True
        if (
            quoted
            and isinstance(child, ast.Constant)
            and isinstance(child.value, str)
            and names & set(re.findall(r"\w+", child.value))
        ):
            return True
    return False


def _row_names(tree: ast.Module) -> set[str]:
    """The names of this file that hold a project row."""
    names = {"project", "Project"}
    for node in ast.walk(tree):
        targets: list[ast.expr] = []
        if isinstance(node, ast.arg):
            if node.annotation and _mentions(node.annotation, _ANNOTATED, quoted=True):
                names.add(node.arg)
        elif isinstance(node, ast.AnnAssign):
            if _mentions(node.annotation, _ANNOTATED, quoted=True) or (
                node.value and _mentions(node.value, _ROW_CLASSES)
            ):
                targets = [node.target]
        elif isinstance(node, ast.Assign):
            if _mentions(node.value, _ROW_CLASSES):
                targets = node.targets
        elif isinstance(node, ast.NamedExpr) and _mentions(node.value, _ROW_CLASSES):
            targets = [node.target]
        for target in targets:
            # `a.b = ...` binds no name: only what is stored into counts.
            names.update(
                child.id
                for child in ast.walk(target)
                if isinstance(child, ast.Name) and isinstance(child.ctx, ast.Store)
            )
    return names


def _docstrings(tree: ast.Module) -> set[int]:
    owners = (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)
    found: set[int] = set()
    for node in ast.walk(tree):
        if isinstance(node, owners) and node.body and isinstance(node.body[0], ast.Expr):
            found.add(id(node.body[0].value))
    return found


def _reads(tree: ast.Module) -> Iterator[tuple[str, int]]:
    """Every read in one file, as (what, line)."""
    names = _row_names(tree)
    docstrings = _docstrings(tree)

    def is_row(node: ast.expr) -> bool:
        if isinstance(node, ast.Name):
            return node.id in names
        return isinstance(node, ast.Attribute) and node.attr in ("project", "Project")

    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom):
            if any(alias.name == _SNAPSHOT for alias in node.names):
                yield _SNAPSHOT, node.lineno
        elif isinstance(node, ast.Attribute):
            if node.attr == _SNAPSHOT:
                yield _SNAPSHOT, node.lineno
            elif node.attr in PROTOCOL_COLUMNS and is_row(node.value):
                yield node.attr, node.lineno
        elif isinstance(node, ast.Call):
            func = node.func
            if not (isinstance(func, ast.Name) and func.id == "getattr" and len(node.args) > 1):
                continue
            row, column = node.args[0], node.args[1]
            if not is_row(row):
                continue
            if not isinstance(column, ast.Constant):
                yield "getattr", node.lineno
            elif column.value in PROTOCOL_COLUMNS:
                yield str(column.value), node.lineno
        elif (
            isinstance(node, ast.Constant)
            and isinstance(node.value, str)
            and id(node) not in docstrings
            and _PROJECTS_SQL.search(node.value)
        ):
            for column in _COLUMN_WORD.findall(node.value):
                yield column, node.lineno


def scan(root: Path) -> tuple[int, dict[str, int]]:
    """Return the number of files scanned and each `path:what` with its first line."""
    base = root / APP_ROOT
    files = sorted(base.rglob("*.py")) if base.is_dir() else []
    if not files:
        raise ScanError(f"no .py files under {base}")

    found: dict[str, int] = {}
    for path in files:
        rel = path.relative_to(root).as_posix()
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=rel)
        except (OSError, SyntaxError, ValueError) as exc:
            raise ScanError(f"{rel}: cannot parse ({exc})") from exc
        if rel in PROTOCOL_MODULES:
            continue
        for what, line in _reads(tree):
            key = f"{rel}:{what}"
            found[key] = min(line, found.get(key, line))
    return len(files), found


def load_baseline(path: Path) -> dict[str, str]:
    """Each listed `path:what` with its reason, empty when the line gives none."""
    if not path.is_file():
        return {}
    listed: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        entry, _, reason = line.partition("#")
        if entry.strip():
            listed[entry.strip()] = reason.strip()
    return listed


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="prumo protocol boundary fitness check")
    parser.add_argument("--repo-root", default=None)
    parser.add_argument("--baseline", default=None)
    args = parser.parse_args(argv)

    root = Path(args.repo_root).resolve() if args.repo_root else DEFAULT_REPO_ROOT
    baseline_path = Path(args.baseline or SCRIPT_DIR / "check_protocol_boundary.baseline")

    try:
        file_count, found = scan(root)
    except ScanError as exc:
        print(f"check_protocol_boundary.py: ERROR — {exc}", file=sys.stderr)
        return 2

    listed = load_baseline(baseline_path)
    new = sorted(set(found) - set(listed))
    gone = sorted(set(listed) - set(found))
    unexplained = sorted(entry for entry, reason in listed.items() if not reason)

    if not (new or gone or unexplained):
        print(f"check_protocol_boundary.py: OK ({file_count} files, {len(listed)} listed reads)")
        return 0

    print(f"check_protocol_boundary.py: FAIL ({file_count} files)")
    if new:
        print("Reads of the protocol columns outside the protocol modules:")
        for entry in new:
            print(f"  {entry}  (line {found[entry]})")
        print(
            "Read it through `protocol_facts_service.protocol_facts` "
            "(docs/reference/protocol-facts.md)."
        )
    for entry in gone:
        print(f"Listed read is gone, delete the line: {entry}")
    for entry in unexplained:
        print(f"Listed line has no `# reason`: {entry}")
    return 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
