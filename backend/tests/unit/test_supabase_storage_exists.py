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
    bucket.info.return_value = info or {}
    if error is not None:
        bucket.info.side_effect = error
    return SupabaseStorageAdapter(client), bucket


@pytest.mark.asyncio
async def test_asks_for_the_exact_key_without_listing_the_folder() -> None:
    adapter, bucket = _adapter(info={"name": "p/a/f.pdf"})
    assert await adapter.exists("articles", "p/a/f.pdf") is True
    bucket.info.assert_called_once_with("p/a/f.pdf")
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
