"""The article scope an extraction, quality or export consumer works on."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

ArticleScopeName = Literal["included", "all", "external"]


class ArticleScopeRead(BaseModel):
    """Article ids in a scope. Outcomes only: no decision, reviewer or conflict."""

    scope: ArticleScopeName
    ids: list[UUID] = Field(description="Article ids in the scope, sorted.")
    count: int = Field(description="Length of ``ids``.")
    screening: Literal["configured", "unconfigured"] = Field(
        description="``unconfigured`` while title/abstract screening has no reviewer count."
    )
    awaiting_full_text: int = Field(
        description="Reports whose title/abstract outcome is include or maybe and that are "
        "not yet in full text; 0 with full text off."
    )
    external_selected: int = Field(
        description="Active, live external selections, overlaps included; the selector "
        "offers the external scope when above zero."
    )
