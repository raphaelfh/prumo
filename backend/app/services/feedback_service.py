"""Persist a feedback report (outbox).

Forwarding to Linear is enqueued by the caller (the API layer) AFTER the
row is committed — this keeps the service free of any api/worker-layer
imports and guarantees the worker never races an uncommitted row.
"""

import math
from dataclasses import dataclass
from datetime import timedelta
from typing import Literal
from uuid import UUID

from sqlalchemy import extract, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import API_VERSION, settings
from app.core.logging import get_logger
from app.models.feedback import FeedbackAttachment, FeedbackReport
from app.schemas.feedback import FeedbackCreate
from app.services.advisory_locks import take_advisory_xact_lock

logger = get_logger(__name__)

#: How many new reports an AI tool may send for one person within ``MCP_WINDOW``.
MCP_DAILY_LIMIT = 10
MCP_WINDOW = timedelta(hours=24)
# The right half of the advisory lock key; the left half is the user.
_MCP_REPORT_LOCK = UUID("7c1e5a52-3f0b-4d8e-9a41-5b2f6c0d8e13")


class FeedbackDailyLimitError(Exception):
    """The person's AI tool has sent ``MCP_DAILY_LIMIT`` reports within ``MCP_WINDOW``."""

    def __init__(self, retry_after_seconds: int):
        super().__init__(f"daily feedback limit reached; retry in {retry_after_seconds} s")
        self.retry_after_seconds = retry_after_seconds


@dataclass(frozen=True, slots=True)
class McpFeedback:
    report_id: UUID
    #: False when an identical report was already there and nothing was stored.
    created: bool


class FeedbackService:
    def __init__(self, db: AsyncSession, user_id: str | UUID):
        self.db = db
        self._user_uuid: UUID | None = None
        if isinstance(user_id, UUID):
            self._user_uuid = user_id
        else:
            try:
                self._user_uuid = UUID(str(user_id))
            except ValueError:
                self._user_uuid = None  # test tokens like "test-user-id"

    async def create_report(self, payload: FeedbackCreate) -> FeedbackReport:
        ctx = payload.context
        # Defense-in-depth: a caller may only reference blobs under their
        # own storage prefix (mirrors the feedback-media bucket RLS), and
        # attachments must respect the configured size caps. The endpoint
        # maps the resulting ValueError to a 400.
        uid_prefix = f"{self._user_uuid}/" if self._user_uuid is not None else None
        size_cap = {
            "image": settings.FEEDBACK_MAX_IMAGE_BYTES,
            "video": settings.FEEDBACK_MAX_VIDEO_BYTES,
        }
        for att in payload.attachments:
            if uid_prefix is not None and not att.storage_key.startswith(uid_prefix):
                raise ValueError("attachment storage_key must live under the caller's own prefix")
            cap = size_cap.get(att.kind)
            if att.size_bytes is not None and cap is not None and att.size_bytes > cap:
                raise ValueError(f"attachment exceeds the {att.kind} size limit")
        report = FeedbackReport(
            user_id=self._user_uuid,
            type=payload.type,
            severity=payload.severity,
            summary=payload.summary,
            description=payload.description.strip(),
            url=ctx.url,
            route=ctx.route,
            user_agent=ctx.user_agent,
            viewport_size=ctx.viewport_size,
            project_id=ctx.project_id,
            article_id=ctx.article_id,
            app_version=ctx.app_version,
            forward_status="pending",
        )
        for att in payload.attachments:
            report.attachments.append(
                FeedbackAttachment(
                    kind=att.kind,
                    storage_key=att.storage_key,
                    content_type=att.content_type,
                    size_bytes=att.size_bytes,
                    forward_status="pending",
                )
            )
        self.db.add(report)
        await self.db.flush()  # populate report.id
        logger.info(
            "feedback_report_created",
            report_id=str(report.id),
            type=report.type,
            # Count the input payload, not report.attachments: the latter is a
            # lazy relationship and reading it post-flush triggers a sync IO
            # load that raises MissingGreenlet under the async session when the
            # collection wasn't initialized (i.e. no attachments).
            attachments=len(payload.attachments),
        )
        return report

    async def create_mcp_report(
        self, *, type: Literal["bug", "suggestion"], summary: str, description: str
    ) -> McpFeedback:
        """Store a report sent by an AI tool; flushes, never commits.

        An identical report within ``MCP_WINDOW`` is answered with the stored one.
        Otherwise the report past ``MCP_DAILY_LIMIT`` raises
        ``FeedbackDailyLimitError``. The lock makes both checks hold across
        concurrent calls until the caller commits.
        """
        if self._user_uuid is None:
            raise ValueError("a report from an AI tool needs a user")
        summary, description = summary.strip(), description.strip()
        await take_advisory_xact_lock(self.db, self._user_uuid, _MCP_REPORT_LOCK)
        recent = (
            FeedbackReport.user_id == self._user_uuid,
            FeedbackReport.source == "mcp",
            FeedbackReport.created_at > func.now() - MCP_WINDOW,
        )
        duplicate = await self.db.scalar(
            select(FeedbackReport.id)
            .where(
                *recent,
                FeedbackReport.type == type,
                FeedbackReport.summary == summary,
                FeedbackReport.description == description,
            )
            .limit(1)
        )
        if duplicate is not None:
            return McpFeedback(report_id=duplicate, created=False)
        # The oldest report in the window is the next to leave it.
        sent, seconds_left = (
            await self.db.execute(
                select(
                    func.count(),
                    extract("epoch", func.min(FeedbackReport.created_at) + MCP_WINDOW - func.now()),
                ).where(*recent)
            )
        ).one()
        if sent >= MCP_DAILY_LIMIT:
            raise FeedbackDailyLimitError(max(1, math.ceil(seconds_left)))
        report = FeedbackReport(
            user_id=self._user_uuid,
            type=type,
            summary=summary,
            description=description,
            source="mcp",
            app_version=API_VERSION,
            forward_status="pending",
        )
        self.db.add(report)
        await self.db.flush()  # populate report.id
        logger.info(
            "feedback_report_created",
            report_id=str(report.id),
            type=report.type,
            source=report.source,
        )
        return McpFeedback(report_id=report.id, created=True)
