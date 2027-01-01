"""PRISMA flow counts: identification, the title/abstract box and the reports box.

Deliberately no pending or in-conflict count: the payload is served to every
member, and a reviewer must not learn that a peer disagreed. The one exception
is ``full_text_in_progress``, which merges pending and conflict and is never split.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class PrismaSourceCount(BaseModel):
    """Records identified from one source, with when it was searched and imported."""

    source: str
    count: int
    label: str | None = Field(
        default=None, description="The name the source was given; only with source `other`."
    )
    kind: Literal["database", "register"] | None = Field(
        default=None, description="Null when no logged search names this source."
    )
    first_searched_on: date | None = None
    last_searched_on: date | None = None
    first_imported: datetime | None = Field(
        default=None,
        description="Earliest import of a record of this source; null when only an import "
        "without a logged search matched it.",
    )
    last_imported: datetime | None = Field(
        default=None, description="Latest import of a record of this source; null as above."
    )
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    unsearched_count: int = Field(
        default_factory=lambda: 0,
        description="Of `count`, the records that no logged search of this source found.",
    )
    first_unsearched_import: datetime | None = Field(
        default=None,
        description="Earliest import of an article of this source with no search recorded. Null "
        "when there is none, also with `unsearched_count` above 0: the record is then one more "
        "of an article that counts under another source or that a search of this one found.",
    )
    last_unsearched_import: datetime | None = Field(
        default=None, description="Latest import of such an article; null as above."
    )


class RecordSource(BaseModel):
    """One named source and the articles that count under it."""

    source: str
    label: str | None = Field(description="The name the source was given; only with `other`.")
    article_ids: list[UUID]


class RecordSourcesRead(BaseModel):
    """The source of each article whose way in does not tell it.

    An article in none of them counts under its `ingestion_source`; for a file or a Zotero
    import that means that nobody named the source.
    """

    sources: list[RecordSource]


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
        description="Active selections of live reports with no title/abstract answer or "
        "ruling, and not kept by the AI alone: their part of identified_total, not in other_removed "
        "or not_yet_screened. What the review has from outside is `selected_outside`."
    )
    # Delete this one the release after this one: a page loaded before it reads it.
    externally_selected_groups: list[PrismaExternalGroup] = Field(
        default_factory=list, description="Retired; always empty."
    )
    # Always sent; the factories only make them optional in the generated type, for an older API.
    selected_outside: int = Field(
        default_factory=lambda: 0,
        description="Reports in the review only because they were selected outside prumo: not "
        "excluded, and not included by screening, whatever was answered so far.",
    )
    selected_outside_groups: list[PrismaExternalGroup] = Field(
        default_factory=list, description="The reports of `selected_outside`."
    )
    screening_began: bool = Field(
        default=True,
        description="False until somebody chose who decides or answered a record; the records "
        "are then counted in other_removed.",
    )
    screened: int = Field(
        description="Title/abstract records with an answer or a ruling, or decided by the AI alone."
    )
    not_yet_screened: int = Field(
        description="Records at title/abstract with none of them, and not selected elsewhere; "
        "0 until screening began."
    )
    screened_decided: int = Field(
        description="Title/abstract assignments that have an outcome: "
        "`excluded + sought_for_retrieval`."
    )
    excluded: int
    # Always sent; the factories only make them optional in the generated type, for an older API.
    excluded_by_automation: int = Field(
        default_factory=lambda: 0,
        description="Of `excluded`, the records that the AI alone excluded: nobody read them.",
    )
    kept_by_automation: int = Field(
        default_factory=lambda: 0,
        description="Of `sought_for_retrieval`, the records that the AI alone kept.",
    )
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
