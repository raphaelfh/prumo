"""Article progress read model (spec R3): articles ordered by article_id, instances by id."""

from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.schemas.extraction_run import OTHERS_DESCRIPTION, OthersOnRun

ArticleProgressKind = Literal["extraction", "quality_assessment"]


ArticleRunStage = Literal["pending", "extract", "consensus", "finalized"]


class ArticleProgressInstanceRead(BaseModel):
    id: UUID
    entity_type_id: UUID


class ArticleProgressValueRead(BaseModel):
    instance_id: UUID
    field_id: UUID
    value: Any


class ArticleProgressItemRead(BaseModel):
    article_id: UUID
    stage: ArticleRunStage | None = Field(
        description="Stage of the article's current run on this template; null when it has none."
    )
    finished_by_caller: bool = Field(
        description="The caller marked their own work on the current run as finished."
    )
    ready_to_compare: bool | None = Field(
        description="Everybody this article waits for has finished, and consensus has not "
        "started. Told only to whoever may start it; null for everybody else."
    )
    others: OthersOnRun | None = Field(
        description=f"{OTHERS_DESCRIPTION} Null too while the article has no run."
    )
    # Always sent; the factory only makes it optional in the generated type, for an older API.
    published_unanswered: int = Field(
        default_factory=lambda: 0,
        description="Required questions that a published quality assessment has no answer for; 0 "
        "while it is not published, and for extraction, which is not published with one.",
    )
    instances: list[ArticleProgressInstanceRead]
    values: list[ArticleProgressValueRead]


class ArticleProgressRead(BaseModel):
    articles: list[ArticleProgressItemRead]
