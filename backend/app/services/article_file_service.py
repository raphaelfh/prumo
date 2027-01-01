"""Service layer for ``article_files`` ingest + recovery.

Keeps the API layer off models and repositories (layered-architecture
fitness: ``api -> services -> repositories -> models``) AND co-locates
ArticleFile creation with the parse-at-ingest hook (every create site must
enqueue — see ``tests/fitness/test_article_file_create_uses_hook.py``). The
endpoint owns membership + HTTP mapping; this service owns the DB work and
scheduling.
"""

from __future__ import annotations

from uuid import UUID, uuid5

from fastapi import status
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.core.logging import get_logger
from app.infrastructure.storage import StorageAdapter
from app.infrastructure.storage.base import StorageError
from app.infrastructure.storage.keys import is_plain_key
from app.models.article import ArticleFile
from app.repositories.article_repository import ArticleFileRepository
from app.services.article_file_ingest_service import ArticleFileIngestService
from app.services.article_storage_sweep_service import enqueue_storage_sweep
from app.services.repeated_create import hold_new_id

logger = get_logger(__name__)


ARTICLES_BUCKET = "articles"
#: Readers look for the header of a PDF this far in: some files carry something before it.
PDF_HEADER_WITHIN = 1024


class StorageUnavailableError(AppError):
    """Storage could not say whether the object exists; nothing was registered."""

    def __init__(self) -> None:
        super().__init__(
            code="STORAGE_UNAVAILABLE",
            message="Storage is temporarily unavailable, so the upload could not be verified. Retry shortly.",
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        )


class UploadedObjectSizeMismatchError(AppError):
    """The registered byte size is not the size of the object in storage."""

    def __init__(self, storage_key: str) -> None:
        super().__init__(
            code="UPLOADED_OBJECT_SIZE_MISMATCH",
            message="The uploaded file's size does not match the size sent; upload it again before registering.",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            details={"storage_key": storage_key},
        )


class UploadedObjectMissingError(AppError):
    """The key to register names no object in the articles bucket (the upload never landed)."""

    def __init__(self, storage_key: str) -> None:
        super().__init__(
            code="UPLOADED_OBJECT_MISSING",
            message="The uploaded file was not found in storage; upload it again before registering.",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            details={"storage_key": storage_key},
        )


class UploadedFileNotPdfError(AppError):
    """A file registered as a PDF whose bytes are something else: no reader opens it."""

    def __init__(self) -> None:
        super().__init__(
            code="UPLOADED_FILE_NOT_PDF",
            message="This file cannot be opened as a PDF, so it was not added.",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )


def starts_as_pdf(data: bytes) -> bool:
    """Whether the start of a file says it is a PDF, whatever its name or its stated type."""
    return b"%PDF-" in data[:PDF_HEADER_WITHIN]


PARSE_NOT_QUEUED_ERROR = "Parsing could not be scheduled; retry the parse."


def mark_parse_not_queued(article_file: ArticleFile) -> None:
    """Say so on the row: ``pending`` would be for ever, for nothing asks for the parse again."""
    article_file.extraction_status = "parse_failed"
    article_file.extraction_error = PARSE_NOT_QUEUED_ERROR


class ParseEnqueueError(Exception):
    """Raised by :meth:`ArticleFileService.reparse` when the retry was not queued.

    The row is left as ``parse_failed`` (committed), so the caller maps this to
    a retryable HTTP error and the stored state stays truthful.
    """


def key_in_article_path(storage_key: str, project_id: UUID, article_id: UUID) -> bool:
    """True when ``storage_key`` is a plain key under ``{project}/{article}/``.

    The one predicate binding a client-supplied key to its article: the prefix, then
    the key's own shape (``is_plain_key``: addressable exactly as written, no
    escapes, query, fragment, backslash or control characters, no empty, ``.`` or
    ``..`` segment). The service role bypasses RLS, so this is what keeps a key
    from reaching another project's object.
    """
    prefix = f"{project_id}/{article_id}/"
    return storage_key.startswith(prefix) and is_plain_key(storage_key)


