"""
Supabase Storage Adapter.

Implements StorageAdapter for Supabase Storage.
Manages PDFs and other article files.
"""

import asyncio
from collections.abc import Sequence

import httpx
from storage3.exceptions import StorageApiError
from supabase import Client

from app.core.logging import LoggerMixin
from app.infrastructure.storage.base import StorageAdapter, StorageError, StorageObjectInfo
from app.infrastructure.storage.keys import is_plain_key, round_trips

# Supabase limits `remove` to 1000 objects per call:
# https://supabase.com/docs/guides/storage/management/delete-objects
_REMOVE_CHUNK = 1000
_HEAD_TIMEOUT_S = 15
# Objects asked per list call. storage3 defaults to 100; the storage API accepts up to 1000.
_LIST_PAGE = 1000
# A folder this large (``_LIST_MAX_PAGES`` full pages) means the server ignores ``offset``:
# stop instead of looping.
_LIST_MAX_PAGES = 200
# How the storage API answers an info call for a key with no object.
_NOT_FOUND_STATUSES = frozenset({"404"})
_NOT_FOUND_CODES = frozenset({"not_found", "notfound"})


class SupabaseStorageAdapter(StorageAdapter, LoggerMixin):
    """
    Adapter for Supabase Storage.

    Encapsulates all Supabase storage operations.

    Usage:
        adapter = SupabaseStorageAdapter(supabase_client)
        pdf_bytes = await adapter.download("articles", "project-1/article.pdf")
    """

    def __init__(self, client: Client):
        """
        Initialize adapter with Supabase client.

        Args:
            client: Authenticated Supabase client.
        """
        self.client = client

    @staticmethod
    def _require_exact_key(bucket: str, path: str) -> None:
        """Refuse a key the storage client would rewrite into another object (never normalise)."""
        if not round_trips(path):
            raise StorageError("Storage key is not addressable as written", bucket, path)

    async def download(self, bucket: str, path: str) -> bytes:
        """
        Download a file from Supabase Storage.

        Args:
            bucket: Bucket name (e.g. "articles").
            path: File path.

        Returns:
            Content in bytes.

        Raises:
            FileNotFoundError: If file does not exist.
            StorageError: On connection error.
        """
        self._require_exact_key(bucket, path)
        try:
            response = self.client.storage.from_(bucket).download(path)

            if not response:
                raise FileNotFoundError(f"File not found: {bucket}/{path}")

            # Supabase returns bytes directly
            return bytes(response)

        except FileNotFoundError:
            raise
        except Exception as e:
            self.logger.error(
                "storage_download_error",
                bucket=bucket,
                path=path,
                error=str(e),
            )
            raise StorageError(f"Download failed: {e}", bucket, path)

    async def upload(
        self,
        bucket: str,
        path: str,
        data: bytes,
        content_type: str = "application/octet-stream",
    ) -> str:
        """
        Upload a file to Supabase Storage.

        Args:
            bucket: Bucket name.
            path: Destination path.
            data: File content.
            content_type: MIME type.

        Returns:
            Path of created file.

        Raises:
            StorageError: On upload error.
        """
        self._require_exact_key(bucket, path)
        try:
            _ = self.client.storage.from_(bucket).upload(
                path,
                data,
                file_options={"content-type": content_type},
            )

            self.logger.info(
                "storage_upload_success",
                bucket=bucket,
                path=path,
                size=len(data),
            )

            return path

        except Exception as e:
            self.logger.error(
                "storage_upload_error",
                bucket=bucket,
                path=path,
                error=str(e),
            )
            raise StorageError(f"Upload failed: {e}", bucket, path)

    async def delete(self, bucket: str, path: str) -> bool:
        """
        Remove a file from Supabase Storage.

        Args:
            bucket: Bucket name.
            path: File path.

        Returns:
            True if removed.
        """
        try:
            self.client.storage.from_(bucket).remove([path])

            self.logger.info(
                "storage_delete_success",
                bucket=bucket,
                path=path,
            )

            return True

        except Exception as e:
            self.logger.warning(
                "storage_delete_error",
                bucket=bucket,
                path=path,
                error=str(e),
            )
            return False

    async def delete_many(self, bucket: str, paths: Sequence[str]) -> list[str]:
        """
        Remove files in chunks of `_REMOVE_CHUNK`; a failed chunk does not stop the rest.

        Args:
            bucket: Bucket name.
            paths: File paths.

        Returns:
            Paths of the chunks that failed (empty = all removed).
        """
        failed: list[str] = []
        for start in range(0, len(paths), _REMOVE_CHUNK):
            chunk = list(paths[start : start + _REMOVE_CHUNK])
            try:
                # The supabase client is synchronous: keep it off the event loop.
                await asyncio.to_thread(self.client.storage.from_(bucket).remove, chunk)
            except Exception as e:
                self.logger.warning(
                    "storage_delete_many_error",
                    bucket=bucket,
                    count=len(chunk),
                    error=str(e),
                )
                failed.extend(chunk)
        return failed

    async def exists(self, bucket: str, path: str) -> bool:
        """True if the exact object exists; a storage failure raises ``StorageError``."""
        return await self.object_size(bucket, path) is not None

    async def object_size(self, bucket: str, path: str) -> int | None:
        """
        Size of the exact object, asked of the storage API by key (the object-info call).

        Not a folder listing, so no page limit applies. Only "no such object" is
        None: any other failure (outage, auth, 5xx, an answer without a size)
        raises ``StorageError`` instead of reading as missing.

        Raises:
            StorageError: If the key is not addressable as written, or storage could not answer.
        """
        self._require_exact_key(bucket, path)
        try:
            # The supabase client is synchronous: keep it off the event loop.
            info = await asyncio.to_thread(self.client.storage.from_(bucket).info, path)
        except StorageApiError as e:
            if str(e.status) in _NOT_FOUND_STATUSES or e.code.lower() in _NOT_FOUND_CODES:
                return None
            self.logger.error("storage_exists_error", bucket=bucket, path=path, error=str(e))
            raise StorageError(f"Existence check failed: {e.message}", bucket, path) from e
        except Exception as e:
            self.logger.error("storage_exists_error", bucket=bucket, path=path, error=str(e))
            raise StorageError(f"Existence check failed: {e}", bucket, path) from e
        size = info.get("size") if isinstance(info, dict) else None
        if not isinstance(size, int) or isinstance(size, bool):
            raise StorageError("Storage answered without an object size", bucket, path)
        return size

    async def read_head(self, bucket: str, path: str, length: int) -> bytes:
        """The first ``length`` bytes of the object: the stream is closed there, whatever its size."""
        url = await self.get_signed_url(bucket, path, expires_in=60)
        head = b""
        try:
            async with (
                httpx.AsyncClient(timeout=_HEAD_TIMEOUT_S) as client,
                client.stream("GET", url, headers={"Range": f"bytes=0-{length - 1}"}) as response,
            ):
                response.raise_for_status()
                async for chunk in response.aiter_bytes():
                    head += chunk
                    if len(head) >= length:
                        break
        except httpx.HTTPError as e:
            # The error's text holds the signed address, so only its kind is told.
            self.logger.error(
                "storage_head_error", bucket=bucket, path=path, error=type(e).__name__
            )
            raise StorageError(f"Reading the start failed: {type(e).__name__}", bucket, path) from e
        return head[:length]

    async def list_objects(
        self, bucket: str, prefix: str, *, page_size: int | None = None
    ) -> list[StorageObjectInfo]:
        """
        Every object directly under ``prefix``, name and creation time, page by page.

        One folder level: sub-folders (listed by storage with no id) are ignored.
        The prefix must be a plain key (``is_plain_key``): no escape, ``..`` or empty segment.

        Raises:
            StorageError: If the prefix is not a plain folder path, a page failed
                (never read as an empty folder), or the listing never ends.
        """
        folder = prefix.rstrip("/")
        if not is_plain_key(folder):  # stricter than a read: a folder is never ``..`` or escaped
            raise StorageError("Storage prefix is not a plain folder path", bucket, prefix)
        limit = page_size or _LIST_PAGE
        objects: list[StorageObjectInfo] = []
        for page_number in range(_LIST_MAX_PAGES):
            try:
                # The supabase client is synchronous: keep it off the event loop.
                page = await asyncio.to_thread(
                    self.client.storage.from_(bucket).list,
                    folder,
                    {"limit": limit, "offset": page_number * limit},
                )
            except Exception as e:
                self.logger.error("storage_list_error", bucket=bucket, prefix=prefix, error=str(e))
                raise StorageError(f"Listing failed: {e}", bucket, prefix) from e
            for item in page:
                if not isinstance(item, dict) or item.get("id") is None:
                    continue  # a sub-folder carries no id
                name = item.get("name")
                if not isinstance(name, str) or "/" in name:
                    continue
                created_at = item.get("created_at")
                objects.append(
                    StorageObjectInfo(
                        name=name, created_at=created_at if isinstance(created_at, str) else None
                    )
                )
            if len(page) < limit:
                return objects
        raise StorageError("Listing did not end", bucket, prefix)

    async def get_public_url(self, bucket: str, path: str) -> str:
        """
        Get public URL of a file.

        Args:
            bucket: Bucket name.
            path: File path.

        Returns:
            Public URL.
        """
        try:
            self._require_exact_key(bucket, path)
            response = self.client.storage.from_(bucket).get_public_url(path)
            return response
        except Exception as e:
            raise StorageError(f"Failed to get public URL: {e}", bucket, path)

    async def get_signed_url(
        self,
        bucket: str,
        path: str,
        expires_in: int = 3600,
    ) -> str:
        """
        Get signed URL with expiration.

        Args:
            bucket: Bucket name.
            path: File path.
            expires_in: Expiration time in seconds.

        Returns:
            Signed URL.
        """
        try:
            self._require_exact_key(bucket, path)
            response = self.client.storage.from_(bucket).create_signed_url(path, expires_in)
            return response.get("signedURL", "")
        except Exception as e:
            raise StorageError(f"Failed to get signed URL: {e}", bucket, path)

    async def move(
        self,
        bucket: str,
        from_path: str,
        to_path: str,
    ) -> bool:
        """
        Move a file within the bucket.

        Args:
            bucket: Bucket name.
            from_path: Source path.
            to_path: Destination path.

        Returns:
            True if moved successfully.
        """
        try:
            self.client.storage.from_(bucket).move(from_path, to_path)

            self.logger.info(
                "storage_move_success",
                bucket=bucket,
                from_path=from_path,
                to_path=to_path,
            )

            return True

        except Exception as e:
            self.logger.error(
                "storage_move_error",
                bucket=bucket,
                from_path=from_path,
                to_path=to_path,
                error=str(e),
            )
            return False

    async def copy(
        self,
        bucket: str,
        from_path: str,
        to_path: str,
    ) -> bool:
        """
        Copy a file within the bucket.

        Args:
            bucket: Bucket name.
            from_path: Source path.
            to_path: Destination path.

        Returns:
            True if copied successfully.
        """
        try:
            self.client.storage.from_(bucket).copy(from_path, to_path)

            self.logger.info(
                "storage_copy_success",
                bucket=bucket,
                from_path=from_path,
                to_path=to_path,
            )

            return True

        except Exception as e:
            self.logger.error(
                "storage_copy_error",
                bucket=bucket,
                from_path=from_path,
                to_path=to_path,
                error=str(e),
            )
            return False
