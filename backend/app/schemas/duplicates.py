"""Duplicate detection vocabulary, the duplicates read and the verdicts write.

Support layer: models, repositories and services import from here.
"""

from datetime import datetime
from typing import Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

DuplicateVerdictValue = Literal["duplicate", "distinct", "cleared"]
DuplicateBasis = Literal["pmid", "doi", "title", "manual"]
DuplicateTier = Literal["exact", "possible"]
MatchLabel = Literal["pmid", "doi_title", "title", "doi_only", "similar_title"]
# The most advanced work on a record: that it exists, never what it says.
Work = Literal["extraction", "full_text", "title_abstract"]
DuplicateRule = Literal["pmid", "doi_title", "title"]
DuplicateCheckStatus = Literal["pending", "running", "done", "failed"]


class DuplicateSide(BaseModel):
    """One side of a pair: the fields the compare panel shows."""

    article_id: UUID
    title: str
    authors: list[str]
    publication_year: int | None
    journal_title: str | None
    doi: str | None
    pmid: str | None
    ingestion_source: str | None
    has_pdf: bool
    has_abstract: bool
    has_review_work: bool
    has_refusing_work: bool = Field(
        description="Full-text or extraction work: the server refuses removing this side."
    )


class DuplicatePair(BaseModel):
    """A pair that waits for a person (open) or a ruled one (resolved).

    ``kept_article_id`` is the keep order's suggestion for an open pair and the
    recorded keeper for a resolved one. ``tier`` and ``match_label`` are what the
    last check found for an open pair, and what the rules say of today's metadata
    for a resolved one; a resolved pair that no longer matches carries ``None``.
    """

    article_id: UUID
    kept_article_id: UUID
    tier: DuplicateTier | None
    basis: DuplicateBasis
    match_label: MatchLabel | None
    removed: DuplicateSide
    kept: DuplicateSide
    verdict: Literal["duplicate", "distinct"] | None = None
    rule: DuplicateRule | None = Field(
        default=None,
        description="The matching rule that removed the record; null when a person ruled.",
    )
    decided_by_name: str | None = None
    created_at: datetime | None = None


class DuplicateCheckRead(BaseModel):
    """The state of the project's latest duplicate check."""

    status: Literal["never"] | DuplicateCheckStatus = Field(
        description="`failed` also when a check has been pending or running for over 30 minutes."
    )
    finished_at: datetime | None = Field(description="When a check last finished.")
    records: int = Field(description="Records in the project, removed duplicates included.")
    outdated: bool = Field(description="The last check used another version of the rules.")


class DuplicatesRead(BaseModel):
    """The latest check, open pairs (certain first, then most similar) and resolved pairs
    (newest first)."""

    check: DuplicateCheckRead
    open: list[DuplicatePair]
    resolved: list[DuplicatePair]


class DuplicateStatusRead(BaseModel):
    """The latest check, and how much there is to read."""

    check: DuplicateCheckRead
    groups: int = Field(description="Groups of copies that wait for a person.")
    removed: int = Field(description="Records removed as duplicates.")


class DuplicateNeighbourRead(BaseModel):
    """The record that joins a copy to its group."""

    article_id: UUID
    title: str
    removed: bool = Field(description="Removed as a duplicate, so not a copy of the group.")


class DuplicateToldApartRead(BaseModel):
    """The standing ruling that a copy and the kept one are different records."""

    at: datetime
    by_name: str | None


class DuplicateCopyRead(BaseModel):
    """One record of a group. ``work`` says that an answer exists, never what it says."""

    article_id: UUID
    title: str
    authors: list[str]
    publication_year: int | None
    journal_title: str | None
    doi: str | None
    pmid: str | None
    abstract: str | None
    ingestion_source: str | None
    has_pdf: bool
    work: Work | None = Field(description="The most advanced work on the record.")
    selected: bool = Field(description="Selected outside this review.")
    in_study: bool = Field(description="Linked to a study.")
    direct: bool = Field(description="It matches the kept copy itself; true of the kept one.")
    joined_through: DuplicateNeighbourRead | None = Field(
        description="Of a copy that is not direct: the record it matches."
    )
    told_apart: DuplicateToldApartRead | None


class DuplicateGroupRead(BaseModel):
    """Copies a person settles together; the first one is kept."""

    version: str = Field(description="Of the whole group, copies not sent included.")
    copies: list[DuplicateCopyRead]
    more: int = Field(description="Copies of the group that were not sent.")


class DuplicateGroupsRead(BaseModel):
    """A page of groups; the next one starts at ``offset`` plus the groups sent."""

    total: int
    offset: int
    groups: list[DuplicateGroupRead]


