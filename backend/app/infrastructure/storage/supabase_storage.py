"""
Supabase Storage Adapter.

Implements StorageAdapter for Supabase Storage.
Manages PDFs and other article files.
"""

import asyncio
from collections.abc import Sequence

from storage3.exceptions import StorageApiError
from supabase import Client

from app.core.logging import LoggerMixin
from app.infrastructure.storage.base import StorageAdapter, StorageError

# Supabase limits `remove` to 1000 objects per call:
# https://supabase.com/docs/guides/storage/management/delete-objects
_REMOVE_CHUNK = 1000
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
        """
        Check if the exact object exists, asking the storage API for that key.

        Uses the object-info call, so the answer does not depend on a folder
        listing (no page limit). Only "no such object" is False: any other failure
        (outage, auth, 5xx) raises ``StorageError`` instead of reading as missing.

        Args:
            bucket: Bucket name.
            path: File path.

        Returns:
            True if it exists, False if the storage API says it does not.

        Raises:
            StorageError: If storage could not answer.
        """
        try:
            self.client.storage.from_(bucket).info(path)
            return True
        except StorageApiError as e:
            if str(e.status) in _NOT_FOUND_STATUSES or e.code.lower() in _NOT_FOUND_CODES:
                return False
            self.logger.error("storage_exists_error", bucket=bucket, path=path, error=str(e))
            raise StorageError(f"Existence check failed: {e.message}", bucket, path) from e
        except Exception as e:
            self.logger.error("storage_exists_error", bucket=bucket, path=path, error=str(e))
            raise StorageError(f"Existence check failed: {e}", bucket, path) from e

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
