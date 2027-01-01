"""The one oracle for writes against an ``ExtractionRun``.

Every write prologue — recording a proposal, a reviewer decision or a
consensus decision, landing AI results, kicking off an attempt — asks the
same questions, in this order, under one row lock:

1. Does the run exist?                         -> ``RunWriteError(reason="missing")``
2. Is it in a stage this write may land in?    -> ``RunWriteError(reason="stage")``
3. Do the client-supplied ids sit on its coordinate?
   - the entry, in the run's article and template -> ``RunWriteError(reason="entry")``
   - the field, in the entry's section            -> ``RunWriteError(reason="coordinate")``

A refusal's text reaches a person, so it names no id; the ids go to the log.

:func:`open_run_for_write` answers them; the stage sets it takes are the
classmethods on :class:`ExtractionRunStage`. :func:`load_run_for_update` is
the lock primitive underneath, kept for the transition writers
(``run_lifecycle_service``) whose gate is ``_ALLOWED_TRANSITIONS`` (or the
one source stage a finalize / reopen leaves) and whose refusals are the
lifecycle's own errors. :func:`assert_instance_in_coordinate` is the kickoff-surface
sibling: an instance against an explicit coordinate when no run exists yet.

Lock contract (``SELECT … FOR UPDATE``):

- The caller MUST be inside an open transaction (every prumo service call is).
- The lock is released when that transaction commits or rolls back. A
  concurrent ``advance_stage`` blocks until then, which closes the TOCTOU
  between the stage read and the write.
- The row is read with ``populate_existing``, so a run object already in the
  identity map (loaded before an LLM call) takes the locked row's stage,
  never a stale one. Sessions run ``autoflush=False``: pending changes on
  that object are overwritten, so callers flush their own run edits first
  (the lifecycle does).
- Never hold it across external work: a worker-owned ``AiExtraction``
  commits (``before_external_work``) before PDF assembly and every model
  call, and ``ProposalLanding`` takes it only for the result transaction.
"""

from __future__ import annotations

from collections.abc import Collection, Sequence
from typing import Final, Literal
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError
from app.core.logging import get_logger
from app.models.extraction import ExtractionRun, ExtractionRunStage, StageSet
from app.repositories.extraction_repository import ExtractionInstanceRepository
from app.schemas.extraction import ExtractionErrorCode
from app.services.advisory_locks import take_advisory_xact_lock

logger = get_logger(__name__)

RunWriteRefusal = Literal["missing", "stage", "entry", "coordinate"]


class RunWriteError(Exception):
    """The run refused a write; ``reason`` says why. HTTP translation in the router.

    One type for every refusal so each caller translates one error. ``entry``
    is the same for an entry that is gone and for one of another article, so
    the answer never tells whether an id exists elsewhere.
    """

    def __init__(
        self,
        message: str,
        *,
        reason: RunWriteRefusal,
        run_id: UUID | None,
        stage: str | None = None,
    ) -> None:
        super().__init__(message)
        self.reason = reason
        self.run_id = run_id
        self.stage = stage

    @property
    def run_busy(self) -> bool:
        """The run is in consensus: AI work waits, it is not a bad request."""
        return self.reason == "stage" and self.stage == ExtractionRunStage.CONSENSUS.value

    @property
    def run_finalized(self) -> bool:
        """The coordinate's run is finalized: reopen it before running AI again."""
        return self.reason == "stage" and self.stage == ExtractionRunStage.FINALIZED.value


RUN_BUSY_MESSAGE = "AI extraction is paused while this article is in consensus."


class RunBusyError(AppError):
    """An AI extraction kickoff hit a run in consensus (``RunWriteError.run_busy``).

    Adjudication accepts no new AI proposals, so the kickoff is refused as a
    typed 409 (``error.code = "RUN_BUSY"``) the frontend can word, instead of
    the bare 400 ``HTTP_ERROR``. The worker classifies the same refusal into
    ``ExtractionErrorCode.RUN_BUSY`` with :data:`RUN_BUSY_MESSAGE`.
    """

    def __init__(self, run_id: UUID | None) -> None:
        super().__init__(
            code="RUN_BUSY",
            message=RUN_BUSY_MESSAGE,
            status_code=409,
            details={"run_id": str(run_id)},
        )


RUN_FINALIZED_MESSAGE = "The answers of this article are published. Reopen it to run AI again."


