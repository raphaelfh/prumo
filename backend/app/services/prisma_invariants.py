"""Arithmetic identities of the PRISMA counts, as a pure function.

Each returned string names the identity that broke; the diagram refuses to draw
while the list is non-empty. Checks that exist:

- ``identified_total``: it equals removed duplicates + other removed + externally
  selected + screened + not yet screened. It holds by construction, because other removed
  is the remainder: a record one of the reads lost shows there, or as a negative.
- ``duplicates_removed_negative`` / ``other_removed_negative``: both are derived
  by subtraction and deliberately not clamped, so a bad row shows as a negative.
- ``excluded``: it equals the exclusions of people, by reason, with differing reasons and
  without one, + those of the AI alone.
- ``reports_assessed``: it equals included + the excluded-by-reason total (only
  when full text is on).

Identities that hold by construction of the screening box are not checked
(``screened_decided == excluded + sought_for_retrieval``, the box's own
partition): they cannot break whatever the rows say. In practice only the
negative-count checks can fire; the sum checks guard against a later change
of the queries. A violation means a bug or a corrupt row, never a normal state.
"""

from __future__ import annotations

from app.schemas.prisma import PrismaCountsRead


def invariant_violations(c: PrismaCountsRead) -> list[str]:
    broken: list[str] = []
    if c.identified_total != (
        c.duplicates_removed
        + c.other_removed
        + c.externally_selected
        + c.screened
        + c.not_yet_screened
    ):
        broken.append("identified_total")
    if c.duplicates_removed < 0:
        broken.append("duplicates_removed_negative")
    if c.other_removed < 0:
        broken.append("other_removed_negative")
    by_people = sum(r.count for r in c.excluded_by_reason) + (
        c.excluded_reasons_differ + c.excluded_without_reason
    )
    if c.excluded != by_people + c.excluded_by_automation:
        broken.append("excluded")
    if c.reports_assessed is not None:
        by_reason = sum(r.count for r in (c.reports_excluded_by_reason or []))
        if c.reports_assessed != (c.reports_included or 0) + by_reason:
            broken.append("reports_assessed")
    return broken
