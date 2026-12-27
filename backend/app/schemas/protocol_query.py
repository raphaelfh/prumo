"""The query the protocol holds, as the search and protocol pages read it."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.search_strategy import ProtocolLimitFields, StrategyDocument

ProtocolQueryOrigin = Literal["saved", "typed", "none"]


class ProtocolQueryRead(BaseModel):
    """Which query the protocol's search text holds, and where it came from."""

    origin: ProtocolQueryOrigin = Field(
        description="``saved``: the text holds a strategy of this project; ``typed``: it holds "
        "none; ``none``: the text is blank."
    )
    query_text: str | None = Field(description="Null unless ``saved``, like the next two.")
    strategy_version: int | None
    document: StrategyDocument | None
    saved_at: datetime | None = Field(
        description="When it was saved to the protocol; null for the working strategy, which "
        "nobody saved there."
    )
    saved_by_name: str | None
    written: ProtocolLimitFields | None = Field(
        description="The limits of ``document`` as the protocol's text fields; null unless "
        "``saved``."
    )
    databases: list[str] = Field(description="The databases the protocol names.")
    protocol_text: str = Field(description='The protocol\'s search text; "" when blank.')
    protocol_version: int | None = Field(
        description="The protocol version that wrote the text; null before any version, and "
        "when the text was changed outside the versions."
    )
    question_changed: bool = Field(
        description="A later version changed the review question or a PICOTS element. False "
        "unless ``saved``."
    )