class RunFinalizedError(AppError):
    """An AI kickoff hit a finalized run (``RunWriteError.run_finalized``);
    sibling of :class:`RunBusyError`.

    Typed 409 (``error.code = "RUN_FINALIZED"``). The worker classifies the
    same refusal into ``ExtractionErrorCode.RUN_FINALIZED`` with
    :data:`RUN_FINALIZED_MESSAGE`.
    """

    def __init__(self, run_id: UUID | None) -> None:
        super().__init__(
            code="RUN_FINALIZED",
            message=RUN_FINALIZED_MESSAGE,
            status_code=409,
            details={"run_id": str(run_id)},
        )


class EntryRemovedError(AppError):
    """An answer was sent for an entry that is no longer in the article.

    Typed 409 (``error.code = "ENTRY_REMOVED"``). It names nobody.
    """

    def __init__(self) -> None:
        super().__init__(
            code=ExtractionErrorCode.ENTRY_REMOVED.value,
            message=(
                "This entry was removed by someone in your team. Your answer in it was not saved."
            ),
            status_code=409,
        )


class EntriesClosedError(AppError):
    """An entry was to be added or renamed in an article that takes no answers now.

    Typed 409 (``error.code = "ENTRIES_CLOSED"``), for everybody: comparing answers adds no
    entry, so whoever settles differences has no door here either.
    """

    def __init__(self) -> None:
        super().__init__(
            code=ExtractionErrorCode.ENTRIES_CLOSED.value,
            message="This article is closed for answers. Reopen it to change its entries.",
            status_code=409,
        )


async def load_run_for_update(db: AsyncSession, run_id: UUID) -> ExtractionRun | None:
    """Lock the run row and refresh it from the locked read."""
    stmt = (
        select(ExtractionRun)
        .where(ExtractionRun.id == run_id)
        .with_for_update()
        .execution_options(populate_existing=True)
    )
    return (await db.execute(stmt)).scalar_one_or_none()


async def lock_runs_at(
    db: AsyncSession, *, project_id: UUID, article_id: UUID, template_id: UUID
) -> Sequence[str]:
    """Lock every run of one article and template; return their stages.

    For a write on the entries themselves, which belong to the coordinate and not to one
    run: adding an entry and removing the one above it wait for each other, and for every
    answer. Call it after ``hold_for_extraction`` where that applies.

    The coordinate's advisory lock comes first, as where a session opens and a template is
    published: a publish locks the template and then its runs, and an entry needs the template
    (its foreign key) after the runs. Without it the two deadlock.
    """
    await take_advisory_xact_lock(db, article_id, template_id)
    stmt = (
        select(ExtractionRun.stage)
        .where(
            ExtractionRun.project_id == project_id,
            ExtractionRun.article_id == article_id,
            ExtractionRun.template_id == template_id,
        )
        .order_by(ExtractionRun.id)
        .with_for_update()
    )
    return (await db.execute(stmt)).scalars().all()


async def hold_open_for_entries(
    db: AsyncSession, *, project_id: UUID, article_id: UUID, template_id: UUID
) -> None:
    """:func:`lock_runs_at`, refusing unless the article takes answers now.

    An article nobody started has no run and is open. A reopened one keeps its published run
    beside the new one, so one run that takes answers is enough.
    """
    stages = set(
        await lock_runs_at(
            db, project_id=project_id, article_id=article_id, template_id=template_id
        )
    )
    if stages and not stages & {ExtractionRunStage.PENDING, ExtractionRunStage.EXTRACT}:
        raise EntriesClosedError


async def open_run_for_write(
    db: AsyncSession,
    run_id: UUID,
    *,
    expect: StageSet,
    instance_id: UUID | None = None,
    field_id: UUID | None = None,
) -> ExtractionRun:
    """Lock the run, gate its stage on ``expect``, bind the coordinate; one error.

    ``instance_id`` and ``field_id`` travel together: pass both to also
    assert the (run, instance, field) triplet, neither for a run-level write.
    """
    if (instance_id is None) != (field_id is None):
        raise TypeError("open_run_for_write: instance_id and field_id travel together")
    run = await load_run_for_update(db, run_id)
    if run is None:
        raise RunWriteError(RUN_NOT_FOUND_MESSAGE, reason="missing", run_id=run_id)
    if run.stage not in expect:
        raise RunWriteError(
            moved_on_message(run.stage), reason="stage", run_id=run_id, stage=run.stage
        )
    if instance_id is not None and field_id is not None:
        await assert_on_coordinates(db, run_id=run_id, coordinates=[(instance_id, field_id)])
    return run


