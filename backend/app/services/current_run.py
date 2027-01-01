"""The current run for a (project, article, template) coordinate — the one
resolver. The ranking itself is stated once, in
``app.repositories.current_run_repository``.

Readers:

* ``current_by_article`` / ``current_by_template`` — the current run, a
  cancelled one included: export, the agent reads and the MCP article status
  count a cancelled coordinate as such;
* ``resolve`` / ``resolve_by_article`` — the resolved run (live, else
  finalized): what the extraction form shows.

Writers, both under the coordinate's ``(article, template)`` advisory lock so
their SELECT-then-INSERT cannot race (the 0045 index backstops any path that
skips it), the project row held first (``hold_for_extraction``):

* ``open_for_session`` — the HITL session's run: the resolved run (a finalized
  one is shown read-only, never forked), else a new one;
* ``resolve_or_create_extract`` — standalone AI extraction's run: the live run,
  else a new one; a live run in consensus, or a finalized run, is refused with
  the run-write oracle's ``RunWriteError(reason="stage")``.
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any
from uuid import UUID

from sqlalchemy import Select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.extraction import ExtractionRun, ExtractionRunStage
from app.repositories.current_run_repository import current_runs, resolved_runs
from app.services.advisory_locks import take_advisory_xact_lock
from app.services.extraction_run_write import RunWriteError
from app.services.run_lifecycle_service import RunLifecycleService


class CurrentRunResolver:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def _load(self, stmt: Select[tuple[ExtractionRun]]) -> Sequence[ExtractionRun]:
        # populate_existing: a run already in the identity map is refreshed, so
        # the caller's stage checks see the row the ranking saw, not a copy a
        # raw UPDATE (or another statement) has since made stale.
        return (
            (await self.db.execute(stmt.execution_options(populate_existing=True))).scalars().all()
        )

    async def current_by_article(
        self, *, project_id: UUID, template_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, ExtractionRun]:
        """The current run (cancelled included) per article that has one."""
        if not article_ids:
            return {}
        stmt = current_runs(
            ExtractionRun.article_id,
            ExtractionRun.project_id == project_id,
            ExtractionRun.template_id == template_id,
            ExtractionRun.article_id.in_(article_ids),
        )
        return {run.article_id: run for run in await self._load(stmt)}

    async def current_by_template(
        self, *, project_id: UUID, article_id: UUID
    ) -> dict[UUID, ExtractionRun]:
        """The current run (cancelled included) per template the article has one on."""
        stmt = current_runs(
            ExtractionRun.template_id,
            ExtractionRun.project_id == project_id,
            ExtractionRun.article_id == article_id,
        )
        return {run.template_id: run for run in await self._load(stmt)}

    async def resolve_by_article(
        self, *, project_id: UUID, template_id: UUID, article_ids: Sequence[UUID]
    ) -> dict[UUID, ExtractionRun]:
        """The resolved run (live, else finalized) per article that has one."""
        if not article_ids:
            return {}
        stmt = resolved_runs(
            ExtractionRun.article_id,
            ExtractionRun.project_id == project_id,
            ExtractionRun.template_id == template_id,
            ExtractionRun.article_id.in_(article_ids),
        )
        return {run.article_id: run for run in await self._load(stmt)}

    async def resolve(
        self, *, project_id: UUID, article_id: UUID, template_id: UUID
    ) -> ExtractionRun | None:
        """The coordinate's resolved run: live, else finalized, else None."""
        resolved = await self.resolve_by_article(
            project_id=project_id, template_id=template_id, article_ids=[article_id]
        )
        return resolved.get(article_id)

    async def open_for_session(
        self,
        *,
        project_id: UUID,
        article_id: UUID,
        template_id: UUID,
        user_id: UUID,
        parameters: dict[str, Any],
    ) -> tuple[ExtractionRun, bool]:
        """The run a HITL session exposes: the resolved run, else a new one; a
        pending run is parked in EXTRACT. A finalized run is returned as is —
        forking past it would silently abandon its published values; reopen is
        its own explicit action. ``created`` is True only for a new row."""
        await RunLifecycleService(self.db).hold_article(
            project_id=project_id, article_id=article_id
        )
        await take_advisory_xact_lock(self.db, article_id, template_id)
        run = await self.resolve(
            project_id=project_id, article_id=article_id, template_id=template_id
        )
        if run is None:
            return await self._create_in_extract(
                project_id, article_id, template_id, user_id, parameters
            ), True
        return await self._park_in_extract(run, user_id), False

    async def resolve_or_create_extract(
        self,
        *,
        project_id: UUID,
        article_id: UUID,
        template_id: UUID,
        user_id: UUID,
        parameters: dict[str, Any] | None = None,
    ) -> tuple[ExtractionRun, bool]:
        """The live run in EXTRACT for standalone AI extraction, created only
        when the coordinate has none (cancelled runs do not count) — AI work
        lands on the run the reviewer is editing instead of forking a shadow
        run. A live run in CONSENSUS is refused (``RunWriteError``, reason
        ``stage``): adjudication accepts no new AI proposals. A FINALIZED run
        is refused the same way: forking past it would silently abandon its
        published values, so AI extraction waits until it is reopened.

        ``created=True`` → the caller owns the run's lifecycle
        (start/complete/fail); ``created=False`` → session-owned, hands off.
        """
        await RunLifecycleService(self.db).hold_article(
            project_id=project_id, article_id=article_id
        )
        await take_advisory_xact_lock(self.db, article_id, template_id)
        run = await self.resolve(
            project_id=project_id, article_id=article_id, template_id=template_id
        )
        if run is not None and run.stage == ExtractionRunStage.FINALIZED.value:
            raise RunWriteError(
                "The answers of this article are published. Reopen it to run AI again.",
                reason="stage",
                run_id=run.id,
                stage=run.stage,
            )
        if run is None:
            return await self._create_in_extract(
                project_id, article_id, template_id, user_id, parameters
            ), True
        if run.stage == ExtractionRunStage.CONSENSUS.value:
            raise RunWriteError(
                f"Run {run.id} is in consensus; AI extraction can only "
                "target a run in the extract stage",
                reason="stage",
                run_id=run.id,
                stage=run.stage,
            )
        return await self._park_in_extract(run, user_id), False

    async def _create_in_extract(
        self,
        project_id: UUID,
        article_id: UUID,
        template_id: UUID,
        user_id: UUID,
        parameters: dict[str, Any] | None,
    ) -> ExtractionRun:
        lifecycle = RunLifecycleService(self.db)
        run = await lifecycle.create_run(
            project_id=project_id,
            article_id=article_id,
            project_template_id=template_id,
            user_id=user_id,
            parameters=parameters,
        )
        return await lifecycle.advance_stage(
            run_id=run.id, target_stage=ExtractionRunStage.EXTRACT, user_id=user_id
        )

    async def _park_in_extract(self, run: ExtractionRun, user_id: UUID) -> ExtractionRun:
        """A pending run is advanced to EXTRACT; any other stage is returned as is."""
        if run.stage != ExtractionRunStage.PENDING.value:
            return run
        return await RunLifecycleService(self.db).advance_stage(
            run_id=run.id, target_stage=ExtractionRunStage.EXTRACT, user_id=user_id
        )
