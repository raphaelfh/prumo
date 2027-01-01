"""``SupabaseStorageAdapter.read_head``: the start of an object, and an outage says so."""

from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest

from app.infrastructure.storage.base import StorageError
from app.infrastructure.storage.supabase_storage import SupabaseStorageAdapter

_URL = "https://storage.example/object/sign/articles/p/a/f.pdf?token=secret"


def _adapter(monkeypatch: pytest.MonkeyPatch, answer) -> SupabaseStorageAdapter:
    adapter = SupabaseStorageAdapter(MagicMock())
    monkeypatch.setattr(adapter, "get_signed_url", AsyncMock(return_value=_URL))
    client = httpx.AsyncClient
    monkeypatch.setattr(
        "app.infrastructure.storage.supabase_storage.httpx.AsyncClient",
        lambda **kwargs: client(transport=httpx.MockTransport(answer), **kwargs),
    )
    return adapter


@pytest.mark.asyncio
async def test_asks_for_the_start_only_and_cuts_what_a_server_sends_over_it(monkeypatch) -> None:
    asked: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        asked.append(request.headers["range"])
        return httpx.Response(200, content=b"%PDF-1.7 and the rest")

    adapter = _adapter(monkeypatch, answer)
    assert await adapter.read_head("articles", "p/a/f.pdf", 8) == b"%PDF-1.7"
    assert asked == ["bytes=0-7"]


@pytest.mark.asyncio
async def test_an_outage_raises_and_never_tells_the_signed_address(monkeypatch) -> None:
    adapter = _adapter(monkeypatch, lambda _: httpx.Response(500))
    with pytest.raises(StorageError) as exc:
        await adapter.read_head("articles", "p/a/f.pdf", 8)
    assert "secret" not in str(exc.value)