RUN_NOT_FOUND_MESSAGE = "This article's form was not found. Reload the page."

_STANDS: Final[dict[str, str]] = {
    ExtractionRunStage.PENDING.value: "This article has not been started yet",
    ExtractionRunStage.EXTRACT.value: "This article is still being answered",
    ExtractionRunStage.CONSENSUS.value: "Consensus has already started for this article",
    ExtractionRunStage.FINALIZED.value: "This article is already published",
    ExtractionRunStage.CANCELLED.value: "The work on this article was cancelled",
}


def moved_on_message(stage: str) -> str:
    """Why a step or an answer came too early or too late. A person reads it on the run screen."""
    return f"{_STANDS[stage]}, so nothing was changed. Reload the page to see it as it is now."


async def assert_on_coordinates(
    db: AsyncSession, *, run_id: UUID, coordinates: Collection[tuple[UUID, UUID]]
) -> None:
    """Every ``(instance, field)`` in ``coordinates`` sits on the run.

    Coherent means the instance belongs to the run's template AND article
    (runs and instances are both per-article, so a template-coherent instance
    from another article is still refused — #79), and the field belongs to
    the instance's entity type. :func:`open_run_for_write` binds one;
    ``ProposalLanding`` a section's and ``keep_published`` a form's, each in
    this one read, under the run lock they already hold.
    """
    wanted = set(coordinates)
    found = {
        (instance_id, field_id)
        for instance_id, field_id in (
            await db.execute(
                text(
                    """
                    SELECT i.id, f.id
                    FROM unnest(CAST(:instance_ids AS uuid[]), CAST(:field_ids AS uuid[]))
                      AS wanted(instance_id, field_id)
                    JOIN public.extraction_runs r ON r.id = :run_id
                    JOIN public.extraction_instances i
                      ON i.id = wanted.instance_id
                     AND i.template_id = r.template_id
                     AND i.article_id = r.article_id
                    JOIN public.extraction_fields f
                      ON f.id = wanted.field_id AND f.entity_type_id = i.entity_type_id
                    """
                ),
                {
                    "run_id": run_id,
                    "instance_ids": [instance_id for instance_id, _ in wanted],
                    "field_ids": [field_id for _, field_id in wanted],
                },
            )
        ).all()
    }
    missing = wanted - found
    if not missing:
        return
    entries = {instance_id for instance_id, _ in wanted}
    there = set(
        (
            await db.scalars(
                text(
                    """
                    SELECT i.id FROM public.extraction_instances i
                    JOIN public.extraction_runs r
                      ON r.id = :run_id
                     AND i.template_id = r.template_id
                     AND i.article_id = r.article_id
                    WHERE i.id = ANY(:instance_ids)
                    """
                ),
                {"run_id": run_id, "instance_ids": list(entries)},
            )
        ).all()
    )
    gone = entries - there
    logger.warning(
        "run_write_off_coordinate",
        run_id=str(run_id),
        coordinates=sorted(f"{instance}/{field}" for instance, field in missing),
        entry_found=not gone,
    )
    if gone:
        raise RunWriteError(
            "This entry is no longer in the article. Reload the page.",
            reason="entry",
            run_id=run_id,
        )
    raise RunWriteError(
        "This question is not on the article's form any more. Reload the page.",
        reason="coordinate",
        run_id=run_id,
    )


async def assert_instance_in_coordinate(
    db: AsyncSession,
    *,
    instance_id: UUID,
    project_id: UUID,
    article_id: UUID,
    template_id: UUID,
) -> None:
    """Refuse a client-supplied ``parent_instance_id`` that is not on the coordinate.

    The BOLA guard of the kickoff surface, where no run exists yet on a first
    extraction. The api layer may not reach a repository, so the scoped lookup
    is exposed here; :meth:`ExtractionInstanceRepository.get_in_coordinate`
    holds the predicate this and the extraction service share.
    """
    found = await ExtractionInstanceRepository(db).get_in_coordinate(
        instance_id,
        project_id=project_id,
        article_id=article_id,
        template_id=template_id,
    )
    if found is None:
        raise RunWriteError(
            "This entry is no longer in the article. Reload the page.",
            reason="entry",
            run_id=None,
        )
