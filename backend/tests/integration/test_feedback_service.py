"""Integration tests for FeedbackService.

Uses the real db_session. The ``create_report`` tests leave user_id null (the
test token sub isn't a real UUID) to avoid the auth.users FK. The
``create_mcp_report`` tests use seeded users: its duplicate check and daily
limit are per user."""

from datetime import timedelta
from uuid import UUID

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError

from app.core.config import API_VERSION
from app.models.feedback import FeedbackReport
from app.schemas.feedback import FeedbackCreate
from app.services.feedback_service import (
    MCP_DAILY_LIMIT,
    FeedbackDailyLimitError,
    FeedbackService,
    McpFeedback,
)
from tests.integration.conftest import SEED

pytestmark = pytest.mark.integration


def _payload(**kw):
    base = {
        "type": "bug",
        "severity": "high",
        "description": "The PDF viewer renders blank on the extraction screen.",
        "context": {"url": "https://app/x", "route": "/projects/p/extraction"},
        "attachments": [
            {
                "kind": "image",
                "storage_key": "u/x.webp",
                "content_type": "image/webp",
                "size_bytes": 10,
            }
        ],
    }
    base.update(kw)
    return FeedbackCreate(**base)


async def test_create_report_persists(db_session) -> None:
    service = FeedbackService(db=db_session, user_id="not-a-uuid")
    report = await service.create_report(_payload())
    await db_session.flush()

    fetched = (
        await db_session.execute(select(FeedbackReport).where(FeedbackReport.id == report.id))
    ).scalar_one()
    assert fetched.type == "bug"
    assert fetched.route == "/projects/p/extraction"
    assert fetched.forward_status == "pending"
    assert len(fetched.attachments) == 1


async def test_create_report_persists_without_attachments(db_session) -> None:
    """Regression: a report with no attachments must not trigger a post-flush
    lazy-load of the ``attachments`` relationship (raises MissingGreenlet under
    the async session). Reproduces the prod 500 caught by the post-deploy smoke
    test — the common case (text-only feedback) had no test coverage because
    ``_payload`` always carried one attachment.
    """
    service = FeedbackService(db=db_session, user_id="not-a-uuid")
    report = await service.create_report(_payload(attachments=[]))
    await db_session.flush()

    fetched = (
        await db_session.execute(select(FeedbackReport).where(FeedbackReport.id == report.id))
    ).scalar_one()
    assert fetched.type == "bug"
    assert fetched.forward_status == "pending"
    assert len(fetched.attachments) == 0


async def test_rejects_foreign_storage_key(db_session) -> None:
    uid = "11111111-1111-1111-1111-111111111111"
    service = FeedbackService(db=db_session, user_id=uid)
    payload = _payload(
        attachments=[
            {
                "kind": "image",
                "storage_key": "22222222-2222-2222-2222-222222222222/x.webp",
                "content_type": "image/webp",
                "size_bytes": 10,
            },
        ]
    )
    with pytest.raises(ValueError):
        await service.create_report(payload)


async def test_rejects_oversized_attachment(db_session) -> None:
    uid = "11111111-1111-1111-1111-111111111111"
    service = FeedbackService(db=db_session, user_id=uid)
    payload = _payload(
        attachments=[
            {
                "kind": "video",
                "storage_key": f"{uid}/big.webm",
                "content_type": "video/webm",
                "size_bytes": 99_999_999,
            },
        ]
    )
    with pytest.raises(ValueError):
        await service.create_report(payload)


# --- reports sent by an AI tool ------------------------------------------------


async def _send(db_session, user_id: UUID | None = None, **kw) -> McpFeedback:
    service = FeedbackService(db=db_session, user_id=user_id or SEED.primary_profile)
    report = {
        "type": "bug",
        "summary": "Export fails",
        "description": "The export stops at the last step.",
        **kw,
    }
    return await service.create_mcp_report(**report)


async def _fill_the_limit(db_session) -> list[McpFeedback]:
    return [await _send(db_session, summary=f"Problem {n}") for n in range(MCP_DAILY_LIMIT)]


async def _backdate(db_session, report_id: UUID, age: timedelta) -> None:
    await db_session.execute(
        update(FeedbackReport)
        .where(FeedbackReport.id == report_id)
        .values(created_at=func.now() - age)
    )


async def _count(db_session, user_id: UUID | None = None) -> int:
    return await db_session.scalar(
        select(func.count())
        .select_from(FeedbackReport)
        .where(FeedbackReport.user_id == (user_id or SEED.primary_profile))
    )


