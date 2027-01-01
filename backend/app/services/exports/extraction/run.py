"""Export request, its authorization gate and the one build entry point, shared by the sync and async paths."""

from __future__ import annotations

import asyncio
from dataclasses import dataclass
from typing import Final
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.error_handler import AppError, NotFoundError, ValidationError
from app.schemas.article_scope import ArticleScopeName
from app.services.analysis.roles import read_field_roles
from app.services.analysis.service import study_context
from app.services.article_read_service import ArticleNotFoundError, owned_articles
from app.services.article_scope_service import resolve_scope
from app.services.exports.extraction.workbook import (
    _SHAPE_BUILDERS,
    ExportShape,
    build_workbook,
    estimate_cells,
    matrix_fits,
    shape_needs_articles,
)
from app.services.extraction_export_service import ExportMode, ExtractionExportService
from app.services.project_template_active_service import (
    ProjectTemplateNotFoundError,
    owned_template,
)

#: The most cells one export may write (spec §13). 2026-11-01: 1 GiB worker, ~340 B/cell, ~6.7 s per 1M cells.
EXPORT_CELL_BUDGET: Final[int] = 1_500_000

#: What the name of the file says it holds, in the words of the dialog.
_NAME_OF_SHAPE: Final[dict[ExportShape, str]] = {
    ExportShape.COMPLETE: "workbook",
    ExportShape.DICTIONARY: "codebook",
    ExportShape.PUBLICATION: "publication",
    ExportShape.ANALYSIS: "analysis",
}
#: The codebook holds no answers and the analysis dataset only published ones, whatever was asked.
_WITHOUT_MODE: Final[frozenset[ExportShape]] = frozenset(
    {ExportShape.DICTIONARY, ExportShape.ANALYSIS}
)

XLSX_MIME: Final[str] = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"


@dataclass(frozen=True, slots=True)
class ExportRequest:
    project_id: UUID
    template_id: UUID
    mode: ExportMode
    article_ids: tuple[UUID, ...]
    reviewer_id: UUID | None
    include_ai_metadata: bool
    anonymize_reviewer_names: bool
    shape: ExportShape
    scope: ArticleScopeName | None = None


OUTSIDE_SCOPE: Final[str] = "outside_scope"


@dataclass(frozen=True, slots=True)
class ScopedIds:
    """The ids an export works on, plus the client ids the scope refused."""

    ids: tuple[UUID, ...]
    omitted: tuple[tuple[UUID, str], ...] = ()


async def resolve_request_ids(db: AsyncSession, req: ExportRequest) -> ScopedIds:
    """THE place an export request's ids meet the review scope. Called by
    ``authorize_export`` and again by ``build_export``: the second call is
    what keeps a queued job honest after a decision changed the scope."""
    if req.scope is None:
        return ScopedIds(req.article_ids)
    in_scope = (await resolve_scope(db, req.project_id, req.scope)).ids
    if not req.article_ids:
        return ScopedIds(tuple(in_scope))
    allowed = set(in_scope)
    return ScopedIds(
        tuple(a for a in req.article_ids if a in allowed),
        tuple((a, OUTSIDE_SCOPE) for a in req.article_ids if a not in allowed),
    )


async def authorize_export(db: AsyncSession, req: ExportRequest, *, user_id: str) -> ScopedIds:
    """Validate, then check membership, then ownership (no existence oracle).

    Membership runs before any ownership lookup so a non-member sending a
    foreign id gets 403, never a 404 that reveals the id exists elsewhere.
    """
    if req.mode is ExportMode.SINGLE_USER and req.reviewer_id is None:
        raise ValidationError("reviewer_id is required when mode=single_user.")
    await ExtractionExportService(db=db, user_id=user_id).assert_can_export(
        req.project_id, req.mode, req.reviewer_id
    )
    if req.article_ids:
        try:
            await owned_articles(db, project_id=req.project_id, article_ids=req.article_ids)
        except ArticleNotFoundError as exc:
            raise NotFoundError("Article") from exc
    try:
        await owned_template(db, project_id=req.project_id, template_id=req.template_id)
    except ProjectTemplateNotFoundError as exc:
        raise NotFoundError("Project template") from exc
    return await resolve_request_ids(db, req)


