"""Result model of the ``send_feedback`` MCP tool."""

from typing import Literal
from uuid import UUID

from pydantic import BaseModel


class McpFeedbackSent(BaseModel):
    # ``already_received``: the same report was sent within the last day.
    status: Literal["received", "already_received"]
    report_id: UUID
