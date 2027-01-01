"""The caller's article progress per template (spec R7-R12): the stage of the article's resolved run, the caller's own
Finish and the caller's own values. Blind review: no answer and no Finish of a colleague changes this reply. The stage
is the run's, the same for every member. Per (instance_id, field_id): the current decision wins when
resolve_reviewer_value resolves it, else the newest non-empty human proposal; an absent_reason marker is filled (§IX)."""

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
from app.services.project_template_active_service import owned_template
from app.services.value_semantics import is_value_empty, resolve_reviewer_value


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
    items: dict[UUID, ArticleProgressItemRead] = {}
    for article_id in sorted({inst.article_id for inst in instances} | runs.keys()):
        run = runs.get(article_id)
        items[article_id] = ArticleProgressItemRead(
            article_id=article_id,
            stage=None if run is None else run.stage,  # type: ignore[arg-type]
            finished_by_caller=run is not None and run.finished_by_caller,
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
