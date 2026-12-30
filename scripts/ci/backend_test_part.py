#!/usr/bin/env python3
"""Print the backend test files of one part of the suite, for the CI matrix.

The parts are disjoint and together hold every file pytest would collect, so a
new test file joins one without any edit (tests/unit/scripts/test_backend_test_part.py).

Usage (from backend/): pytest $(python3 ../scripts/ci/backend_test_part.py 2 4)
"""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2] / "backend"

# The files that take minutes each: part 1 runs them and nothing else, so that
# two of them never meet in a part that also has its share of the others.
SLOW = (
    "tests/integration/test_duplicates_scale.py",
    "tests/integration/test_migration_roundtrip.py",
)


def all_files() -> list[str]:
    """Every file that matches pytest's default ``python_files``."""
    tests = BACKEND / "tests"
    found = {*tests.rglob("test_*.py"), *tests.rglob("*_test.py")}
    return sorted(path.relative_to(BACKEND).as_posix() for path in found)


def part_files(part: int, parts: int) -> list[str]:
    """The files of ``part`` (from 1) out of ``parts``."""
    if parts < 2 or not 1 <= part <= parts:
        raise ValueError(f"no part {part} of {parts}")
    if part == 1:
        return list(SLOW)
    return [name for name in all_files() if name not in SLOW][part - 2 :: parts - 1]


if __name__ == "__main__":
    print("\n".join(part_files(int(sys.argv[1]), int(sys.argv[2]))))
