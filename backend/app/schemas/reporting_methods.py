"""Facts behind the Methods paragraph: stored rows only, never a pending or conflict signal.

``waiting`` is one number, so an unanswered record, a held one and a disagreement read alike.
A fact with no stored row is ``None`` or an empty list; the client prints "not
recorded". The nested ``counts`` is the one ``prisma_counts`` read, so every
number in the paragraph is the diagram's number.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field

from app.schemas.prisma import PrismaCountsRead, PrismaExternalGroup, PrismaSourceCount


class MethodsDedupBasis(BaseModel):
    basis: str = Field(
        description="How a duplicate was matched: a verdict's basis (pmid, doi, title, "
        "manual), or `matched_at_import` for removals no verdict row explains."
    )
    count: int


class MethodsEligibilityChanges(BaseModel):
    count: int = Field(
        description="Versions after screening began that changed the criteria or a PICOTS slot."
    )
    dates: list[datetime] = Field(description="When each one was made, oldest first.")
    recorded_from: datetime | None = Field(
        description="When version 1 was made, the earliest change on record; null when the "
        "protocol has no versions, so no change before now was recorded."
    )


class MethodsPhaseFacts(BaseModel):
    """One screening phase, counted from its records; all zero while the phase is not screened."""

    decided_by_one: int = Field(description="Decided records that one person answered.")
    decided_by_two: int = Field(
        description="Decided records that two or more people answered, without seeing each "
        "other's answers."
    )
    waiting: int = Field(
        description="Records with no outcome: unanswered, waiting for another person or in "
        "disagreement. Unanswered records selected outside prumo are not counted."
    )
    settled_by_pair: int = Field(
        description="Agreed outcomes recorded by one of the people who answered the record."
    )
    settled_by_other: int = Field(
        description="Agreed outcomes recorded by somebody who did not answer the record."
    )
    choice_changes: list[datetime] = Field(
        description="When who decides was changed after the first choice, oldest first."
    )


class MethodsFactsRead(BaseModel):
    sources: list[PrismaSourceCount] = Field(description="The same rows as `counts.identified`.")
    dedup_bases: list[MethodsDedupBasis] = Field(
        description="Removed duplicates by decision basis, plus a `matched_at_import` "
        "remainder when the diagram removes more than the verdicts explain. A remainder "
        "that would be negative is omitted, so the entries may then sum to more than "
        "`counts.duplicates_removed`."
    )
    duplicates_by_rule: int = Field(
        description="Removed duplicates whose current verdict a matching rule wrote."
    )
    duplicates_by_person: int = Field(
        description="Removed duplicates whose current verdict a person wrote."
    )
    duplicate_rule_version: int | None = Field(
        description="The newest rule version among `duplicates_by_rule`; null when there is none."
    )
    title_abstract_reviewers: int | None = Field(
        description="Reviewers per record at title/abstract; null when not configured."
    )
    full_text_reviewers: int | None = Field(
        description="Reviewers per record at full text; null when not configured (full text off)."
    )
    arbitrators: int = Field(description="Members who resolve disagreements: manager or consensus.")
    title_abstract: MethodsPhaseFacts
    full_text: MethodsPhaseFacts
    full_text_in_progress: bool | None
    reports_not_retrieved: int | None
    external_groups: list[PrismaExternalGroup]
    eligibility_changes_after_screening: MethodsEligibilityChanges | None = Field(
        description="Null while screening has not begun. Otherwise the eligibility changes "
        "recorded since it did; `recorded_from` later than the start means earlier ones were "
        "not recorded."
    )
    counts: PrismaCountsRead
