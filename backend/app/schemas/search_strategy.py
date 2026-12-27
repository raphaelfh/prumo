"""The search strategy of a project, document versions 1 and 2.

A slice that adds a field raises ``version``: the code before it forbids unknown keys.
Version 2 is a document with a peer review; one without stays version 1, and is dumped
as the code before it reads it.
No validation message repeats the text it refuses.
"""

import re
import unicodedata
from datetime import date, datetime
from typing import Annotated, Any, Literal, Self, TypeVar, cast

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    GetCoreSchemaHandler,
    StringConstraints,
    model_validator,
)
from pydantic_core import CoreSchema

from app.schemas.common import KnownKeysOnly
from app.schemas.project_protocol import PicotsSlotKey
from app.schemas.search_run import Label, Note, QueryText, not_after_tomorrow
from app.utils.opaque_cursor import INT4_MAX

# Above the largest document the bounds allow (about 1.1 MB).
MAX_STRATEGY_BODY_BYTES = 2_000_000
# The years a date limit may name; PubMed text uses them as the open ends of a range.
FIRST_YEAR = 1800
LAST_YEAR = 3000

_PMID = re.compile(r"[1-9][0-9]{0,8}")
_DOI = re.compile(r'10\.[0-9]{4,9}/[^\s"\[\]]{1,200}')


def _has_control(value: str) -> bool:
    # Control characters (U+0000 with them), lone surrogates and line separators.
    return any(unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in value)


def _one_line(value: str, limit: int) -> str:
    """``value`` trimmed, or a ``ValueError``: one line of 1 to ``limit`` characters."""
    if _has_control(value):
        raise ValueError("Control characters and line breaks are not allowed")
    value = value.strip()
    if not 1 <= len(value) <= limit:
        raise ValueError(f"Write 1 to {limit} characters")
    return value


def _searchable(value: str) -> str:
    """A term or heading: spaces collapsed, and nothing that would end its quotes or tag."""
    if not _has_control(value):
        value = " ".join(value.split())
    value = _one_line(value, 200)
    if not any(char.isalnum() for char in value):
        raise ValueError("Write at least one letter or digit")
    if any(char in value for char in '"[]'):
        raise ValueError("Quotation marks and square brackets are not allowed")
    return value


def _nearby_words(value: str) -> str:
    if "*" in value:
        raise ValueError("A nearby term takes no *")
    if sum(any(char.isalnum() for char in word) for word in value.split()) < 2:
        raise ValueError("A nearby term needs two words or more")
    return value


def _three_or_more(value: str) -> str:
    if len(value) < 3:
        raise ValueError("Write 3 characters or more")
    return value


def _reason(value: str) -> str:
    return _one_line(value, 300)


_Value = TypeVar("_Value")


def _distinct(values: list[_Value]) -> list[_Value]:
    if len(set(values)) != len(values):
        raise ValueError("Each value may be listed once")
    return values


class _UnnamedTagError:
    """A union's error for an unknown or missing tag, without the tag that was sent.

    Goes after ``Field(discriminator=...)``. ``pydantic.Discriminator`` drops a custom
    error when it names a field, and a callable one drops the mapping from OpenAPI.
    """

    def __init__(self, message: str) -> None:
        self._message = message

    def __get_pydantic_core_schema__(
        self, source: Any, handler: GetCoreSchemaHandler
    ) -> CoreSchema:
        schema = handler(source)
        # A union built before is handed back as a reference to it. One whose choices are not
        # built yet is still a plain union, which hands its custom error on when it is tagged.
        union = cast(dict[str, Any], handler.resolve_ref_schema(schema))
        union["custom_error_type"] = "unknown_tag"
        union["custom_error_message"] = self._message
        return schema


TermText = Annotated[str, AfterValidator(_searchable)]
Heading = TermText
Reason = Annotated[str, AfterValidator(_reason)]


class MeshTerm(KnownKeysOnly):
    """A MeSH heading; ``narrower`` also searches the headings below it."""

    kind: Literal["mesh"]
    heading: Heading
    descriptor: Annotated[str, StringConstraints(pattern=r"^D[0-9]{6,9}$")]
    narrower: bool = True


class WordTerm(KnownKeysOnly):
    """A word or phrase searched in titles and abstracts."""

    kind: Literal["word"]
    text: TermText


class NearbyTerm(KnownKeysOnly):
    """Words searched next to each other, in any order."""

    kind: Literal["nearby"]
    text: Annotated[TermText, AfterValidator(_nearby_words)]


Term = Annotated[
    MeshTerm | WordTerm | NearbyTerm,
    Field(discriminator="kind"),
    _UnnamedTagError("The kind of a term is mesh, word or nearby"),
]


ConceptId = Annotated[str, Field(pattern=r"^[a-z0-9-]{1,36}$")]


