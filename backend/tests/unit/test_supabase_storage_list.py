"""``SupabaseStorageAdapter.list_objects``: paginated, one folder level, never empty on error."""

from unittest.mock import MagicMock

import pytest

from app.infrastructure.storage.base import StorageError
from app.infrastructure.storage.supabase_storage import SupabaseStorageAdapter


def _file(name: str, created_at: str | None = "2026-12-01T00:00:00.000Z") -> dict:
    return {"name": name, "id": f"id-{name}", "created_at": created_at}


def _adapter(pages: list[list[dict]]):
    client = MagicMock()
    bucket = client.storage.from_.return_value
    bucket.list.side_effect = pages
    return SupabaseStorageAdapter(client), bucket


@pytest.mark.asyncio
async def test_pages_are_followed_until_a_short_page() -> None:
    adapter, bucket = _adapter([[_file("a"), _file("b")], [_file("c"), _file("d")], [_file("e")]])
    objects = await adapter.list_objects("articles", "p/a/", page_size=2)
    assert [o.name for o in objects] == ["a", "b", "c", "d", "e"]
    assert [c.args for c in bucket.list.call_args_list] == [
        ("p/a", {"limit": 2, "offset": 0}),
        ("p/a", {"limit": 2, "offset": 2}),
        ("p/a", {"limit": 2, "offset": 4}),
    ]


@pytest.mark.asyncio
async def test_sub_folders_are_ignored_and_created_at_is_carried() -> None:
    folder = {"name": "sub", "id": None, "created_at": None}
    adapter, _ = _adapter([[folder, _file("f.pdf", None), _file("g.pdf")]])
    objects = await adapter.list_objects("articles", "p/a")
    assert [(o.name, o.created_at) for o in objects] == [
        ("f.pdf", None),
        ("g.pdf", "2026-12-01T00:00:00.000Z"),
    ]


@pytest.mark.asyncio
async def test_a_failed_page_raises_instead_of_reading_as_empty() -> None:
    adapter, _ = _adapter([[_file("a")]])
    adapter.client.storage.from_.return_value.list.side_effect = RuntimeError("down")
    with pytest.raises(StorageError):
        await adapter.list_objects("articles", "p/a/")


@pytest.mark.asyncio
@pytest.mark.parametrize("prefix", ["", "/", "p/%2e%2e/", "p/../x/"])
async def test_a_prefix_storage_would_rewrite_is_refused(prefix: str) -> None:
    adapter, bucket = _adapter([])
    with pytest.raises(StorageError):
        await adapter.list_objects("articles", prefix)
    bucket.list.assert_not_called()


@pytest.mark.asyncio
async def test_a_server_that_ignores_offset_does_not_loop_forever() -> None:
    client = MagicMock()
    client.storage.from_.return_value.list.return_value = [_file("a"), _file("b")]
    with pytest.raises(StorageError):
        await SupabaseStorageAdapter(client).list_objects("articles", "p/a", page_size=2)
