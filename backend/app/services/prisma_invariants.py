"""Arithmetic identities of the PRISMA counts, as a pure function.

Each returned string names the identity that broke; the diagram refuses to draw
while the list is non-empty. Only identities that can break are checked (those
that hold by construction of the screening box are not), so a violation means a
bug or a corrupt row, never a normal state.
"""

from __future__ import annotations

from app.schemas.prisma import PrismaCountsRead


def invariant_violations(c: PrismaCountsRead) -> list[str]:
    broken: list[str] = []
    if c.identified_total != (
        c.duplicates_removed + c.other_removed + c.externally_selected + c.screened
    ):
        broken.append("identified_total")
    if c.duplicates_removed < 0:
        broken.append("duplicates_removed_negative")
    if c.other_removed < 0:
        broken.append("other_removed_negative")
    if c.reports_assessed is not None:
        by_reason = sum(r.count for r in (c.reports_excluded_by_reason or []))
        if c.reports_assessed != (c.reports_included or 0) + by_reason:
            broken.append("reports_assessed")
    return broken
