"""Green-path test for the button-scale ratchet.

Runs the check with NO flags, so it exercises the default `--repo-root` and
`--baseline` wiring the canary never touches. It also asserts the committed
baseline is non-empty and that the scanner actually sees the real tree: a
checker whose paths silently resolve to nothing would exit 0 forever, and
`returncode == 0` alone cannot tell that apart from a passing gate.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[4]
CHECK = REPO_ROOT / "scripts" / "fitness" / "check_button_scale.py"
BASELINE = REPO_ROOT / "scripts" / "fitness" / "check_button_scale.baseline"


def test_current_tree_matches_baseline() -> None:
    proc = subprocess.run([sys.executable, str(CHECK)], capture_output=True, text=True, timeout=30)
    assert proc.returncode == 0, f"a file grew past its baseline\n{proc.stdout}"


def test_baseline_is_zero() -> None:
    """The scale owns height, text size, padding, radius and fill: nothing is grandfathered.

    A non-zero baseline means a call site is fighting the scale again; fix the
    call site, do not baseline it.
    """
    entries = [
        line
        for line in BASELINE.read_text().splitlines()
        if line.strip() and not line.startswith("#")
    ]
    assert entries == [], f"baseline must stay empty, found {entries}"


def test_scanner_still_sees_the_real_tree() -> None:
    """A checker whose paths silently resolve to nothing exits 0 forever.

    With a zero baseline `returncode == 0` cannot tell a clean tree from a blind
    scanner, so prove the walk sees real `<Button` tags.
    """
    sys.path.insert(0, str(REPO_ROOT / "scripts" / "fitness"))
    from check_button_scale import TAG, iter_tags, strip_comments  # noqa: PLC0415

    tags = 0
    for path in (REPO_ROOT / "frontend").rglob("*.tsx"):
        tags += sum(1 for _ in iter_tags(strip_comments(path.read_text(errors="replace")), TAG))
    assert tags > 150, f"scanner saw only {tags} <Button tags — is it still walking frontend/?"