class DuplicateRemovedItem(BaseModel):
    """One removed record and the one it was removed into, by a rule or by a person."""

    article_id: UUID
    title: str
    ingestion_source: str | None
    kept_article_id: UUID
    kept_title: str
    rule: DuplicateRule | None
    removed_by_name: str | None
    removed_at: datetime


class DuplicateRemovedRead(BaseModel):
    """A page of the removed records, newest first."""

    total: int
    items: list[DuplicateRemovedItem]


class DuplicateRemovedIdsRead(BaseModel):
    """Every record removed as a duplicate."""

    article_ids: list[UUID]


# The copies of a group sent besides the kept one, so what one answer can rule on.
_ANSWERED = 19


class DuplicateAnswerCreate(BaseModel):
    """What a person says of the copies of a group; one in neither list is asked again."""

    model_config = ConfigDict(extra="forbid")

    version: str = Field(description="Of the group that was shown.")
    kept_article_id: UUID
    same: list[UUID] = Field(
        max_length=_ANSWERED, description="Copies of the kept record: they are removed."
    )
    different: list[UUID] = Field(
        max_length=_ANSWERED, description="Not copies of the kept record."
    )
    confirmed: list[UUID] = Field(
        default=[],
        max_length=_ANSWERED + 1,
        description="Exactly the records that `DUPLICATE_CONFIRM_NEEDED` named.",
    )

    @model_validator(mode="after")
    def _each_copy_once(self) -> Self:
        copies = [*self.same, *self.different]
        if not 1 <= len(copies) <= _ANSWERED:
            raise ValueError(f"Between 1 and {_ANSWERED} copies are answered at once")
        if len({self.kept_article_id, *copies}) != len(copies) + 1:
            raise ValueError("Each copy is named once, and the kept record is none of them")
        return self


class DuplicateAnswerResult(BaseModel):
    """What was written, and what is left of the group."""

    verdict_ids: list[UUID] = Field(description="For Undo; empty when nothing new was said.")
    removed: int
    enrolled_kept: int = Field(description="Kept records that entered title/abstract screening.")
    remaining: list[DuplicateGroupRead] = Field(description="What is left of it, to ask next.")


class DuplicateConfirmCopy(BaseModel):
    """A record whose data an answer touches: that the data exists, never what it says."""

    article_id: UUID
    title: str
    work: Work | None
    selected: bool
    in_study: bool


class DuplicateConfirmNeeded(BaseModel):
    """The ``details`` of ``DUPLICATE_CONFIRM_NEEDED``."""

    copies: list[DuplicateConfirmCopy]
    kept_may_leave: bool
    """The kept record, then named first in ``copies``, may leave the included ones."""


class DuplicateAnswerRefusalError(BaseModel):
    code: Literal["DUPLICATE_GROUP_CHANGED", "DUPLICATE_CONFIRM_NEEDED"]
    message: str
    details: DuplicateConfirmNeeded | None = Field(
        default=None, description="Of `DUPLICATE_CONFIRM_NEEDED` only."
    )


class DuplicateAnswerRefusalResponse(BaseModel):
    """The 409 body of an answer, declared so the generated client types ``details``."""

    ok: bool = False
    error: DuplicateAnswerRefusalError
    trace_id: str | None = None


class DuplicateUndoCreate(BaseModel):
    """The rulings to take back: those one answer or one Restore returned."""

    model_config = ConfigDict(extra="forbid")

    verdict_ids: list[UUID] = Field(min_length=1, max_length=_ANSWERED)


class DuplicateUndoResult(BaseModel):
    """Pairs that are again as they were."""

    written: int


class DuplicateRestoreCreate(BaseModel):
    """The removed record to bring back."""

    model_config = ConfigDict(extra="forbid")

    article_id: UUID


class DuplicateRestoreResult(BaseModel):
    """The ruling that brought the record back; Undo accepts it."""

    verdict_id: UUID


class DuplicateVerdictCreate(BaseModel):
    """One ruling: ``article_id`` is removed (or judged distinct), ``kept_article_id`` stays.

    The basis is derived by the server from today's metadata, never sent.
    """

    model_config = ConfigDict(extra="forbid")

    article_id: UUID
    kept_article_id: UUID
    verdict: DuplicateVerdictValue

    @model_validator(mode="after")
    def _two_articles(self) -> Self:
        if self.article_id == self.kept_article_id:
            raise ValueError("A record cannot be a duplicate of itself")
        return self


class DuplicateVerdictsCreate(BaseModel):
    """A batch of rulings, applied in order in one transaction."""

    model_config = ConfigDict(extra="forbid")

    items: list[DuplicateVerdictCreate] = Field(min_length=1, max_length=500)


class DuplicateVerdictsResult(BaseModel):
    """Rows written (skips excluded) and kept records enrolled at title/abstract."""

    written: int
    enrolled_kept: int
