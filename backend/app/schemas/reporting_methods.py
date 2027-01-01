"""Facts behind the Methods paragraph: stored rows only, never a pending or conflict signal.

``waiting`` is one number, so an unanswered record, a held one and a disagreement read alike.
A fact with no stored row is ``None`` or an empty list; the client prints "not
recorded". The nested ``counts`` is the one ``prisma_counts`` read, so every
number in the paragraph is the diagram's number. A search that brought no records
is named beside those figures and is in none of them.
"""

from __future__ import annotations

from datetime import date, datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.prisma import PrismaCountsRead, PrismaExternalGroup, PrismaSourceCount
from app.schemas.screening_ai_only import CheckEndedHow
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
        description="Records with differing answers, settled by one of the people who gave them, alone."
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


class MethodsAiNotScored(BaseModel):
    no_abstract: int
    failed: int


class MethodsAiAnswers(BaseModel):
    """The answers that count now on records with an outcome."""

    before: int = Field(description="Given before the person had seen a result of the record.")
    after: int = Field(description="Given after it.")
    changed_after: int = Field(
        description="Those of `after` that differ from what the person last answered before it."
    )


class MethodsAiFirst(BaseModel):
    """The answers that count now on records with an outcome and were given while the team had
    chosen AI first. The first three add up to all of them."""

    findings_shown: int = Field(description="The person had seen the AI's findings before it.")
    placed: int = Field(
        description="They had not, but the AI match had given the record its place in their "
        "list, or they had seen the match alone."
    )
    neither: int = Field(description="Neither, as of a record the AI had not read.")
    followed: int | None = Field(
        description="Answers as the last suggestion they had been shown; Maybe follows Include. "
        "Null while `second_look` is."
    )
    not_followed: int | None = Field(
        description="Answers against that suggestion. In neither figure when the AI was unsure. "
        "Null while `second_look` is."
    )


class MethodsAiSecondLook(BaseModel):
    """Excluded records in which the AI found nothing that speaks against them, by what became
    of each."""

    kept: int = Field(description="Excluded again by somebody who had seen it there.")
    changed: int = Field(description="Answered otherwise by somebody who had seen it there.")
    waiting: int = Field(description="Nobody has settled it since, seen or not.")


class MethodsAiLineMove(BaseModel):
    at: datetime
    value: int | None = Field(description="Null: back to the suggested line.")


class MethodsAiLine(BaseModel):
    value: int | None
    by_hand: bool
    kept: int = Field(description="Kept records read with today's criteria and model.")
    kept_above: int | None = Field(description="Null without a line, and while few are kept.")
    moves: list[MethodsAiLineMove] = Field(description="Each one by hand, oldest first.")


class MethodsAiAgreement(BaseModel):
    """Records whose outcome was reached before anybody had seen a result or a list by AI
    match, against today's findings: kept fits nothing against, excluded fits something against."""

    fitted: int
    not_fitted: int
    lost_finding: int = Field(
        description="In neither: a finding lost its quote, so what the AI found is not known."
    )


class MethodsAiPhase(BaseModel):
    models: list[str] = Field(description="By their names, in the order of first use.")
    prompt_versions: list[str]
    first_read_at: datetime | None
    last_read_at: datetime | None
    read: int = Field(description="Records read with today's criteria, model and text.")
    not_scored: MethodsAiNotScored
    outdated: int = Field(
        description="Records read only before the protocol, the AI or their text changed."
    )
    answers: MethodsAiAnswers
    ai_first: MethodsAiFirst | None = Field(
        default=None, description="Null while the team never chose AI first."
    )
    rulings_after: int = Field(
        description="Rulings that stand on records with an outcome, made by somebody who had "
        "seen a result of the record."
    )
    second_look: MethodsAiSecondLook | None = Field(
        description="Null while a title and abstract record waits for an answer, and while one "
        "selected elsewhere was read and has no outcome: the figures before and after an answer "
        "would tell what the AI found."
    )
    full_text_answers_after: int = Field(
        description="Answers on reports with an outcome, by a person who had seen the title and "
        "abstract result of the record."
    )
    line: MethodsAiLine
    agreement: MethodsAiAgreement | None = Field(description="Null while `second_look` is.")


class MethodsAiEarlierRun(BaseModel):
    """A run of the earlier AI pre-screen. None of it is in the figures of the AI match."""

    ran_at: datetime
    model: str
    records: int