class Concept(KnownKeysOnly):
    """One block of the strategy: its terms are alternatives of each other."""

    id: ConceptId
    name: Label
    element: PicotsSlotKey | None = None
    terms: list[Term] = Field(max_length=100)


class DateLimit(KnownKeysOnly):
    """A limit on the publication date, open on one side at most."""

    from_date: date | None = None
    to_date: date | None = None
    reason: Reason

    @model_validator(mode="after")
    def _a_range_in_order(self) -> Self:
        if self.from_date is None and self.to_date is None:
            raise ValueError("Send from_date, to_date or both")
        if self.from_date and self.to_date and self.from_date > self.to_date:
            raise ValueError("from_date is after to_date")
        for day in (self.from_date, self.to_date):
            if day and not FIRST_YEAR <= day.year <= LAST_YEAR:
                raise ValueError(f"A date is in the years {FIRST_YEAR} to {LAST_YEAR}")
        return self


Language = Literal[
    "english",
    "portuguese",
    "spanish",
    "french",
    "german",
    "italian",
    "chinese",
    "japanese",
    "korean",
    "russian",
    "polish",
    "turkish",
]
PublicationType = Literal[
    "Randomized Controlled Trial",
    "Controlled Clinical Trial",
    "Clinical Trial",
    "Multicenter Study",
    "Comparative Study",
    "Observational Study",
    "Validation Study",
    "Systematic Review",
    "Meta-Analysis",
    "Review",
    "Case Reports",
    "Guideline",
]


class LanguageLimit(KnownKeysOnly):
    """A limit on the language of publication."""

    languages: Annotated[list[Language], AfterValidator(_distinct)] = Field(
        min_length=1, max_length=12
    )
    reason: Reason


class TypeLimit(KnownKeysOnly):
    """A limit on the publication type."""

    types: Annotated[list[PublicationType], AfterValidator(_distinct)] = Field(
        min_length=1, max_length=12
    )
    reason: Reason


class HumansLimit(KnownKeysOnly):
    """Leaves out the records that are about animals only."""

    reason: Reason


class Limits(KnownKeysOnly):
    """The limits of the strategy, each with the reason for it."""

    dates: DateLimit | None = None
    languages: LanguageLimit | None = None
    types: TypeLimit | None = None
    humans: HumansLimit | None = None


class KnownArticle(KnownKeysOnly):
    """An article the search is expected to find."""

    kind: Literal["pmid", "doi"]
    value: str

    @model_validator(mode="after")
    def _an_identifier_of_its_kind(self) -> Self:
        pattern = _PMID if self.kind == "pmid" else _DOI
        # A DOI has no case; one spelling is stored, and it is the one checked: lower-casing
        # can lengthen a text, and what is stored must be read back.
        value = self.value.lower()
        if _has_control(value) or not pattern.fullmatch(value):
            raise ValueError("Not a PMID or DOI of the kind sent")
        self.value = value
        return self


class ReusedSource(KnownKeysOnly):
    """A published strategy or filter that this one builds on."""

    kind: Literal["strategy", "filter"]
    note: Note
    reference: Note


def _reviewer_name(value: str) -> str:
    return _one_line(value, 200)


# The bounds are checked after the trim, so they are only declared here.
ReviewerName = Annotated[
    str,
    AfterValidator(_reviewer_name),
    Field(json_schema_extra={"minLength": 1, "maxLength": 200}),
]
ReviewNote = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=1_000, pattern=r"^[^\x00]*$"),
]


class PeerReview(KnownKeysOnly):
    """Who reviewed the query, when, and the query they read."""

    name: ReviewerName
    reviewed_on: Annotated[date, AfterValidator(not_after_tomorrow)]
    note: ReviewNote | None = None
    query_text: QueryText


def _unique_articles(articles: list[KnownArticle]) -> list[KnownArticle]:
    _distinct([(article.kind, article.value) for article in articles])
    return articles


KnownArticles = Annotated[list[KnownArticle], AfterValidator(_unique_articles)]


class _Document(KnownKeysOnly):
    """What both modes of a strategy carry."""

    version: Literal[1, 2]
    # Left out when there is none: a version 1 document is dumped as an older prumo reads it.
    peer_review: PeerReview | None = Field(default=None, exclude_if=lambda review: review is None)

    @model_validator(mode="after")
    def _version_of_its_shape(self) -> Self:
        if (self.version == 2) != (self.peer_review is not None):
            raise ValueError(
                "A document with a peer review is version 2, and one without is version 1"
            )
        return self


class BlocksStrategy(_Document):
    """A strategy built from concepts: PubMed text is printed from it."""

    mode: Literal["blocks"]
    concepts: list[Concept] = Field(max_length=10)
    limits: Limits = Limits()
    known_articles: KnownArticles = Field(max_length=20)
    reused: list[ReusedSource] = Field(max_length=10)

    @model_validator(mode="after")
    def _one_concept_per_id(self) -> Self:
        _distinct([concept.id for concept in self.concepts])
        return self


