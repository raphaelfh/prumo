"""The pure parts of the Methods facts: dedup remainder and source date join."""

from __future__ import annotations

from datetime import UTC, datetime

from app.schemas.prisma import PrismaSourceCount
from app.services.reporting_methods_service import (
    MATCHED_AT_IMPORT,
    dedup_bases,
    sources_with_dates,
)

FIRST = datetime(2026, 1, 1, tzinfo=UTC)
LAST = datetime(2026, 2, 1, tzinfo=UTC)


def test_dedup_remainder_is_matched_at_import() -> None:
    out = dedup_bases({"pmid": 2, "manual": 1}, duplicates_removed=7)
    assert [(b.basis, b.count) for b in out] == [("manual", 1), ("pmid", 2), (MATCHED_AT_IMPORT, 4)]


def test_dedup_without_remainder_adds_nothing() -> None:
    assert [(b.basis, b.count) for b in dedup_bases({"doi": 3}, 3)] == [("doi", 3)]
    assert dedup_bases({}, 0) == []


def test_negative_remainder_is_never_invented() -> None:
    assert [(b.basis, b.count) for b in dedup_bases({"doi": 3}, 2)] == [("doi", 3)]


def test_source_counts_are_the_identified_counts_and_missing_dates_are_none() -> None:
    out = sources_with_dates(
        [PrismaSourceCount(source="pubmed", count=5), PrismaSourceCount(source="ris", count=2)],
        {"pubmed": (FIRST, LAST)},
    )
    assert [(s.source, s.count, s.first_imported, s.last_imported) for s in out] == [
        ("pubmed", 5, FIRST, LAST),
        ("ris", 2, None, None),
    ]
