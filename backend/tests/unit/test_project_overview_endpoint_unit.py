"""Direct handler call so the endpoint body registers in diff coverage."""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any
from uuid import uuid4

import pytest

from app.api.v1.endpoints import project_overview as module
from app.schemas.project_overview import (
    OverviewFullText,
    OverviewProtocol,
    OverviewReferences,
    OverviewScreening,
    OverviewStage,
    ProjectOverviewRead,
)

_handler = module.read_project_overview.__wrapped__  # without @limiter.limit


def _read() -> ProjectOverviewRead:
    stage = OverviewStage(
        active_templates=0,
        in_scope=0,
        published=0,
        external_in_scope=0,
        external_published=0,
        incomplete=0,
    )
    return ProjectOverviewRead(
        can_manage=True,
        can_review=True,
        can_arbitrate=True,
        protocol=OverviewProtocol(
            inclusion_criteria=0,
            exclusion_reasons=0,
            question_written=False,
            needed_missing=16,
            needed_total=16,
            to_register=7,
            review_type=None,
        ),
        references=OverviewReferences(
            total=0,
            identified=0,
            removed_duplicates=0,
            unique=0,
            duplicate_groups=None,
            checking_duplicates=False,
        ),
        screening=OverviewScreening(configured=False, title_abstract=None),
        full_text=OverviewFullText(enabled=False, missing_pdfs=None, progress=None),
        extraction=stage,
        quality=stage,
        quality_tool_fits=None,
        next_action=None,
    )


async def test_handler_wraps_the_projection_in_the_envelope(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    project_id, user = uuid4(), uuid4()
    read = _read()
    seen: dict[str, Any] = {}

    async def fake_build(
        _db: object, *, project_id: object, user_id: object
    ) -> ProjectOverviewRead:
        seen.update(project_id=project_id, user_id=user_id)
        return read

    monkeypatch.setattr(module, "build_overview", fake_build)
    request = SimpleNamespace(state=SimpleNamespace(trace_id="t-1"))
    response = await _handler(request, project_id, object(), user)

    assert response.data == read and response.trace_id == "t-1"
    assert seen == {"project_id": project_id, "user_id": user}
