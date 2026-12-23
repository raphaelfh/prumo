"""A Zotero key in a body the endpoint refuses is in no answer, log line or span."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from typing import Any
from unittest.mock import AsyncMock, MagicMock
from uuid import uuid4

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from logfire.testing import CaptureLogfire
from sqlalchemy.ext.asyncio import AsyncSession
from structlog.testing import capture_logs

from app.core.deps import get_db, get_supabase
from app.core.security import TokenPayload, get_current_user
from app.llm.observability import instrument_api
from app.main import create_app
from app.schemas import zotero
from app.utils.rate_limiter import limiter

_KEY = "ZOTERO-SECRET-KEY-5b2e"


@pytest_asyncio.fixture
async def traced(capfire: CaptureLogfire) -> AsyncIterator[AsyncClient]:
    del capfire  # requested first: the tracing below must report to it
    limiter.reset()
    app = create_app()
    app.dependency_overrides[get_db] = lambda: AsyncMock(spec=AsyncSession)
    app.dependency_overrides[get_supabase] = lambda: MagicMock()
    app.dependency_overrides[get_current_user] = lambda: TokenPayload(
        sub=str(uuid4()), email="a@b.test", role="authenticated", aal="aal1"
    )
    with instrument_api(app):
        transport = ASGITransport(app=app, raise_app_exceptions=False)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            yield client


@pytest.mark.parametrize(
    ("body", "fields"),
    [
        ({"apiKey": _KEY, "libraryType": "user"}, "zoteroUserId"),
        ({"apiKey": _KEY}, "libraryType, zoteroUserId"),
        ({"apiKey": [_KEY], "zoteroUserId": "1", "libraryType": "user"}, "apiKey"),
        ({"apiKey": "k", "zoteroUserId": "1", "libraryType": _KEY}, "libraryType"),
    ],
    ids=["missing_one", "missing_two", "not_a_string", "key_in_the_wrong_field"],
)
async def test_a_refused_credentials_body_names_fields_only(
    traced: AsyncClient,
    capfire: CaptureLogfire,
    caplog: pytest.LogCaptureFixture,
    body: dict[str, Any],
    fields: str,
) -> None:
    caplog.set_level(logging.DEBUG)

    with capture_logs() as logs:
        response = await traced.post("/api/v1/zotero/save-credentials", json=body)

    assert response.status_code == 400
    assert response.json()["error"]["message"] == f"Invalid or missing fields: {fields}"
    spans = capfire.exporter.exported_spans_as_dict(_include_pending_spans=True)
    assert spans and logs
    assert _KEY not in response.text + repr(logs) + caplog.text + repr(spans)


@pytest.mark.parametrize(
    "model",
    [
        model
        for name, model in vars(zotero).items()
        if name.endswith("Request") and isinstance(model, type)
    ],
    ids=lambda model: model.__name__,
)
def test_no_request_model_quotes_its_input(model: type[Any]) -> None:
    assert model.model_config.get("hide_input_in_errors") is True


def test_a_refused_token_claim_is_not_quoted() -> None:
    """The other model built by hand from a dict: the JWT claims."""
    with pytest.raises(ValueError) as refused:
        TokenPayload(**{"sub": "s", "email": [_KEY]})

    assert _KEY not in str(refused.value)
