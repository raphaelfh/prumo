"""Facts behind the Methods paragraph: stored rows only, never a pending or conflict signal.

``waiting`` is one number, so an unanswered record, a held one and a disagreement read alike.
A fact with no stored row is ``None`` or an empty list; the client prints "not
recorded". The nested ``counts`` is the one ``prisma_counts`` read, so every
number in the paragraph is the diagram's number. A search that brought no records
is named beside those figures and is in none of them.
"""

from __future__ import annotations

from datetime import date, datetime

from pydantic import BaseModel, Field

from app.schemas.prisma import PrismaCountsRead, PrismaExternalGroup, PrismaSourceCount
from app.schemas.search_report import SearchAiUse
from app.schemas.search_run import SearchSource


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
        description="Records with differing answers, settled by one of the people who gave them."
    )
    settled_by_other: int = Field(
        description="Records with differing answers, settled by somebody who did not answer."
    )
    settled_after_merge: int = Field(
        description="Records the answers had decided, decided again because a removed copy was "
        "answered differently. They are in neither `settled_by_pair` nor `settled_by_other`."
    )
    choice_changes: list[datetime] = Field(
        description="When who decides was changed after the first choice, oldest first."
    )


class MethodsSorting(BaseModel):
    """Whether a person's own sorted list brought the records they answered at title and abstract.

    From the answers that count now, each with what was stored with it. All four are null while
    two people decide and records wait: a figure would tell one how far the other is.
    """

    answers: int | None
    sorted_answers: int | None = Field(
        description="Answers on records that a sorted list brought; the others came in random "
        "order or are `unrecorded`."
    )
    unrecorded: int | None = Field(description="Answers given before the order was stored.")
    versions: list[int] | None = Field(
        description="The versions of the sorting behind `sorted_answers`, ascending."
    )


class MethodsTermSuggestions(BaseModel):
    suggested: int = Field(description="Key terms the AI suggested to underline in the text.")
    used: int = Field(description="Those of them that somebody put in use.")


class MethodsSearchWithoutRecords(BaseModel):
    """A live search that brought no records: zero results, or records left out for a reason.

    It never enters a figure: not `counts`, not the sources, and not their labels or dates.
    """

    source: SearchSource
    label: str | None = Field(description="The name of an `other` source; null for the rest.")
    searched_on: date
    reported_count: int | None = Field(
        description="The results the source reported; null when nobody recorded them."
    )
    reason: str | None = Field(
        description="Why its records were not imported; null when no reason was recorded."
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
    title_abstract: MethodsPhaseFacts
    full_text: MethodsPhaseFacts
    # Delete these three the release after this one: a page loaded before it reads them.
    title_abstract_reviewers: None = Field(default=None, description="Retired; always null.")
    full_text_reviewers: None = Field(default=None, description="Retired; always null.")
    arbitrators: int = Field(default=0, description="Retired; always 0.")
    full_text_in_progress: bool | None
    reports_not_retrieved: int | None
    external_groups: list[PrismaExternalGroup]
    eligibility_changes_after_screening: MethodsEligibilityChanges | None = Field(
        description="Null while screening has not begun. Otherwise the eligibility changes "
        "recorded since it did; `recorded_from` later than the start means earlier ones were "
        "not recorded."
    )
    counts: PrismaCountsRead
    searches_without_records: list[MethodsSearchWithoutRecords] = Field(
        description="Searches that brought no records, oldest search date first. None of them "
        "is in `counts` or `sources`."
    )
    sorting: MethodsSorting | None = Field(
        default=None, description="Null while nobody has chosen who decides."
    )
    term_suggestions: MethodsTermSuggestions | None = Field(
        default=None,
        description="Null when the AI suggested no key term, while nobody has chosen who "
        "decides, and while two people decide and any record waits: the count would move with "
        "what one of them does.",
    )
    # Always sent; the factories only make them optional in the generated type, for an older API.
    search_term_suggestions: list[SearchAiUse] = Field(
        default_factory=list,
        description="The search terms that AI offered, per model; empty when none was asked.",
    )
    every_search_has_query: bool = Field(
        default_factory=lambda: False,
        description="Whether every search that was not withdrawn holds its query; false when "
        "there is no search.",
    )
