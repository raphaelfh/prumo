"""The one write of the protocol columns, and the one rule that moves ``protocol_revision``.

The counter tracks changes to the review protocol. Its three callers
(``project_details_service.update_details``, ``project_ai_context.set_ai_context`` and
``protocol_page_service``, for a page save and a restore) hand their tail to
:func:`write_project_columns` inside the row lock they already hold, once per call. The counter moves only when a :data:`COUNTER_COLUMNS` value or
the "send to AI" switch really changed.
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.project import Project
from app.repositories.project_repository import ProjectRepository

#: Columns that are part of the counted protocol. A write touching only other
#: columns (name, description, funding, ...) never moves the counter.
COUNTER_COLUMNS: frozenset[str] = frozenset(
    {"picots_config_ai_review", "eligibility_criteria", "study_design", "review_type"}
)


async def write_project_columns(
    db: AsyncSession,
    project: Project,
    *,
    columns: Mapping[str, Any],
    picots_enabled: bool | None = None,
) -> None:
    """Write ``columns`` and the switch on a row this transaction has locked, then flush.

    The order is the point. ``ProjectRepository.update_settings_key`` re-reads the
    locked row and discards unflushed assignments (app sessions run with
    ``autoflush=False``), so old and new are compared first, the switch is written
    next, then the columns, and the counter last; one flush ends it.
    """
    changed = (
        picots_enabled is not None and picots_enabled != picots_switch_on(project.settings)
    ) or any(
        key in COUNTER_COLUMNS and getattr(project, key) != value for key, value in columns.items()
    )
    if picots_enabled is not None:
        await ProjectRepository(db).update_settings_key(
            project.id, "ai_context", lambda old: {**dict(old or {}), "picots": picots_enabled}
        )
    for key, value in columns.items():
        # A new object per JSONB column: plain JSONB tracks reassignment only.
        setattr(project, key, value)
    if changed:
        # Spelled as a read plus a write: vulture reads `+=` as an unused attribute.
        project.protocol_revision = project.protocol_revision + 1  # NOT NULL DEFAULT 1, CHECK >= 1
    await db.flush()


def picots_switch_on(settings: Any) -> bool:
    """``settings.ai_context.picots`` — an absent key is the default, ON."""
    ai_context = (settings or {}).get("ai_context") if isinstance(settings, Mapping) else None
    return bool((ai_context or {}).get("picots", True)) if isinstance(ai_context, Mapping) else True
