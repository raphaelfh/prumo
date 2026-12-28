"""Endpoint contract test. The service is patched so this asserts HTTP
shape + status + validation without a DB."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import UUID

import pytest

from app.worker.off_loop import QueueNotAnsweringError
from app.worker.tasks.feedback_tasks import forward_feedback_to_linear_task


def _body(**kw):
    base = {
        "type": "bug",
        "severity": "high",
        "description": "The PDF viewer renders blank on the extraction screen.",
        "context": {"url": "https://app/x", "route": "/projects/p/extraction"},
        "attachments": [],
    }
    base.update(kw)
    return base


@pytest.mark.asyncio
async def test_post_feedback_returns_202_and_report_id(client) -> None:
    fake_report = SimpleNamespace(id=UUID("11111111-1111-1111-1111-111111111111"))
    with (
        patch(
            "app.api.v1.endpoints.feedback.FeedbackService.create_report",
            new=AsyncMock(return_value=fake_report),
        ),
        patch("app.api.v1.endpoints.feedback.publish", new=AsyncMock()) as publish,
    ):
        res = await client.post("/api/v1/feedback", json=_body())
    assert res.status_code == 202, res.text
    body = res.json()
    assert body["ok"] is True
    assert body["data"]["report_id"] == "11111111-1111-1111-1111-111111111111"
    publish.assert_awaited_once_with(
        forward_feedback_to_linear_task, ("11111111-1111-1111-1111-111111111111",)
    )


@pytest.mark.asyncio
async def test_a_report_that_cannot_be_queued_is_still_accepted(client) -> None:
    """The report is stored by then: an error would invite the person to send it again."""
    fake_report = SimpleNamespace(id=UUID("11111111-1111-1111-1111-111111111111"))
    with (
        patch(
            "app.api.v1.endpoints.feedback.FeedbackService.create_report",
            new=AsyncMock(return_value=fake_report),
        ),
        patch(
            "app.api.v1.endpoints.feedback.publish",
            new=AsyncMock(side_effect=QueueNotAnsweringError),
        ),
        patch("app.api.v1.endpoints.feedback.logger") as logger,
    ):
        res = await client.post("/api/v1/feedback", json=_body())
    assert res.status_code == 202, res.text
    assert res.json()["data"]["report_id"] == "11111111-1111-1111-1111-111111111111"
    logger.error.assert_called_once()


@pytest.mark.asyncio
async def test_post_feedback_validation_error_422(client) -> None:
    res = await client.post("/api/v1/feedback", json=_body(description="short"))
    assert res.status_code == 422
