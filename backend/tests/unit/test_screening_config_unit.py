"""Screening config: pure helpers, schema bounds, and the handler coroutines called directly.

Handler lines driven through httpx ASGITransport register no coverage, so each
branch of the endpoints is called here with ``ScreeningConfigService`` patched.
"""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest

from app.api.v1.endpoints import screening as endpoint
from app.schemas.screening import ScreeningConfigRead
from app.schemas.screening_ai import ScreeningAiConfigRead, ScreeningAiPhaseConfigRead

PROJECT = uuid4()
CALLER = uuid4()

_get = endpoint.get_screening_config.__wrapped__


def _config() -> ScreeningConfigRead:
    return ScreeningConfigRead(
        reviewer_count=2,
        full_text_reviewer_count=None,
        full_text_enrolled=0,
        reviewer_capable=3,
        enrolled=1,
        can_manage=True,
        can_review=True,
        can_arbitrate=True,
        exclusion_reasons=[],
        title_abstract_decides="two_people",
        full_text_decides="none",
        ai=ScreeningAiConfigRead(
            title_abstract=ScreeningAiPhaseConfigRead(
                match=False, shows="after", checking=False, accepted=False
            )
        ),
    )


@pytest.fixture
def service(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    instance = MagicMock()
    instance.read = AsyncMock(return_value=_config())
    monkeypatch.setattr(endpoint, "ScreeningConfigService", MagicMock(return_value=instance))
    return instance


def _request() -> SimpleNamespace:
    return SimpleNamespace(state=SimpleNamespace(trace_id="trace-1"))


async def test_get_config_handler_returns_the_config(service: MagicMock) -> None:
    result = await _get(_request(), PROJECT, AsyncMock(), CALLER)

    assert result.ok is True
    assert result.data == _config()
    assert result.trace_id == "trace-1"
    service.read.assert_awaited_once_with(PROJECT, CALLER)