async def test_mcp_report_is_stored_with_its_source(db_session) -> None:
    sent = await _send(db_session)

    row = await db_session.get(FeedbackReport, sent.report_id)
    await db_session.refresh(row)
    assert sent.created is True
    assert row.source == "mcp"
    assert row.user_id == SEED.primary_profile
    assert (row.type, row.summary) == ("bug", "Export fails")
    assert row.description == "The export stops at the last step."
    assert row.app_version == API_VERSION
    assert row.forward_status == "pending"
    for name in ("project_id", "article_id", "url", "route", "user_agent", "severity"):
        assert getattr(row, name) is None, name


async def test_app_report_defaults_to_in_app(db_session) -> None:
    service = FeedbackService(db=db_session, user_id="not-a-uuid")
    report = await service.create_report(_payload(attachments=[]))

    await db_session.refresh(report)
    assert report.source == "in_app"


async def test_identical_mcp_report_within_a_day_is_the_same_report(db_session) -> None:
    first = await _send(db_session)
    second = await _send(db_session, description="  The export stops at the last step.\n")

    assert second == McpFeedback(report_id=first.report_id, created=False)
    assert await _count(db_session) == 1


@pytest.mark.parametrize(
    "change",
    [
        {"type": "suggestion"},
        {"summary": "Import fails"},
        {"description": "The export stops at the first step."},
    ],
)
async def test_a_different_type_or_text_is_a_new_report(db_session, change) -> None:
    first = await _send(db_session)
    second = await _send(db_session, **change)

    assert second.created is True
    assert second.report_id != first.report_id


async def test_an_old_identical_report_is_not_a_duplicate(db_session) -> None:
    first = await _send(db_session)
    await _backdate(db_session, first.report_id, timedelta(hours=25))

    second = await _send(db_session)

    assert second.created is True
    assert second.report_id != first.report_id


async def test_eleventh_mcp_report_in_a_day_is_refused(db_session) -> None:
    sent = await _fill_the_limit(db_session)
    await _backdate(db_session, sent[0].report_id, timedelta(hours=23))

    with pytest.raises(FeedbackDailyLimitError) as refused:
        await _send(db_session, summary="One too many")

    assert 3500 <= refused.value.retry_after_seconds <= 3600
    assert await _count(db_session) == MCP_DAILY_LIMIT


async def test_a_report_leaving_the_window_frees_the_limit(db_session) -> None:
    sent = await _fill_the_limit(db_session)
    await _backdate(db_session, sent[0].report_id, timedelta(hours=25))

    assert (await _send(db_session, summary="One more")).created is True


async def test_an_identical_app_report_is_not_a_duplicate(db_session) -> None:
    service = FeedbackService(db=db_session, user_id=SEED.primary_profile)
    app_report = await service.create_report(
        _payload(
            summary="Export fails",
            description="The export stops at the last step.",
            attachments=[],
        )
    )

    sent = await _send(db_session)

    assert sent.created is True
    assert sent.report_id != app_report.id


async def test_app_reports_do_not_count_toward_the_mcp_limit(db_session) -> None:
    service = FeedbackService(db=db_session, user_id=SEED.primary_profile)
    for _ in range(MCP_DAILY_LIMIT):
        await service.create_report(_payload(attachments=[]))

    assert (await _send(db_session)).created is True


async def test_a_duplicate_at_the_limit_is_answered_not_refused(db_session) -> None:
    sent = await _fill_the_limit(db_session)

    again = await _send(db_session, summary="Problem 0")

    assert again == McpFeedback(report_id=sent[0].report_id, created=False)


async def test_another_user_has_their_own_limit(db_session) -> None:
    await _fill_the_limit(db_session)

    theirs = await _send(db_session, user_id=SEED.reviewer_profile, summary="Problem 0")

    assert theirs.created is True
    assert await _count(db_session, SEED.reviewer_profile) == 1


async def test_mcp_report_needs_a_user(db_session) -> None:
    service = FeedbackService(db=db_session, user_id="not-a-uuid")

    with pytest.raises(ValueError):
        await service.create_mcp_report(type="bug", summary="Export fails", description="x" * 10)


async def test_source_check_refuses_other_values(db_session) -> None:
    db_session.add(FeedbackReport(type="bug", description="x", source="email"))

    with pytest.raises(IntegrityError, match="ck_feedback_reports_source_check"):
        await db_session.flush()
