"""Read analysis roles from the template's ACTIVE version snapshot (ruling R2, R15)."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.extraction_template_version_repository import (
    ExtractionTemplateVersionRepository,
)
from app.services.project_template_active_service import owned_template


@dataclass(frozen=True)
class FieldRole:
    field_id: UUID
    role: str
    measure: str | None


def roles_from_schema(schema: dict[str, Any]) -> dict[UUID, FieldRole]:
    """Pure walk of the snapshot tree, keyed on field id; ``none`` is not a role."""
    found: dict[UUID, FieldRole] = {}

    def walk(node: object) -> None:
        if isinstance(node, dict):
            field_id, role = node.get("id"), node.get("analysis_role")
            if field_id and role and role != "none":
                found[UUID(str(field_id))] = FieldRole(
                    UUID(str(field_id)), role, node.get("measure")
                )
            for child in node.values():
                walk(child)
        elif isinstance(node, list):
            for child in node:
                walk(child)

    walk(schema)
    return found


async def read_field_roles(
    db: AsyncSession, *, project_id: UUID, template_id: UUID, kind: str | None = None
) -> dict[UUID, FieldRole]:
    """Roles of the template's active version; a foreign template raises
    ``ProjectTemplateNotFoundError`` (the one ownership guard, ``owned_template``)."""
    await owned_template(db, project_id=project_id, template_id=template_id, kind=kind)
    version = await ExtractionTemplateVersionRepository(db).get_active(template_id)
    return roles_from_schema(version.schema_) if version is not None else {}


def mapped_roles(roles: Mapping[UUID, FieldRole]) -> frozenset[str]:
    """The distinct roles the template maps."""
    return frozenset(r.role for r in roles.values())