class ArticleFileService:
    """CRUD + parse scheduling for ``article_files``."""

    def __init__(self, db: AsyncSession) -> None:
        self._db = db
        self._repo = ArticleFileRepository(db)

    async def list_for_article(self, article_id: UUID) -> list[ArticleFile]:
        """List an article's files MAIN-first (document-switcher data source)."""
        return await self._repo.list_for_article_ordered(article_id)

    async def get_content_markdown(self, article_id: UUID) -> ArticleFile | None:
        """The article's latest MAIN PDF (carries the stored ``content_markdown``),
        or None when the article has never been parsed. Reused by the review
        popover's provenance dialog to show the exact text the LLM received."""
        return await self._repo.get_latest_pdf(article_id)

    async def register_uploaded_file(
        self,
        *,
        project_id: UUID,
        article_id: UUID,
        storage_key: str,
        file_type: str,
        original_filename: str | None,
        bytes_: int | None,
        file_role: str,
        user_id: str,
        trace_id: str | None,
        storage: StorageAdapter,
    ) -> ArticleFile:
        """Create the ``article_files`` row and enqueue its parse.

        The object must already exist at ``storage_key`` in the articles bucket: the key
        is a client claim, so a missing object raises :class:`UploadedObjectMissingError` (a size that differs
        from the claimed one raises :class:`UploadedObjectSizeMismatchError`; a storage
        failure raises :class:`StorageUnavailableError`) before any row is written. Binding the key to the article's prefix is the
        caller's (the endpoint's) job. What is registered as a PDF must start as one
        (:class:`UploadedFileNotPdfError`).

        The browser already stored the object, so the row is the only handle on
        those bytes: it is kept whatever the queue does. A parse that could not
        be scheduled leaves the committed row as ``parse_failed`` (retriable
        through :meth:`reparse`) and the caller reports that status; this never
        raises for it.
        """
        try:
            stored_bytes = await storage.object_size(ARTICLES_BUCKET, storage_key)
            if stored_bytes is None:
                raise UploadedObjectMissingError(storage_key)
            if bytes_ is not None and bytes_ != stored_bytes:
                raise UploadedObjectSizeMismatchError(storage_key)
            if "pdf" in file_type.lower() and not (
                stored_bytes  # an empty object has no start to ask for
                and starts_as_pdf(
                    await storage.read_head(ARTICLES_BUCKET, storage_key, PDF_HEADER_WITHIN)
                )
            ):
                raise UploadedFileNotPdfError
        except StorageError as exc:
            logger.warning("article_file_storage_check_failed", error=str(exc), trace_id=trace_id)
            raise StorageUnavailableError from exc
        # The client sends the same key again when the answer was lost: one object is one file.
        file_id = await hold_new_id(self._db, uuid5(article_id, storage_key), article_id)
        for stored in await self.list_for_article(article_id):
            if stored.storage_key == storage_key:
                return stored
        article_file = ArticleFile(
            id=file_id,
            project_id=project_id,
            article_id=article_id,
            file_type=file_type,
            storage_key=storage_key,
            original_filename=original_filename,
            bytes=stored_bytes,
            file_role=file_role,
        )
        await self._repo.create(article_file)
        # Commit BEFORE enqueue: the Celery task loads the row in its own session.
        await self._db.commit()
        await self._db.refresh(article_file)
        if not await self.queue_parse(
            article_file, project_id=project_id, user_id=user_id, trace_id=trace_id
        ):
            return article_file  # the queue is away: the next upload sweeps
        # Clean up this article's older unregistered uploads. Best effort: it can
        # never change the answer for the file that was just registered.
        try:
            await enqueue_storage_sweep(project_id=project_id, article_id=article_id)
        except Exception as exc:
            logger.warning(
                "article_storage_sweep_enqueue_failed",
                trace_id=trace_id,
                article_id=str(article_id),
                error=str(exc),
            )
        return article_file

    async def reparse(
        self,
        *,
        article_file_id: UUID,
        project_id: UUID,
        user_id: str,
        trace_id: str | None,
    ) -> ArticleFile | None:
        """Reset an existing file to pending and re-enqueue its parse.

        Returns ``None`` if the file does not exist. Raises
        ``ParseEnqueueError`` if the parse could not be scheduled: unlike an
        upload, nothing new was saved, so success would be a false answer.
        """
        article_file = await self._repo.get_by_id(article_file_id)
        if article_file is None:
            return None
        article_file.extraction_status = "pending"
        article_file.extraction_error = None
        await self._db.commit()
        await self._db.refresh(article_file)
        if not await self.queue_parse(
            article_file, project_id=project_id, user_id=user_id, trace_id=trace_id
        ):
            raise ParseEnqueueError
        return article_file

    async def queue_parse(
        self,
        article_file: ArticleFile,
        *,
        project_id: UUID,
        user_id: str,
        trace_id: str | None,
    ) -> bool:
        """Enqueue the parse of a COMMITTED file; True when queued, else the row is committed
        ``parse_failed``.

        A parse that was given up may arrive after all. One that is already over keeps its
        result and counts as queued; a later one overwrites the failure.
        """
        try:
            await ArticleFileIngestService().enqueue_parse_at_ingest(
                article_file_id=article_file.id,
                project_id=project_id,
                user_id=user_id,
                trace_id=trace_id,
            )
        except Exception as exc:  # the row stays; the failure is persisted and returned
            logger.warning(
                "article_file_enqueue_failed",
                trace_id=trace_id,
                article_file_id=str(article_file.id),
                error=str(exc),
            )
            await self._db.refresh(article_file, with_for_update=True)
            if article_file.extraction_status in ("parsed", "parse_failed"):
                await self._db.commit()
                await self._db.refresh(article_file)
                return True
            mark_parse_not_queued(article_file)
            await self._db.commit()
            await self._db.refresh(article_file)
            return False
        return True