class TextStrategy(_Document):
    """A strategy written as PubMed text."""

    mode: Literal["text"]
    query_text: QueryText
    limits_note: Note | None = None
    known_articles: KnownArticles = Field(max_length=20)
    reused: list[ReusedSource] = Field(max_length=10)


StrategyDocument = Annotated[
    BlocksStrategy | TextStrategy,
    Field(discriminator="mode"),
    _UnnamedTagError("The mode of a strategy is blocks or text"),
]


class StrategySave(KnownKeysOnly):
    """A save of the whole document."""

    row_version: int | None = Field(
        ge=1,
        le=INT4_MAX,
        description="The version this edit started from; null for the first save.",
    )
    document: StrategyDocument


class ProtocolLimitFields(BaseModel):
    """The strategy's limits as the protocol's text fields; null where it sets none."""

    search_date_from: str | None = None
    search_date_to: str | None = None
    language_restrictions: str | None = None


class StrategyRead(BaseModel):
    """The saved strategy."""

    row_version: int
    document: StrategyDocument
    query_text: str = Field(description='The PubMed query; "" when there is nothing to search.')
    updated_at: datetime
    updated_by_name: str | None
    # A factory: the generated type leaves it optional, so an older answer still fits.
    protocol_fields: ProtocolLimitFields | None = Field(
        default_factory=lambda: None,
        description="The limits as the protocol would write them.",
    )


class ConceptProposal(BaseModel):
    """A concept the protocol suggests; it has no terms until a person adds them."""

    element: PicotsSlotKey
    name: str = Field(description="The element's name for the review type.")
    description: str = Field(description="The protocol's own text, empty when it has none.")
    suggested: bool = Field(description="Whether the concept starts switched on.")


class StrategyPageRead(BaseModel):
    """What the strategy page starts from."""

    strategy: StrategyRead | None
    concepts: list[ConceptProposal]
    keywords: list[str]
    can_review: bool = Field(description="Whether the caller may save.")


class MeshSearch(KnownKeysOnly):
    """A word to look for in the names of MeSH headings."""

    text: Annotated[TermText, AfterValidator(_three_or_more)]


class MeshHeadingQuery(KnownKeysOnly):
    """The name of a MeSH heading, in any case."""

    heading: Heading


class MeshHeadingHit(BaseModel):
    """A MeSH heading and its descriptor."""

    model_config = ConfigDict(from_attributes=True)

    descriptor: str
    heading: str


class MeshHeadingsRead(BaseModel):
    """The headings that match, in NLM's order, at most 10."""

    headings: list[MeshHeadingHit]


class MeshHeadingRead(MeshHeadingHit):
    """A heading that exists, with the other names MeSH gives it."""

    synonyms: list[str]


class TermCountsRequest(KnownKeysOnly):
    """Terms to count, each on its own."""

    terms: list[Term] = Field(min_length=1, max_length=5)


class TermCount(BaseModel):
    """How many records PubMed has for one term."""

    status: Literal["counted", "failed", "not_counted"] = Field(
        description="not_counted: the quota or the time ended first."
    )
    count: int | None
    skipped: bool = Field(
        description="PubMed does not have this phrase or heading, and leaves it out of a query."
    )


class TermCountsRead(BaseModel):
    """One count per term, in the order asked."""

    counts: list[TermCount]


class KnownArticlesCheck(KnownKeysOnly):
    """Test the known articles of the saved strategy."""

    strategy_version: int = Field(
        ge=1, le=INT4_MAX, description="The saved version that is on screen."
    )


class ConceptCountsRequest(KnownKeysOnly):
    """Count one concept of the saved strategy."""

    strategy_version: int = Field(
        ge=1, le=INT4_MAX, description="The saved version that is on screen."
    )
    concept_id: ConceptId


class ConceptCounts(BaseModel):
    """How many records PubMed has for one concept, and for the query without it."""

    count: int | None = Field(
        description="The concept alone, without the limits; null when PubMed did not answer."
    )
    without: int | None = Field(
        description="The query without this concept, with the limits; null when fewer than "
        "three concepts have a term, or when PubMed did not answer."
    )


KnownArticleStatus = Literal["found", "missed", "not_in_pubmed", "not_tested"]


class KnownArticleRead(BaseModel):
    """Whether the query finds one known article."""

    kind: Literal["pmid", "doi"]
    value: str
    pmid: str | None
    status: KnownArticleStatus
    missed_by: list[str] = Field(
        description="Ids of the concepts that do not find it; empty in text mode."
    )
    missed_by_limits: bool


class KnownArticlesRead(BaseModel):
    """The known articles of the strategy, in its order."""

    articles: list[KnownArticleRead]
    checked_at: datetime
