"""Advance one AI batch (spec 2026-09-15 §8): claim, guard, dispatch, stop.

Called by the ``advance_extraction_batch`` task after a kickoff, after every
attempt's success or final failure (Celery ``link`` / ``link_error``), and on
Resume. A per-batch advisory lock serializes calls: a second call waits, then
recounts, so a freed slot is never lost. Every write commits before the queue
is touched.

Why the lock lives on a connection of its own
---------------------------------------------
``pg_advisory_lock`` is scoped to the Postgres *backend session*, and a
SQLAlchemy ``Session`` releases its connection at the end of every
transaction. Under ``worker_session()`` (NullPool) releasing CLOSES the
connection, so taking the lock on ``self.db`` would drop it at the FIRST
commit — and ``_advance`` commits repeatedly, because ``prepare_request``
commits mid-loop. That left the claim/dispatch loop unserialized (two
completion callbacks could claim and dispatch the same item), made the unlock
run against a backend that never held the lock, and — on the pooled API
engine — returned a connection to the pool still holding a lock nothing could
release.

Restructuring ``advance`` to contain no commit is not available: committing
before queue IO is the design. So the lock is taken on a DEDICATED connection
held for the whole call, which decouples its lifetime from the domain
session's transaction churn. Cost: one extra connection for the duration of an
advance.

Why the work runs on primitives, not ORM instances
--------------------------------------------------
A skip that discards writes rolls the session back, and a rollback expires
every instance in it regardless of ``expire_on_commit=False``. Touching an
expired ``batch``/``item`` afterwards triggers an implicit refresh from async
code, which aborts the whole advance — so with ``max_retries=0`` no callback
fires for the rest of the batch. Everything after the claim therefore runs on
a ``_BatchContext`` of plain values plus ``(item_id, article_id)`` tuples
snapshotted while the session is still clean.
"""

from __future__ import annotations

from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from uuid import UUID, uuid4, uuid5

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import ConflictError, NotFoundError
from app.core.logging import get_logger
from app.models.extraction import ExtractionRunStage
from app.models.extraction_attempt import ExtractionAttempt
from app.models.extraction_batch import ExtractionBatch, ExtractionBatchItem
from app.models.extraction_versioning import TemplateKind
from app.repositories.extraction_batch_repository import ExtractionBatchRepository
from app.schemas.extraction import SectionExtractionRequest
from app.schemas.extraction_batch import ATTEMPT_LIVE, ATTEMPT_LIVE_WINDOW, ENGINE_STOP_CODES
from app.services.advisory_locks import engine_behind, session_advisory_lock
from app.services.article_read_service import (
    ArticleNotFoundError,
    ArticleRemovedDuplicateError,
    owned_articles,
)
from app.services.extraction_attempt_service import ExtractionAttemptService
from app.services.extraction_batch_agent_guard import agent_stop_reason
from app.services.extraction_batch_guards import (
    run_write_reason,
    runs_with_ai_suggestions,
    runs_with_owner_live_attempt,
)
from app.services.extraction_run_write import RunWriteError, open_run_for_write
from app.services.hitl_session_service import (
    ArticleNotInProjectError,
    HITLSessionInputError,
    HITLSessionService,
)
from app.services.project_template_active_service import (
    ProjectTemplateNotFoundError,
    owned_template,
)
from app.services.run_lifecycle_service import InvalidStageTransitionError

logger = get_logger(__name__)

EnqueueAttempt = Callable[[ExtractionAttempt, UUID], Awaitable[None]]

_REQUEST_NAMESPACE = UUID("6f0d0c1e-7a47-4f5e-9d61-3b1f0f4a9b20")


def _halted_item_reason(batch: ExtractionBatch) -> str:
    """The reason a halted batch's queued items carry, picked by why it halted."""
    if batch.cancelled_at is not None:
        return "CANCELLED"
    if batch.stop_code in ENGINE_STOP_CODES:
        return "STOPPED_ENGINE_ERROR"
    return "STOPPED_AGENT_GUARD"


def batch_request_id(item_id: UUID) -> UUID:
    """The attempt request id of a batch item — stable, so Resume is idempotent."""
    return uuid5(_REQUEST_NAMESPACE, str(item_id))


@dataclass(frozen=True)
class _BatchContext:
    """The batch's identity as plain values — survives a rollback, unlike the ORM row."""

    batch_id: UUID
    project_id: UUID
    owner_id: UUID
    template_id: UUID
    skip_articles_with_ai_suggestions: bool


