"""
Base Storage Adapter.

Abstract interface for storage adapters.
Allows swapping the implementation (Supabase, S3, local) without affecting services.
"""

from abc import ABC, abstractmethod
from collections.abc import Sequence
from dataclasses import dataclass


@dataclass(frozen=True)
class StorageObjectInfo:
    """One object in a folder listing: its name there and the creation time storage reports.

    ``created_at`` is storage's own string, unparsed (``None`` when it sent none):
    a caller that acts on the age decides what an unreadable value means.
    """

    name: str
    created_at: str | None


class StorageAdapter(ABC):
    """
    Abstract interface for file storage.

    Implementations:
    - SupabaseStorageAdapter: Supabase Storage
    - S3StorageAdapter: AWS S3 (future)
    - LocalStorageAdapter: local file system (dev/tests)
    """

    @abstractmethod
    async def download(self, bucket: str, path: str) -> bytes:
        """
        Download a file.

        Args:
            bucket: Bucket name.
            path: File path in the bucket.

        Returns:
            File content as bytes.

        Raises:
            FileNotFoundError: If file does not exist.
            StorageError: On connection/permission error.
        """
        pass

    @abstractmethod
    async def upload(
        self,
        bucket: str,
        path: str,
        data: bytes,
        content_type: str = "application/octet-stream",
    ) -> str:
        """
        Upload a file.

        Args:
            bucket: Bucket name.
            path: Destination path in the bucket.
            data: File content.
            content_type: MIME type of the file.

        Returns:
            URL or path of the created file.

        Raises:
            StorageError: On upload error.
        """
        pass

    @abstractmethod
    async def delete(self, bucket: str, path: str) -> bool:
        """
        Remove a file.

        Args:
            bucket: Bucket name.
            path: File path.

        Returns:
            True if removed, False if it did not exist.
        """
        pass

    async def delete_many(self, bucket: str, paths: Sequence[str]) -> list[str]:
        """
        Remove several files; never raises for a per-file failure.

        Default loops over `delete`. Adapters with a bulk API override it.

        Args:
            bucket: Bucket name.
            paths: File paths to remove.

        Returns:
            Paths that could not be removed (empty = all removed).
        """
        failed: list[str] = []
        for path in paths:
            try:
                removed = await self.delete(bucket, path)
            except Exception:
                removed = False
            if not removed:
                failed.append(path)
        return failed

    @abstractmethod
    async def exists(self, bucket: str, path: str) -> bool:
        """
        Check whether a file exists.

        Args:
            bucket: Bucket name.
            path: File path.

        Returns:
            True if it exists.
        """
        pass

    async def object_size(self, bucket: str, path: str) -> int | None:
        """
        Size in bytes of the exact object as storage reports it, or None if it does not exist.

        Not abstract: only adapters that can answer it implement it.

        Raises:
            StorageError: If storage could not answer (never read as "missing").
        """
        raise NotImplementedError

    async def read_head(self, bucket: str, path: str, length: int) -> bytes:
        """
        The first ``length`` bytes of the object, without downloading the rest.

        Not abstract: only adapters that can answer it implement it.

        Raises:
            StorageError: If storage could not answer.
        """
        raise NotImplementedError

    async def list_objects(
        self, bucket: str, prefix: str, *, page_size: int | None = None
    ) -> list[StorageObjectInfo]:
        """
        Every object directly under ``prefix`` (one folder level, sub-folders ignored).

        Not abstract: only adapters that can list implement it.

        Args:
            bucket: Bucket name.
            prefix: Folder path, with or without the trailing slash.
            page_size: Objects asked per storage call (the adapter's default when omitted).

        Raises:
            StorageError: If the prefix is not a plain folder path, storage could not
                answer, or the listing never ends.
        """
        raise NotImplementedError

    @abstractmethod
    async def get_public_url(self, bucket: str, path: str) -> str:
        """
        Get the public URL of a file.

        Args:
            bucket: Bucket name.
            path: File path.

        Returns:
            Public URL for access.
        """
        pass

    @abstractmethod
    async def get_signed_url(
        self,
        bucket: str,
        path: str,
        expires_in: int = 3600,
    ) -> str:
        """
        Get a time-limited signed URL for a file.

        Args:
            bucket: Bucket name.
            path: File path.
            expires_in: Expiration time in seconds.

        Returns:
            Signed URL string.

        Raises:
            StorageError: On failure.
        """
        pass


class StorageError(Exception):
    """Generic storage error."""

    def __init__(self, message: str, bucket: str = "", path: str = ""):
        self.bucket = bucket
        self.path = path
        super().__init__(f"{message} (bucket={bucket}, path={path})")
