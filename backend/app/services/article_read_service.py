"""Read-side service for Article lookups shared by the article routers.

Keeps the routers out of `app.models.*`: they need an article's owning
project to run `ensure_project_member` before touching anything else.
"""

from __future__ import annotations

from collections.abc import Sequence
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.models.article import Article, ArticleFile
from app.models.extraction import ExtractionRun
from app.repositories.article_repository import ArticleFileRepository
from app.repositories.duplicate_repository import DuplicateRepository
from app.repositories.project_repository import ProjectRepository
from app.schemas.common import ApiErrorCode
from app.services.article_text_block_read_service import ArticleFileNotFoundError


class ArticleNotFoundError(Exception):
    """Raised when an Article lookup returns no row. HTTP translation in router."""


class ArticleRemovedDuplicateError(AppError):
    """Extraction work was asked to start, or to move on, on a record removed as a duplicate (ADR 0029)."""

    def __init__(self) -> None:
        super().__init__(
            code=ApiErrorCode.ARTICLE_REMOVED_DUPLICATE.value,
            message="This article was removed as a duplicate. A manager can undo that in Duplicates.",
            status_code=409,
        )


async def get_article_project_id(db: AsyncSession, article_id: UUID) -> UUID:
    """Return the project_id of an Article or raise.

    The endpoint uses this for membership enforcement via
    `ensure_project_member`, without loading the ORM row.
    """
    project_id = (
        await db.execute(select(Article.project_id).where(Article.id == article_id))
    ).scalar_one_or_none()
    if project_id is None:
        raise ArticleNotFoundError(f"Article {article_id} not found")
    return project_id


async def owned_articles(
    db: AsyncSession, *, project_id: UUID, article_ids: Sequence[UUID]
) -> list[UUID]:
    """The ids (deduplicated, input order), only when EVERY one belongs to ``project_id``.

    THE article-in-project pair guard (`.claude/rules/backend.md`
    § Ownership guards). The scope is in the WHERE clause, not a compare
    after a bare ``db.get``: a foreign article and a missing one raise the
    same error with the same message shape, so no caller can leak which
    articles exist in projects the caller cannot see.
    """
    # Coerce first: the driver accepts a str id in the WHERE clause, so the
    # Python-side membership check below must compare like for like.
    wanted = list(dict.fromkeys(UUID(str(article_id)) for article_id in article_ids))
    found = set(
        (
            await db.execute(
                select(Article.id).where(Article.id.in_(wanted), Article.project_id == project_id)
            )
        ).scalars()
    )
    missing = next((article_id for article_id in wanted if article_id not in found), None)
    if missing is not None:
        raise ArticleNotFoundError(f"Article {missing} not found")
    return wanted


async def owned_article(db: AsyncSession, *, project_id: UUID, article_id: UUID) -> UUID:
    """The article's id, only when it belongs to ``project_id`` (see :func:`owned_articles`).

    Distinct from :func:`get_article_project_id` above, which answers the
    opposite question ("which project owns this?") for routers that must
    resolve an article's project *before* they can check membership at all.
    """
    return (await owned_articles(db, project_id=project_id, article_ids=[article_id]))[0]


async def hold_for_extraction(db: AsyncSession, *, project_id: UUID, article_id: UUID) -> None:
    """Before a form is opened, or written in, on an article (ADR 0029). Before any other lock.

    Holds the project row ``FOR SHARE`` to the end of the transaction, so a duplicate check
    either sees the work or has already removed the record. A removed record that has no
    work yet is refused; older work on it still opens.
    """
    await ProjectRepository(db).settings_for_share(project_id)
    await owned_article(db, project_id=project_id, article_id=article_id)
    if await DuplicateRepository(db).removed_without_extraction_work(
        project_id=project_id, article_ids=[article_id]
    ):
        raise ArticleRemovedDuplicateError()


async def hold_run_for_work(
    db: AsyncSession, run_id: UUID, *, ends_answering: bool = False
) -> None:
    """:func:`hold_for_extraction` for the article of a run, before the run itself is locked.

    Every writer of an answer, a proposal or a final answer calls it: that is when work starts.
    ``ends_answering``: finishing, starting consensus and publishing. The review does not use a
    removed record, so none of them moves it on, whoever worked on it. The answers stay.
    A missing run is left to its caller, which refuses it.
    """
    at = (
        await db.execute(
            select(ExtractionRun.project_id, ExtractionRun.article_id).where(
                ExtractionRun.id == run_id
            )
        )
    ).one_or_none()
    if at is not None:
        await hold_for_extraction(db, project_id=at.project_id, article_id=at.article_id)
        if ends_answering and await DuplicateRepository(db).removed_into(
            project_id=at.project_id, article_ids=[at.article_id]
        ):
            raise ArticleRemovedDuplicateError()


async def owned_article_file(db: AsyncSession, *, article_id: UUID, file_id: UUID) -> ArticleFile:
    """THE article-file-in-article pair guard (`.claude/rules/backend.md`
    § Ownership guards). Scope in the WHERE clause: foreign and missing
    raise the same error."""
    row = (
        await db.execute(
            select(ArticleFile).where(
                ArticleFile.id == file_id, ArticleFile.article_id == article_id
            )
        )
    ).scalar_one_or_none()
    if row is None:
        raise ArticleFileNotFoundError(f"Article file {file_id} not found")
    return row


async def resolve_article_file(
    db: AsyncSession, *, article_id: UUID, file_id: UUID | None
) -> ArticleFile | None:
    """The file an article-scoped agent read works on: the named one
    (guarded), else the latest PDF."""
    if file_id is not None:
        return await owned_article_file(db, article_id=article_id, file_id=file_id)
    return await ArticleFileRepository(db).get_latest_pdf(article_id)
