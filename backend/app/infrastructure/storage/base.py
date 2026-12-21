"""
Base Storage Adapter.

Interface abstrata for adapters de storage.
Permite trocar implementacao (Supabase, S3, local) sem afetar services.
"""

from abc import ABC, abstractmethod
from collections.abc import Sequence


class StorageAdapter(ABC):
    """
    Interface abstrata for storage de files.

    Implementacoes:
    - SupabaseStorageAdapter: Supabase Storage
    - S3StorageAdapter: AWS S3 (futuro)
    - LocalStorageAdapter: Sistema de files local (dev/testes)
    """

    @abstractmethod
    async def download(self, bucket: str, path: str) -> bytes:
        """
        Faz download de um file.

        Args:
            bucket: Nome do bucket.
            path: Caminho do file in the bucket.

        Returns:
            Conteudo do file em bytes.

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
        Faz upload de um file.

        Args:
            bucket: Nome do bucket.
            path: Caminho de destino in the bucket.
            data: Conteudo do file.
            content_type: MIME type do file.

        Returns:
            URL or path do file criado.

        Raises:
            StorageError: On upload error.
        """
        pass

    @abstractmethod
    async def delete(self, bucket: str, path: str) -> bool:
        """
        Remove um file.

        Args:
            bucket: Nome do bucket.
            path: Caminho do file.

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
        Check se file existe.

        Args:
            bucket: Nome do bucket.
            path: Caminho do file.

        Returns:
            True se existe.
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

    @abstractmethod
    async def get_public_url(self, bucket: str, path: str) -> str:
        """
        Obtem URL publica do file.

        Args:
            bucket: Nome do bucket.
            path: Caminho do file.

        Returns:
            URL publica for acesso.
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
    """Erro generico de storage."""

    def __init__(self, message: str, bucket: str = "", path: str = ""):
        self.bucket = bucket
        self.path = path
        super().__init__(f"{message} (bucket={bucket}, path={path})")
