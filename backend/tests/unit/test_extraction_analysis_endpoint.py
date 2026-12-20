"""``read_extraction_analysis`` called as a coroutine (handler lines register on coverage)."""

from __future__ import annotations

from unittest.mock import AsyncMock, MagicMock, patch
from uuid import uuid4

from app.api.v1.endpoints.extraction_analysis import read_extraction_analysis
from app.schemas.extraction_analysis import (
    AnalysisFacetsRead,
    AnalysisMissingRead,
    AnalysisPreviewRead,
)

_read = getattr(read_extraction_analysis, "__wrapped__", read_extraction_analysis)


async def test_the_handler_passes_the_scope_and_wraps_the_preview() -> None:
    template_id, project_id = uuid4(), uuid4()
    preview = AnalysisPreviewRead(
        template_id=template_id,
        mapped=False,
        roles_present=[],
        evaluated_articles=0,
        truncated=False,
        facets=AnalysisFacetsRead(outcomes=[], timepoints=[], models=[], cohorts=[]),
        missing=AnalysisMissingRead(rows=0, rows_with_gaps=0, by_role=[]),
        rows=[],
        omitted=[],
    )
    request = MagicMock()
    request.headers = {"x-trace-id": "trace-analysis"}
    with patch(
        "app.api.v1.endpoints.extraction_analysis.analysis_service.preview",
        new=AsyncMock(return_value=preview),
    ) as service:
        response = await _read(
            request=request,
            project_id=project_id,
            template_id=template_id,
            db=AsyncMock(),
            user=MagicMock(sub="user-1"),
            scope="all",
        )
    service.assert_awaited_once()
    assert service.await_args.kwargs["scope"] == "all"
    assert service.await_args.kwargs["user_id"] == "user-1"
    assert response.data is preview and response.trace_id == "trace-analysis"