class MethodsAiCheck(BaseModel):
    """A random check: people answered records drawn at random with the AI hidden. Its figures are
    those stored at its end; an open one has none."""

    number: int
    started_at: datetime
    ended_at: datetime | None = Field(description="Null while it is open.")
    ended_how: CheckEndedHow | None
    people: Literal[1, 2] = Field(description="How many people answered each record.")
    model: str
    prompt_version: str
    drawn: int = Field(description="How many records its random order was drawn from.")
    answered: int | None
    kept: int | None
    left_the_review: int | None
    dropped: int | None = Field(
        description="Of the kept ones, those the AI would have dropped. Null without a result."
    )
    shown_percent: int | None = Field(
        description="The upper 95% bound of that share, as a whole percent, rounded up."
    )
    placed_before: int | None = Field(description="Answers on records the AI match had placed.")
    seen_before: int | None = Field(description="Answers after an AI result was seen.")
    changed_later: int | None = Field(
        description="Counted records whose outcome by people is another one now. Null while the check is "
        "open, and when it was given up."
    )
    accepted_by: str | None = Field(
        description="Who let the AI decide on the strength of it. Null while nobody did, or "
        "without a name."
    )
    accepted_at: datetime | None
    stopped_at: datetime | None = Field(
        description="Since when the AI decides nothing more on the strength of it."
    )


class MethodsAiLeft(BaseModel):
    """The records the AI left to a person, by why."""

    rule: int = Field(description="More than half of the criteria unclear, or no reading.")
    seen: int = Field(description="Somebody was shown its result before the AI decided.")
    text: int = Field(description="The title or abstract changed after the check.")
    duplicate: int
    work: int = Field(description="It has extraction or quality data.")


class MethodsAiDecisions(BaseModel):
    """What the AI decided alone in title and abstract screening."""

    excluded: int = Field(description="Exclusions by the AI that stand. Nobody read these records.")
    kept: int = Field(description="Records whose outcome is an inclusion by the AI.")
    left_to_people: MethodsAiLeft
    changed: int = Field(description="Its decisions that a person replaced with the opposite.")
    confirmed: int = Field(description="Its decisions that a person repeated.")
    taken_back: int
    earlier_criteria: int = Field(
        description="Of `excluded` and `kept`, those made with other criteria, another model or "
        "another prompt than today's."
    )
    not_covered: int = Field(description="Records that wait and that no accepted check drew.")


class MethodsScreeningAi(BaseModel):
    title_abstract: MethodsAiPhase | None = Field(
        description="Null while the AI match was never turned on."
    )
    earlier_runs: list[MethodsAiEarlierRun]
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    checks: list[MethodsAiCheck] = Field(
        default_factory=list, description="Every random check, given up or not, the oldest first."
    )


class MethodsForm(BaseModel):
    """One active form, over the reports of the review whose answers are published."""

    kind: Literal["extraction", "quality_assessment"]
    name: str
    versions: list[int] = Field(description="The form's versions behind the answers, ascending.")
    published: int = Field(description="Reports with published answers, as an export counts them.")
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    incomplete: int = Field(
        default_factory=lambda: 0,
        description="Of `published`, the quality assessments in which a required question has no "
        "answer. Always 0 for extraction, which is not published with one.",
    )
    by_one: int = Field(description="Of them, those in which one person gave answers.")
    by_two: int = Field(
        description="Those in which two or more people did. In neither figure when nobody's own "
        "answer is stored."
    )
    questions_by_two: int = Field(
        description="Questions that two or more people answered in the same report."
    )
    differed: int = Field(description="Of them, those with differing answers.")
    settled_by_answerer: int = Field(
        description="Of `differed`, those settled by one of the people who answered."
    )
    settled_by_other: int = Field(description="Those settled by somebody who had not answered.")
    ai_reports: int = Field(description="Of `published`, those in which an AI suggested answers.")
    ai_models: list[str]


class MethodsForms(BaseModel):
    """Data extraction and quality assessment. Nothing in it is about a report whose answers are
    not published, beyond how many reports the review has."""

    in_review: int = Field(
        description="Included reports and those selected outside prumo; every record while "
        "screening is not set up."
    )
    selected_outside: int = Field(
        default_factory=lambda: 0,
        description="Of `in_review`, those selected outside prumo that screening did not include.",
    )
    forms: list[MethodsForm] = Field(
        description="Active forms with a published report, extraction first."
    )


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
    ai_decisions: MethodsAiDecisions | None = Field(
        default=None, description="Null while no result of a random check was accepted."
    )
    term_suggestions: MethodsTermSuggestions | None = Field(
        default=None,
        description="Null when the AI suggested no key term, while nobody has chosen who "
        "decides, and while two people decide and any record waits: the count would move with "
        "what one of them does.",
    )
    screening_ai: MethodsScreeningAi | None = Field(
        default=None, description="Null while no AI read a record for screening here."
    )
    forms: MethodsForms | None = Field(
        default=None, description="Always sent; null only from an older API."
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
