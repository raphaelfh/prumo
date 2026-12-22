"""Remove uploads that were never registered, from one article's storage folder.

The browser stores a PDF at ``{project}/{article}/{generated name}`` and then
registers it. If registration never happens the object stays: the client cannot
delete it (the storage DELETE policy needs an ``article_files`` row). This module
deletes such leftovers, and because it deletes user objects, every rule here
chooses keeping over removing:

- Only ONE folder is listed, ``{project}/{article}/``; no bucket-wide scan.
- An object goes only if its name has a shape this app generates (``APP_NAME_SHAPES``).
  Anything else, such as a legacy Zotero key made from a human filename, stays:
  Unicode normalisation could make a registered key of that kind look unregistered.
- ANY ``article_files`` row holding the exact key protects it, whichever article or
  project the row belongs to (a legacy row can point into this folder). The keys are
  read AFTER the listing, so a registration that landed in between is seen.
- :func:`sweep_unregistered_objects` also needs the object to be older than
  ``MIN_AGE`` by storage's own ``created_at``; a missing or unreadable timestamp
  keeps it. :func:`cleanup_deleted_articles_objects` (an article that no longer exists)
  has no age rule.
- The sweep stops unless the article exists in that project. The leftover cleanup
  after a delete runs only for an article whose row is gone at that moment.
- Any storage or database error is logged and ends the sweep; nothing is raised.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.infrastructure.storage import StorageAdapter
from app.infrastructure.storage.base import StorageObjectInfo
from app.models.article import Article, ArticleFile

logger = get_logger(__name__)

ARTICLES_BUCKET = "articles"
MIN_AGE = timedelta(hours=24)
_LOG_KEYS_PER_EVENT = 1000
# Articles per cleanup task after a bulk delete. Each costs one folder listing, one
# registered-key read and one removal: budgeted at 1.5 s, 100 articles are 150 s, inside
# the task's 240 s soft limit (storage_sweep_tasks). 10,000 deleted articles = 100 tasks.
CLEANUP_BATCH = 100

# The file names this app writes under ``{project}/{article}/``, all ASCII on purpose.
#  - browser, current: ``generateStorageKey`` (frontend/lib/file-validation.ts):
#    Date.now() digits, base36 random (up to 9 chars), sanitised extension (<= 10);
#  - browser, before beb557d6: the same with the raw ``filename.split('.').pop()``
#    as extension, so any letter case is allowed here (other characters are not,
#    and such a name is kept);
#  - server: ``build_article_object_key`` (infrastructure/storage/keys.py): uuid4 hex
#    and a lowercase extension (<= 10).
APP_NAME_SHAPES = (
    re.compile(r"[0-9]{13}-[0-9a-z]{0,9}\.[A-Za-z0-9]{1,10}"),
    re.compile(r"[0-9a-f]{32}\.[a-z0-9]{1,10}"),
)


@dataclass(frozen=True)
class SweepResult:
    """What one sweep did: counts for the log and the keys it tried to remove."""

    listed: int = 0
    candidates: int = 0
    removed: tuple[str, ...] = ()
    failed: tuple[str, ...] = ()


@dataclass(frozen=True)
class CleanupResult:
    """What a cleanup batch did, in counts."""

    articles: int
    skipped: int
    removed: int
    failed: int


def is_app_generated_name(name: str) -> bool:
    """True when ``name`` has a shape this app generates (so it is safe to reason about)."""
    return any(shape.fullmatch(name) for shape in APP_NAME_SHAPES)


def _older_than(created_at: str | None, cutoff: datetime) -> bool:
    """True only for a readable, timezone-aware timestamp before ``cutoff``; else keep."""
    if not created_at:
        return False
    try:
        created = datetime.fromisoformat(created_at)
    except ValueError:
        return False
    return created.tzinfo is not None and created < cutoff


def _generated_keys(
    prefix: str, objects: list[StorageObjectInfo], *, cutoff: datetime | None
) -> list[str]:
    """Keys of the listed objects with an app-generated name (and old enough, when ``cutoff``)."""
    return [
        f"{prefix}{obj.name}"
        for obj in objects
        if is_app_generated_name(obj.name)
        and (cutoff is None or _older_than(obj.created_at, cutoff))
    ]


async def _registered_among(db: AsyncSession, *, keys: list[str]) -> set[str]:
    """The ``keys`` any ``article_files`` row holds right now (exact match).

    Deliberately NOT scoped to an article or project (the one read here that is not):
    it only ever KEEPS objects and hands nothing to a client, and a legacy row of
    another article can point into this folder, so any row at all protects the object.
    """
    rows = await db.execute(
        select(ArticleFile.storage_key).where(ArticleFile.storage_key.in_(keys))
    )
    return set(rows.scalars())


def _log_sweep(event: str, *, project_id: UUID, article_id: UUID, result: SweepResult) -> None:
    for start in range(0, max(len(result.removed), len(result.failed), 1), _LOG_KEYS_PER_EVENT):
        logger.info(
            event,
            bucket=ARTICLES_BUCKET,
            project_id=str(project_id),
            article_id=str(article_id),
            listed=result.listed,
            candidates=result.candidates,
            removed_count=len(result.removed),
            failed_count=len(result.failed),
            removed_keys=list(result.removed[start : start + _LOG_KEYS_PER_EVENT]),
            failed_keys=list(result.failed[start : start + _LOG_KEYS_PER_EVENT]),
        )


async def sweep_unregistered_objects(
    db: AsyncSession,
    storage: StorageAdapter,
    *,
    project_id: UUID,
    article_id: UUID,
    now: datetime | None = None,
) -> SweepResult:
    """Remove the article's app-generated objects that no row registers and that are old.

    Never raises: a storage or database error is logged (``article_storage_sweep_failed``)
    and the sweep ends with whatever it had removed (nothing, before the delete).
    """
    prefix = f"{project_id}/{article_id}/"
    cutoff = (now or datetime.now(UTC)) - MIN_AGE
    try:
        in_project = await db.execute(
            select(Article.id).where(Article.id == article_id, Article.project_id == project_id)
        )
        if in_project.scalar_one_or_none() is None:
            logger.warning(
                "article_storage_sweep_skipped",
                reason="article_not_in_project",
                project_id=str(project_id),
                article_id=str(article_id),
            )
            return SweepResult()
        objects = await storage.list_objects(ARTICLES_BUCKET, prefix)
        candidates = _generated_keys(prefix, objects, cutoff=cutoff)
        if not candidates:
            result = SweepResult(listed=len(objects))
        else:
            # Read AFTER the listing: a registration that landed in between is seen here.
            registered = await _registered_among(db, keys=candidates)
            doomed = [key for key in candidates if key not in registered]
            failed = await storage.delete_many(ARTICLES_BUCKET, doomed) if doomed else []
            result = SweepResult(
                listed=len(objects),
                candidates=len(candidates),
                removed=tuple(key for key in doomed if key not in set(failed)),
                failed=tuple(failed),
            )
    except Exception as exc:
        logger.warning(
            "article_storage_sweep_failed",
            project_id=str(project_id),
            article_id=str(article_id),
            error=str(exc),
        )
        return SweepResult()
    if result.removed or result.failed:
        _log_sweep(
            "article_storage_sweep", project_id=project_id, article_id=article_id, result=result
        )
    return result


async def cleanup_deleted_articles_objects(
    db: AsyncSession, storage: StorageAdapter, *, project_id: UUID, article_ids: Sequence[UUID]
) -> CleanupResult:
    """Remove the app-generated leftovers in the folders of articles that were deleted.

    No age rule, because the article is gone; but an article whose row exists at this
    moment is skipped (it may have been restored or never deleted), and any key a row
    still holds anywhere is kept. A failure on one folder is logged and the next one
    goes on. Never raises.
    """
    skipped = removed = failed = 0
    for article_id in article_ids:
        prefix = f"{project_id}/{article_id}/"
        try:
            exists = await db.execute(select(Article.id).where(Article.id == article_id))
            if exists.scalar_one_or_none() is not None:
                skipped += 1
                logger.warning(
                    "article_storage_cleanup_skipped",
                    reason="article_exists",
                    project_id=str(project_id),
                    article_id=str(article_id),
                )
                continue
            objects = await storage.list_objects(ARTICLES_BUCKET, prefix)
            candidates = _generated_keys(prefix, objects, cutoff=None)
            held = await _registered_among(db, keys=candidates) if candidates else set()
            doomed = [key for key in candidates if key not in held]
            not_removed = await storage.delete_many(ARTICLES_BUCKET, doomed) if doomed else []
            result = SweepResult(
                listed=len(objects),
                candidates=len(candidates),
                removed=tuple(key for key in doomed if key not in set(not_removed)),
                failed=tuple(not_removed),
            )
        except Exception as exc:
            failed += 1
            logger.warning(
                "article_storage_cleanup_failed",
                project_id=str(project_id),
                article_id=str(article_id),
                error=str(exc),
            )
            continue
        removed += len(result.removed)
        failed += len(result.failed)
        if result.removed or result.failed:
            _log_sweep(
                "article_storage_cleanup",
                project_id=project_id,
                article_id=article_id,
                result=result,
            )
    return CleanupResult(articles=len(article_ids), skipped=skipped, removed=removed, failed=failed)


def enqueue_storage_sweep(*, project_id: UUID, article_id: UUID) -> None:
    """Queue the sweep of one article's folder; raises whatever the broker raises.

    ``retry=False``: kombu's default publish retry would hold the request for seconds
    when the broker is down, and the caller drops the failure anyway.
    """
    from app.worker.tasks.storage_sweep_tasks import sweep_unregistered_objects_task

    sweep_unregistered_objects_task.apply_async(
        args=(str(project_id), str(article_id)), retry=False
    )


def enqueue_deleted_article_cleanup(*, project_id: UUID, article_ids: Sequence[UUID]) -> None:
    """Queue the leftover cleanup of deleted articles, ``CLEANUP_BATCH`` per task.

    Best effort and never raises: the first failed publish (a broker outage) is logged
    and ends the queuing, the objects that were not queued stay in storage.
    """
    from app.worker.tasks.storage_sweep_tasks import cleanup_deleted_articles_task

    for start in range(0, len(article_ids), CLEANUP_BATCH):
        batch = [str(a) for a in article_ids[start : start + CLEANUP_BATCH]]
        try:
            cleanup_deleted_articles_task.apply_async(args=(str(project_id), batch), retry=False)
        except Exception as exc:
            logger.warning(
                "article_storage_cleanup_enqueue_failed",
                project_id=str(project_id),
                queued=start,
                total=len(article_ids),
                error=str(exc),
            )
            return
