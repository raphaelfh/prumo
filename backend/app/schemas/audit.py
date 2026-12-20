"""Audit log read models (decision 10): no raw payloads, ever.

The model lists exactly what a manager may read: who, via which connected
client, what, the outcome and a target label. `input`, `before`, `after`,
`request_id` and token ids are not fields, so no code path can leak them.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field


class AuditEntryRead(BaseModel):
    id: UUID
    occurred_at: datetime
    source: Literal["agent", "ai"]
    actor_name: str | None
    via: str | None = Field(description="Name of the connected client's token, when there was one.")
    action: str = Field(description="The tool for an agent row, the pass kind for an AI row.")
    outcome: str
    error_code: str | None
    target_label: str | None = Field(description="Name of the template the action touched.")
    provider: str | None
    model: str | None
    prompt_tokens: int | None
    completion_tokens: int | None


class AuditPageRead(BaseModel):
    items: list[AuditEntryRead]
    total: int
    limit: int
    offset: int
