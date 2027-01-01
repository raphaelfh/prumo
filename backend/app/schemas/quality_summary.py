"""Read models of the quality summary (spec 5.10). All fields required."""

from __future__ import annotations

from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

Tone = Literal["high", "unclear", "low", "none"]


class QualityCell(BaseModel):
    label: str | None
    tone: Tone = Field(description="Traffic-light tone of the label, decided by the server.")


class QualitySummaryRow(BaseModel):
    article_id: UUID
    label: str
    cells: list[QualityCell] = Field(description="One per entry of `domains`.")
    overalls: list[QualityCell] = Field(description="One per entry of `overall_labels`.")


class QualitySummaryRead(BaseModel):
    """Finalized consensus appraisal of the reports in scope, as the export lays it out."""

    template_id: UUID | None
    template_name: str | None
    instrument: str | None
    status: Literal["ready", "no_template", "no_reports"]
    traffic_light: bool = Field(
        description="True for PROBAST, PROBAST+AI and QUADAS-2: the plot is offered."
    )
    scope: Literal["included", "all", "external"]
    in_scope: int
    domains: list[str]
    overall_labels: list[str] = Field(
        description="Column names of the overall judgments: the template's derived "
        "overalls, else the tool's own recorded overall judgment, else the worst-case `Overall`."
    )
    rows: list[QualitySummaryRow]
    truncated: bool = Field(
        description="True when more rows existed than the response cap; `rows` is the first of them."
    )
