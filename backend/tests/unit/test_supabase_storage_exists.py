"""``SupabaseStorageAdapter.exists``: the exact object, and an outage is not 'missing'."""

from unittest.mock import MagicMock

import httpx
import pytest
from storage3.exceptions import StorageApiError

from app.infrastructure.storage.base import StorageError
from app.infrastructure.storage.supabase_storage import SupabaseStorageAdapter


def _adapter(*, info=None, error: Exception | None = None):
    client = MagicMock()
    bucket = client.storage.from_.return_value
    bucket.info.return_value = info if info is not None else {"size": 3}
    if error is not None:
        bucket.info.side_effect = error
    return SupabaseStorageAdapter(client), bucket


@pytest.mark.asyncio
async def test_asks_for_the_exact_key_without_listing_the_folder() -> None:
    adapter, bucket = _adapter(info={"name": "p/a/f.pdf", "size": 7})
    assert await adapter.exists("articles", "p/a/f.pdf") is True
    assert await adapter.object_size("articles", "p/a/f.pdf") == 7
    bucket.info.assert_called_with("p/a/f.pdf")
    bucket.list.assert_not_called()  # no page limit can hide the object


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("status", "code"), [(404, "not_found"), ("404", "Not Found"), (400, "not_found")]
)
async def test_no_such_object_is_false(status, code) -> None:
    adapter, _ = _adapter(error=StorageApiError("Object not found", code, status))
    assert await adapter.exists("articles", "p/a/f.pdf") is False


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "error",
    [
        StorageApiError("boom", "InternalError", 500),
        StorageApiError("denied", "Unauthorized", 401),
        httpx.ConnectError("down"),
    ],
)
async def test_an_outage_raises_instead_of_reading_as_missing(error) -> None:
    adapter, _ = _adapter(error=error)
    with pytest.raises(StorageError):
        await adapter.exists("articles", "p/a/f.pdf")


@pytest.mark.asyncio
async def test_an_answer_without_a_size_is_not_trusted() -> None:
    adapter, _ = _adapter(info={"name": "p/a/f.pdf"})
    with pytest.raises(StorageError):
        await adapter.object_size("articles", "p/a/f.pdf")


@pytest.mark.asyncio
async def test_the_sync_client_runs_off_the_event_loop() -> None:
    import threading

    seen: list[int] = []
    adapter, bucket = _adapter()

    def info(_path):
        seen.append(threading.get_ident())
        return {"size": 1}

    bucket.info.side_effect = info
    await adapter.exists("articles", "p/a/f.pdf")
    assert seen and seen[0] != threading.get_ident()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "key", ["p/a/%2e%2e/%2e%2e/q/b/x.pdf", "p/a/x.pdf?y", "p/a/x#y", "p/a/a%2Fb"]
)
async def test_a_key_storage3_would_rewrite_never_reaches_the_client(key: str) -> None:
    adapter, bucket = _adapter()
    for call in (
        adapter.exists("articles", key),
        adapter.object_size("articles", key),
        adapter.download("articles", key),
        adapter.get_signed_url("articles", key),
        adapter.get_public_url("articles", key),
    ):
        with pytest.raises(StorageError):
            await call
    bucket.info.assert_not_called()
    bucket.download.assert_not_called()
    bucket.create_signed_url.assert_not_called()
    bucket.get_public_url.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("key", ["p/a/%2e%2e/%2e%2e/q/b/x.pdf", "p/a/x.pdf?y", "p/a/x#y"])
async def test_upload_refuses_a_key_storage3_would_rewrite(key: str) -> None:
    adapter, bucket = _adapter()
    with pytest.raises(StorageError):
        await adapter.upload("articles", key, b"x")
    bucket.upload.assert_not_called()
