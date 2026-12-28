"""Green path of scripts/fitness/check_queue_calls.py: the live tree has no such call."""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

CHECK = Path(__file__).resolve().parents[4] / "scripts" / "fitness" / "check_queue_calls.py"


def test_live_tree_clean() -> None:
    proc = subprocess.run([sys.executable, str(CHECK)], capture_output=True, text=True, timeout=60)
    assert proc.returncode == 0, proc.stdout + proc.stderr
