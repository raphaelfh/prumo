"""The caller's article progress per template (spec R7-R12): the stage of the article's resolved run, the caller's own
Finish and the caller's own values. Blind review: for somebody who may not start consensus, no answer and no Finish of a
colleague changes this reply; whoever may is told which articles are ready to compare. The stage is the run's, the same
for every member. Per (instance_id, field_id): the current decision wins when
resolve_reviewer_value resolves it, else the newest non-empty human proposal; an absent_reason marker is filled (§IX)."""

from collections.abc import Collection
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.article_progress_repository import ArticleProgressRepository
from app.schemas.article_progress import (
    ArticleProgressInstanceRead,
    ArticleProgressItemRead,
    ArticleProgressKind,
    ArticleProgressRead,
    ArticleProgressValueRead,
)
from app.schemas.extraction_run import OthersOnRun
from app.services.extraction_reviewer_ready_service import ExtractionReviewerReadyService
from app.services.extraction_run_read_service import caller_can_see_peers, is_run_arbitrator
from app.services.project_template_active_service import owned_template
from app.services.required_answers import incomplete_assessments
from app.services.value_semantics import is_value_empty, resolve_reviewer_value


async def articles_ready_to_compare(
    db: AsyncSession, *, project_id: UUID, template_id: UUID, user_id: UUID, kind: str
) -> set[UUID] | None:
    """Articles everybody has finished and nobody has compared yet, for whoever may start consensus.

    None for anybody else, who is not told. The lists and any count of them ask this one function.
    """
    if not await is_run_arbitrator(db, project_id, user_id):
        return None
    return await ExtractionReviewerReadyService(db).articles_everybody_finished(
        project_id=project_id,
        template_id=template_id,
        caller_id=user_id,
        include_peers=await caller_can_see_peers(
            db, project_id=project_id, user_id=user_id, kind=kind
        ),
    )


async def others_told(
    db: AsyncSession, *, project_id: UUID, user_id: UUID, run_ids: Collection[UUID]
) -> dict[UUID, OthersOnRun]:
    """``others_on_runs`` for whoever may start consensus; empty for anybody else, who is not told."""
    if not run_ids or not await is_run_arbitrator(db, project_id, user_id):
        return {}
    return await ExtractionReviewerReadyService(db).others_on_runs(
        project_id=project_id, user_id=user_id, run_ids=run_ids
    )


async def get_article_progress(
    db: AsyncSession,
    *,
    project_id: UUID,
    template_id: UUID,
    user_id: UUID,
    kind: ArticleProgressKind,
) -> ArticleProgressRead:
    await owned_template(db, project_id=project_id, template_id=template_id, kind=kind)
    repo = ArticleProgressRepository(db)
    instances = await repo.list_instances(project_id=project_id, template_id=template_id)
    runs = {
        run.article_id: run
        for run in await repo.list_run_states(
            project_id=project_id, template_id=template_id, user_id=user_id
        )
    }
    to_compare = await articles_ready_to_compare(
        db, project_id=project_id, template_id=template_id, user_id=user_id, kind=kind
    )
    others = await others_told(
        db, project_id=project_id, user_id=user_id, run_ids=[run.run_id for run in runs.values()]
    )
    incomplete = await incomplete_assessments(
        db,
        project_id=project_id,
        run_ids=[run.run_id for run in runs.values()] if kind == "quality_assessment" else (),
    )
    items: dict[UUID, ArticleProgressItemRead] = {}
    for article_id in sorted({inst.article_id for inst in instances} | runs.keys()):
        run = runs.get(article_id)
        items[article_id] = ArticleProgressItemRead(
            article_id=article_id,
            stage=None if run is None else run.stage,  # type: ignore[arg-type]
            finished_by_caller=run is not None and run.finished_by_caller,
            ready_to_compare=None if to_compare is None else article_id in to_compare,
            others=None if run is None else others.get(run.run_id),
            published_unanswered=0 if run is None else incomplete.get(run.run_id, 0),
            instances=[],
            values=[],
        )
    if not instances:
        return ArticleProgressRead(articles=list(items.values()))
    article_of: dict[UUID, UUID] = {}
    for inst in instances:
        items[inst.article_id].instances.append(
            ArticleProgressInstanceRead(id=inst.id, entity_type_id=inst.entity_type_id)
        )
        article_of[inst.id] = inst.article_id
    rows = await repo.list_caller_values(
        project_id=project_id, template_id=template_id, user_id=user_id, kind=kind
    )
    winners: dict[tuple[UUID, UUID], Any] = {}
    for row in rows:  # pass 1: the caller's current decisions
        if row.source == "state" and row.decision is not None:
            resolved = resolve_reviewer_value(row.decision, row.value, row.proposed_value)
            if resolved is not None:
                winners.setdefault((row.instance_id, row.field_id), resolved)
    for row in rows:  # pass 2: human proposals, newest first (statement order)
        if row.source == "proposal" and not is_value_empty(row.value):
            winners.setdefault((row.instance_id, row.field_id), row.value)
    for (instance_id, field_id), value in winners.items():
        owner = article_of.get(instance_id)  # None for an article-less instance
        if owner is not None:
            items[owner].values.append(
                ArticleProgressValueRead(instance_id=instance_id, field_id=field_id, value=value)
            )
    return ArticleProgressRead(articles=list(items.values()))