class ExtractionBatchDispatcher:
    MAX_IN_FLIGHT = 2
    #: An in-flight attempt untouched this long no longer holds a slot, blocks
    #: G9, or keeps its batch active for G5b; Resume re-enqueues it. Defined
    #: beside ``ATTEMPT_LIVE`` so every in-flight reader shares one window.
    LIVE_WINDOW = ATTEMPT_LIVE_WINDOW
    #: How long to wait for the per-batch lock before giving up. The task shares
    #: the ``extractions`` queue with the LLM jobs whose completion releases the
    #: lock, so an unbounded wait can occupy the very worker slots needed to
    #: free it. Giving up is correct: the holder recounts before it finishes.
    LOCK_TIMEOUT_MS = 5_000

    def __init__(
        self,
        db: AsyncSession,
        *,
        enqueue: EnqueueAttempt,
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.db = db
        self.enqueue = enqueue
        self.now = now
        self.batches = ExtractionBatchRepository(db)

    async def advance(self, batch_id: UUID, *, reenqueue_stale: bool = False) -> None:
        async with self._batch_lock(batch_id) as acquired:
            if not acquired:
                # Another advance holds the lock and will recount before it
                # finishes, so there is nothing for this one to do.
                logger.info("extraction_batch.advance_contended", batch_id=str(batch_id))
                return
            try:
                await self._advance(batch_id, reenqueue_stale=reenqueue_stale)
                await self.db.commit()
            except Exception:
                await self.db.rollback()
                raise

    @asynccontextmanager
    async def _batch_lock(self, batch_id: UUID) -> AsyncIterator[bool]:
        """Hold this batch's advisory lock for the whole call; yields whether it was taken."""
        async with session_advisory_lock(
            engine_behind(self.db),
            f"extraction_batch:{batch_id}",
            timeout_ms=self.LOCK_TIMEOUT_MS,
        ) as acquired:
            yield acquired

    async def _advance(self, batch_id: UUID, *, reenqueue_stale: bool) -> None:
        batch = await self.db.get(ExtractionBatch, batch_id)
        if batch is None:
            return  # cascaded away with its project, tool or owner

        if batch.cancelled_at is not None or batch.stop_code is not None:
            await self.batches.cancel_queued(batch.id, _halted_item_reason(batch))
            await self.db.commit()
            return

        failure = await self.batches.engine_stop_failure(batch.id)
        if failure is not None:
            await self._stop(batch.id, failure, "STOPPED_ENGINE_ERROR")
            return

        if batch.agent_plan_digest is not None and (
            guard := await agent_stop_reason(self.db, batch)
        ):
            await self._stop(batch.id, guard, "STOPPED_AGENT_GUARD")
            return

        # From here on nothing reads the ORM row: a skip may roll back and
        # expire it, and the dispatch loop must survive that.
        ctx = _BatchContext(
            batch_id=batch.id,
            project_id=batch.project_id,
            owner_id=batch.owner_id,
            template_id=batch.template_id,
            skip_articles_with_ai_suggestions=batch.skip_articles_with_ai_suggestions,
        )

        if reenqueue_stale:
            stale = await self.batches.stale_dispatched_attempts(
                ctx.batch_id, before=self.now() - self.LIVE_WINDOW
            )
            await self.db.commit()
            for attempt in stale:
                await self.enqueue(attempt, ctx.batch_id)

        # G6/G7 are constant for the whole advance: same owner, same project,
        # same tool. Resolve once rather than per item.
        kind = await self._template_kind(ctx)
        is_reviewer = await self._is_reviewer(ctx)
        while True:
            live_since = self.now() - self.LIVE_WINDOW
            capacity = self.MAX_IN_FLIGHT - await self.batches.count_in_flight(
                ctx.batch_id, since=live_since
            )
            if capacity <= 0:
                return
            claimed = await self.batches.claim_queued(ctx.batch_id, capacity)
            if not claimed:
                await self.db.commit()
                return
            # Snapshot while the session is still clean — see the module docstring.
            targets = [(item.id, item.article_id) for item in claimed]
            for item_id, article_id in targets:
                await self._dispatch_one(ctx, item_id, article_id, kind, is_reviewer=is_reviewer)

    async def _stop(self, batch_id: UUID, stop: tuple[str, str | None], item_reason: str) -> None:
        """Stop the batch and withhold its queued items; in-flight ones finish.

        A cancel that landed after the batch was read wins: the conditional
        write then matches nothing, and the cancel already withheld the items.
        """
        if await self.batches.stop(batch_id, *stop):
            await self.batches.cancel_queued(batch_id, item_reason)
            logger.warning("extraction_batch.stopped", batch_id=str(batch_id), stop_code=stop[0])
        await self.db.commit()

    async def _template_kind(self, ctx: _BatchContext) -> str | None:
        try:
            template = await owned_template(
                self.db, project_id=ctx.project_id, template_id=ctx.template_id
            )
        except ProjectTemplateNotFoundError:
            return None
        return str(template.kind) if template.is_active else None

    async def _is_reviewer(self, ctx: _BatchContext) -> bool:
        """G6 — the SQL helper the RLS policies call, never a hand-rolled copy."""
        return bool(
            (
                await self.db.execute(
                    text("SELECT public.is_project_reviewer(:pid, :uid)"),
                    {"pid": str(ctx.project_id), "uid": str(ctx.owner_id)},
                )
            ).scalar_one()
        )

    async def _dispatch_one(
        self,
        ctx: _BatchContext,
        item_id: UUID,
        article_id: UUID,
        kind: str | None,
        *,
        is_reviewer: bool,
    ) -> None:
        reason = await self._preflight(ctx, article_id, kind, is_reviewer=is_reviewer)
        if reason is not None:
            await self._skip(item_id, reason)
            return
        assert kind is not None

        try:
            session = await HITLSessionService(self.db).open_or_resume(
                kind=TemplateKind(kind),
                project_id=ctx.project_id,
                article_id=article_id,
                user_id=ctx.owner_id,
                project_template_id=ctx.template_id,
            )
            run_id = session.run_id
            reason = await self._run_reason(ctx, item_id, run_id)
            if reason is not None:
                await self._skip(item_id, reason)
                return
            attempt = await ExtractionAttemptService(self.db).prepare_request(
                # Built from a dict, not kwargs: every field carries a camelCase
                # alias, so keyword construction is a mypy `call-arg` error the
                # ratchet would have to grandfather (see .mypy_baseline's
                # section_extraction.py entry). ``populate_by_name`` accepts the
                # field names here, and validation is identical.
                SectionExtractionRequest.model_validate(
                    {
                        "request_id": batch_request_id(item_id),
                        "project_id": ctx.project_id,
                        "article_id": article_id,
                        "template_id": ctx.template_id,
                        "run_id": run_id,
                        "extract_all_sections": kind == TemplateKind.EXTRACTION.value,
                        "skip_fields_with_human_proposals": True,
                    }
                ),
                ctx.owner_id,
                job_id=str(uuid4()),
            )
        except (
            ArticleNotInProjectError,
            HITLSessionInputError,
            NotFoundError,
            ConflictError,
            ArticleRemovedDuplicateError,
        ):
            await self._skip(item_id, "NO_LONGER_AVAILABLE", discard_writes=True)
            return
        except (InvalidStageTransitionError, RunWriteError):
            await self._skip(item_id, "RUN_NOT_EDITABLE", discard_writes=True)
            return

        item = await self.db.get(ExtractionBatchItem, item_id)
        if item is None:
            return  # deleted under us; the attempt is orphaned but harmless
        item.attempt_id, item.status = attempt.id, "dispatched"
        await self.db.commit()
        if attempt.status in ATTEMPT_LIVE:
            await self.enqueue(attempt, ctx.batch_id)

    async def _preflight(
        self,
        ctx: _BatchContext,
        article_id: UUID,
        kind: str | None,
        *,
        is_reviewer: bool,
    ) -> str | None:
        """G6 reviewer role, G7 article and tool still there."""
        if not is_reviewer or kind is None:
            return "NO_LONGER_AVAILABLE"
        try:
            await owned_articles(self.db, project_id=ctx.project_id, article_ids=[article_id])
        except ArticleNotFoundError:
            return "NO_LONGER_AVAILABLE"
        return None

    async def _run_reason(self, ctx: _BatchContext, item_id: UUID, run_id: UUID) -> str | None:
        """G8 run stage, G9 owner already running AI, G10 existing AI suggestions.

        G8 is the shared write oracle; the row stays locked through the
        attempt's commit (or the skip's), so the stage it read is the one
        ``prepare_request`` lands on.
        """
        try:
            await open_run_for_write(self.db, run_id, expect=ExtractionRunStage.EXTRACT.only())
        except RunWriteError as exc:
            return run_write_reason(exc)
        if run_id in await runs_with_owner_live_attempt(
            self.db,
            run_ids=[run_id],
            owner_id=ctx.owner_id,
            since=self.now() - self.LIVE_WINDOW,
            exclude_request_id=batch_request_id(item_id),
        ):
            return "AI_ALREADY_RUNNING"
        if ctx.skip_articles_with_ai_suggestions and run_id in await runs_with_ai_suggestions(
            self.db, [run_id]
        ):
            return "ALREADY_HAS_AI_SUGGESTIONS"
        return None

    async def _skip(self, item_id: UUID, reason: str, *, discard_writes: bool = False) -> None:
        # Only a half-done session open has writes to discard; a guard skip has
        # none. Re-fetch by id rather than merging: the rollback above expired
        # every instance, and merging one re-reads it implicitly.
        if discard_writes:
            await self.db.rollback()
        item = await self.db.get(ExtractionBatchItem, item_id)
        if item is None:
            return
        item.status, item.reason_code = "skipped", reason
        await self.db.commit()
