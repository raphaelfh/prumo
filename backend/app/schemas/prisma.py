"""PRISMA flow counts: identification, the title/abstract box and the reports box.

Deliberately no pending or in-conflict count: the payload is served to every
member, and a reviewer must not learn that a peer disagreed. The one exception
is ``full_text_in_progress``, which merges pending and conflict (and records not
yet sent) and is never split.
"""

from __future__ import annotations

from datetime import date, datetime

from pydantic import BaseModel, Field


class PrismaSourceCount(BaseModel):
    source: str
    count: int


class PrismaReasonCount(BaseModel):
    reason: str
    count: int


class PrismaExternalGroup(BaseModel):
    """Reports selected outside prumo with the same source and date."""

    source: str
    selected_on: date | None = Field(description="Null when the manager recorded no date.")
    count: int


class PrismaCountsRead(BaseModel):
    identified: list[PrismaSourceCount]
    identified_total: int
    duplicates_removed: int
    records_not_found: int
    other_removed: int
    externally_selected: int = Field(
        description="Active selections of live reports never enrolled in screening; "
        "taken out of other_removed."
    )
    externally_selected_groups: list[PrismaExternalGroup]
    screened: int
    screened_decided: int = Field(
        description="Title/abstract assignments that have an outcome: "
        "`excluded + sought_for_retrieval`."
    )
    excluded: int
    excluded_by_reason: list[PrismaReasonCount]
    excluded_reasons_differ: int
    excluded_without_reason: int
    sought_for_retrieval: int
    ta_included: int
    ta_maybe: int
    # None when full text is off: every reports_* field and the flag.
    reports_not_retrieved: int | None
    reports_assessed: int | None
    reports_excluded_by_reason: list[PrismaReasonCount] | None
    reports_included: int | None
    full_text_in_progress: bool | None
    studies_included: int | None = Field(
        description="Distinct studies among the included reports; null until a manager "
        "verifies the study links (settings.reporting.studies_reconciled_at)."
    )
    studies_reconciled_at: datetime | None = Field(
        description="When a manager verified the study links, or null."
    )
    studies_reconciled_reports: int | None = Field(
        description="Included reports when the links were verified; null while unverified."
    )
    studies_current_reports: int | None = Field(
        description="Included reports now; compare with studies_reconciled_reports. "
        "Null while unverified."
    )
    invariant_violations: list[str] = Field(
        description="Names of the arithmetic identities the counts break; empty when consistent."
    )