@dataclass(frozen=True, slots=True)
class ExportPreview:
    resolved_count: int
    exportable_count: int
    omitted: tuple[tuple[UUID, str], ...]


async def preview_export(db: AsyncSession, req: ExportRequest, *, user_id: str) -> ExportPreview:
    """``authorize_export`` + the one eligibility step; writes nothing."""
    scoped = await authorize_export(db, req, user_id=user_id)
    kept, not_eligible = await ExtractionExportService(db=db, user_id=user_id).eligibility(
        project_id=req.project_id,
        template_id=req.template_id,
        mode=req.mode,
        candidate_ids=list(scoped.ids),
        reviewer_id=req.reviewer_id,
    )
    return ExportPreview(len(scoped.ids), len(kept), (*scoped.omitted, *not_eligible))


@dataclass(frozen=True, slots=True)
class ExportFile:
    content: bytes
    filename: str
    media_type: str = XLSX_MIME


class EmptyExportError(AppError):
    """No eligible articles for an article-reading shape.

    Takes one positional ``message`` so Celery's JSON backend can rebuild it
    with ``cls(*args)``; the stable code prefix rides in the message.
    """

    def __init__(
        self,
        message: str = (
            "EMPTY_ELIGIBLE_ARTICLES: No eligible articles for the selected mode + scope. "
            "Finalize at least one Run, then retry."
        ),
    ) -> None:
        super().__init__(code="EMPTY_ELIGIBLE_ARTICLES", message=message, status_code=422)


class ExportTooLargeError(AppError):
    """The export's cell estimate is over ``EXPORT_CELL_BUDGET``.

    One positional ``message`` (Celery's JSON backend rebuilds it with
    ``cls(*args)``); the stable code prefix rides in the message.
    """

    def __init__(self, message: str) -> None:
        super().__init__(code="EXPORT_TOO_LARGE", message=message, status_code=422)


async def build_export(
    db: AsyncSession, req: ExportRequest, *, user_id: str, trace_id: str | None = None
) -> ExportFile:
    """Resolve the layout and render the workbook for an authorized request.

    The ``analysis`` shape reads published values of finalized runs only, so it resolves
    the layout in consensus mode whatever mode was requested (the request was authorized
    as asked): another reviewer's values never reach that workbook.
    """
    scoped = await resolve_request_ids(db, req)
    analysis = req.shape is ExportShape.ANALYSIS
    layout = await ExtractionExportService(
        db=db, user_id=user_id, trace_id=trace_id
    ).resolve_layout(
        project_id=req.project_id,
        template_id=req.template_id,
        mode=ExportMode.CONSENSUS if analysis else req.mode,
        article_ids=list(scoped.ids),
        include_ai_metadata=False if analysis else req.include_ai_metadata,
        anonymize_reviewer_names=req.anonymize_reviewer_names,
        reviewer_id=None if analysis else req.reviewer_id,
    )
    if not layout.articles and shape_needs_articles(req.shape):
        raise EmptyExportError()
    cells = estimate_cells(layout, req.shape)
    if cells > EXPORT_CELL_BUDGET:
        raise ExportTooLargeError(
            f"EXPORT_TOO_LARGE: this export would write {cells:,} cells; "
            f"the limit is {EXPORT_CELL_BUDGET:,}. Export fewer articles or a smaller shape."
        )
    include_matrix = "matrix" in _SHAPE_BUILDERS[req.shape] and matrix_fits(layout)
    roles = (
        await read_field_roles(db, project_id=req.project_id, template_id=req.template_id)
        if analysis
        else None
    )
    study = await study_context(db, req.project_id) if analysis else None
    content = await asyncio.to_thread(
        build_workbook,
        layout,
        req.shape,
        include_matrix=include_matrix,
        analysis_roles=roles,
        analysis_study=study,
    )
    filename = ExtractionExportService.format_filename(
        project_name=layout.project_name,
        template_name=layout.template_name,
        contents=_NAME_OF_SHAPE[req.shape],
        mode=None if req.shape in _WITHOUT_MODE else req.mode,
        generated_at=layout.generated_at,
    )
    return ExportFile(content=content, filename=filename)
