# backend/app/services/template_portable_service.py
"""Portable template import/export (``prumo-template@1``).

Both directions live side by side so the serializer is the exact inverse of
the importer; ``tests/integration/test_template_portable_service.py`` proves
it with one round-trip per seeded extraction template. Import always creates
a NEW project template (``global_template_id = NULL``), activates it, and
publishes v1 through the one publish path — never touching an existing
template's draft, versions, or run pins (spec §3.1).

No topological sort: a nested document is parent-first by construction, and
one template-wide pre-order counter gives entity types the tie-free
``sort_order`` every other writer produces (SNAPSHOT_SQL sorts by it bare).
Only the clone service's TAIL (sibling deactivation, republish) is shared.

Design: docs/superpowers/specs/archive/2027-01-01-shipped-sweep/2026-08-23-template-portable-import-export-design.md §5.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from fastapi import status
from pydantic import ValidationError
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.error_handler import AppError
from app.models.extraction import (
    DEFAULT_ENTRY_LABEL,
    ExtractionCardinality,
    ExtractionEntityType,
    ExtractionField,
    ProjectExtractionTemplate,
)
from app.models.extraction_versioning import TemplateKind
from app.schemas.hitl_session import (
    CloneTemplateResponse,
    TemplatePortableIssue,
    TemplatePortableRefusalCode,
    TemplatePortableRefusalDetails,
)
from app.schemas.template_portable import (
    IMPORTING,
    PORTABLE_FORMAT_VERSION,
    PortableField,
    PortableSection,
    PortableTemplate,
)
from app.services.project_template_active_service import (
    deactivate_sibling_extraction_templates,
    flush_activation,
    owned_template,
)
from app.services.template_versioning import (
    TemplateVersionService,
)

MAX_REPORTED_ERRORS = 20


def _loc_to_path(loc: tuple[int | str, ...]) -> str:
    out = ""
    for part in loc:
        out += f"[{part}]" if isinstance(part, int) else (f".{part}" if out else str(part))
    return out


class _PortableRefusal(AppError):
    """422 carrying the issue list twice: typed in ``details`` (built from the
    declared ``TemplatePortableRefusalDetails`` so the producer cannot drift
    from the contract) and one line per issue in ``message`` for clients that
    only read the message (spec §5.4). Capped at MAX_REPORTED_ERRORS."""

    def __init__(
        self, code: TemplatePortableRefusalCode, heading: str, exc: ValidationError
    ) -> None:
        issues = [
            TemplatePortableIssue(path=_loc_to_path(e["loc"]), message=e["msg"])
            for e in exc.errors()
        ]
        shown = issues[:MAX_REPORTED_ERRORS]
        lines = [f"{i.path}: {i.message}" for i in shown]
        suffix = f"\n(+{len(issues) - len(shown)} more)" if len(issues) > len(shown) else ""
        super().__init__(
            code=code,
            message=f"{heading}. Problems: {len(issues)}.\n" + "\n".join(lines) + suffix,
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
            details=TemplatePortableRefusalDetails(
                errors=shown, error_count=len(issues)
            ).model_dump(mode="json"),
        )


class TemplateImportInvalidError(_PortableRefusal):
    def __init__(self, exc: ValidationError) -> None:
        super().__init__(
            TemplatePortableRefusalCode.TEMPLATE_IMPORT_INVALID,
            "This is not a valid form file",
            exc,
        )


class TemplateExportInvalidError(_PortableRefusal):
    def __init__(self, exc: ValidationError) -> None:
        super().__init__(
            TemplatePortableRefusalCode.TEMPLATE_EXPORT_INVALID,
            "This form cannot be exported",
            exc,
        )


class TemplateImportUnsupportedVersionError(AppError):
    def __init__(self, found: Any) -> None:
        super().__init__(
            code=TemplatePortableRefusalCode.TEMPLATE_IMPORT_UNSUPPORTED_VERSION,
            message=(
                f"This form file has another format: expected prumo_template = "
                f"{PORTABLE_FORMAT_VERSION}, found {repr(found)[:80]}."
            ),
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )


class TemplateImportWrongKindError(AppError):
    def __init__(self, found: Any) -> None:
        super().__init__(
            code=TemplatePortableRefusalCode.TEMPLATE_IMPORT_WRONG_KIND,
            message=f"Only extraction forms can be imported here (file kind: {repr(found)[:80]}).",
            status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
        )


def parse_portable_document(raw: dict[str, Any]) -> PortableTemplate:
    """Validate a raw document into the model with TYPED failures. The version
    and kind pre-checks run first so the two most common "wrong file" cases get
    their own code instead of a generic list."""
    version = raw.get("prumo_template")
    if version != PORTABLE_FORMAT_VERSION:
        raise TemplateImportUnsupportedVersionError(version)
    kind = raw.get("kind")
    if kind != TemplateKind.EXTRACTION.value:
        raise TemplateImportWrongKindError(kind)
    try:
        return PortableTemplate.model_validate(raw, context=IMPORTING)
    except ValidationError as exc:
        raise TemplateImportInvalidError(exc) from exc


# ---------------------------------------------------------------- export


def _section_dict(et: ExtractionEntityType, children: list[ExtractionEntityType]) -> dict[str, Any]:
    # Spec §5: `repeats` for every repeating section, `group` for one that
    # also owns sections — at any depth, and several roots may be groups.
    # Was `role == 'model_container'`, which could only ever be the one
    # root container 0016 allowed.
    repeats = et.cardinality == ExtractionCardinality.MANY.value
    is_group = repeats and bool(children)
    return {
        "name": et.name,
        "label": et.label,
        "description": et.description,
        "required": et.is_required,
        # A group always repeats, so `group` implies it on import; writing
        # both keeps the bundle readable without a lookup.
        "repeats": repeats,
        "group": is_group,
        # The entry noun rides every repeating section (unlocked from the
        # container in the entry-group train); a non-repeating row has none.
        "entry_label": et.entry_label if repeats else None,
        "fields": [
            PortableField.model_validate(f, from_attributes=True, by_name=True)
            for f in sorted(et.fields, key=lambda x: x.sort_order)
        ],
        "sections": [_section_dict(c, []) for c in children],
    }


async def to_portable(db: AsyncSession, *, project_id: UUID, template_id: UUID) -> PortableTemplate:
    """Serialize the LIVE structure (what the grid shows — spec §3.3)."""
    tpl = await owned_template(
        db, project_id=project_id, template_id=template_id, kind=TemplateKind.EXTRACTION.value
    )
    rows = (
        (
            await db.execute(
                select(ExtractionEntityType)
                .where(ExtractionEntityType.project_template_id == template_id)
                .options(selectinload(ExtractionEntityType.fields))
                .order_by(ExtractionEntityType.sort_order, ExtractionEntityType.name)
            )
        )
        .scalars()
        .all()
    )
    children_of: dict[UUID, list[ExtractionEntityType]] = {}
    for et in rows:
        if et.parent_entity_type_id is not None:
            children_of.setdefault(et.parent_entity_type_id, []).append(et)
    roots = [et for et in rows if et.parent_entity_type_id is None]
    try:
        return PortableTemplate.model_validate(
            {
                "prumo_template": PORTABLE_FORMAT_VERSION,
                "kind": TemplateKind.EXTRACTION.value,
                "name": tpl.name,
                "description": tpl.description,
                "framework": tpl.framework,
                "instrument": tpl.instrument,
                "version": tpl.version,
                "llm_template_instruction": tpl.llm_template_instruction or None,
                "sections": [_section_dict(et, children_of.get(et.id, [])) for et in roots],
            }
        )
    except ValidationError as exc:
        # Legacy rows the format cannot carry (e.g. an empty allowed_values
        # list) are a typed 422 naming the path, never a 500.
        raise TemplateExportInvalidError(exc) from exc


# ---------------------------------------------------------------- import


def _entity_type_row(
    section: PortableSection, *, template_id: UUID, parent_id: UUID | None, sort_order: int
) -> ExtractionEntityType:
    # `group` implies `repeats` (spec §5); a section's place in the tree is
    # now `parent_id` plus cardinality, so there is no role to derive.
    repeats = section.group or section.repeats
    return ExtractionEntityType(
        id=uuid4(),
        project_template_id=template_id,
        template_id=None,
        name=section.name,
        label=section.label,
        description=section.description,
        # A repeating section without a noun defaults to `entry` on import
        # (spec §5). It used to keep the bundle's NULL verbatim, on the
        # reasoning that readers fall back anyway; 0069 makes that row
        # unrepresentable, so importing a bundle authored before nouns would
        # abort on `ck_extraction_entity_types_noun_on_repeating` instead of
        # round-tripping. A section that does not repeat still carries none.
        entry_label=(section.entry_label or DEFAULT_ENTRY_LABEL) if repeats else None,
        parent_entity_type_id=parent_id,
        cardinality=(
            ExtractionCardinality.MANY.value if repeats else ExtractionCardinality.ONE.value
        ),
        sort_order=sort_order,
        is_required=section.is_required,
    )


def _field_row(f: PortableField, *, entity_type_id: UUID, sort_order: int) -> ExtractionField:
    # ``model_dump()`` (no alias) yields the column names 1:1.
    # validation_schema is vestigial (spec §4.4): same value the create path writes.
    return ExtractionField(
        entity_type_id=entity_type_id, sort_order=sort_order, validation_schema={}, **f.model_dump()
    )


async def import_portable(
    db: AsyncSession, *, project_id: UUID, doc: PortableTemplate, user_id: UUID
) -> CloneTemplateResponse:
    """Create a NEW active project template from ``doc`` and publish v1.

    Runs inside the caller's transaction; the caller commits. ids are
    pre-assigned so the whole tree lands in ONE flush (the clone service's
    shape); the deferred model_section-parent trigger fires at commit."""
    await deactivate_sibling_extraction_templates(db, project_id=project_id, keep_active_id=None)

    tpl = ProjectExtractionTemplate(
        id=uuid4(),
        project_id=project_id,
        global_template_id=None,
        name=doc.name,
        description=doc.description,
        framework=doc.framework,
        instrument=doc.instrument,
        version=doc.version,
        kind=TemplateKind.EXTRACTION.value,
        schema_={},
        llm_template_instruction=doc.llm_template_instruction,
        is_active=True,
        created_by=user_id,
    )
    rows: list[ExtractionEntityType | ExtractionField] = []
    order = 0

    def add_section(section: PortableSection, parent_id: UUID | None) -> ExtractionEntityType:
        nonlocal order
        et = _entity_type_row(section, template_id=tpl.id, parent_id=parent_id, sort_order=order)
        order += 1
        rows.append(et)
        rows.extend(
            _field_row(f, entity_type_id=et.id, sort_order=i) for i, f in enumerate(section.fields)
        )
        return et

    for section in doc.sections:
        parent = add_section(section, None)
        for child in section.sections:
            add_section(child, parent.id)

    db.add(tpl)
    db.add_all(rows)
    await flush_activation(db)

    # Publish v1 through the one publish path: snapshots under its locks and
    # clears the draft marker the inserts above just stamped.
    republished = await TemplateVersionService(db).republish(
        project_id=project_id, project_template_id=tpl.id, user_id=user_id
    )
    return CloneTemplateResponse(
        project_template_id=tpl.id,
        version_id=republished.version_id,
        # ``order`` counted every entity type; everything else in ``rows`` is a field.
        entity_type_count=order,
        field_count=len(rows) - order,
        created=True,
    )
