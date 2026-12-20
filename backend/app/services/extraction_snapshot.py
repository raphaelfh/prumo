"""Single source of truth for the template-version snapshot shape.

Freezing the entity_types + fields tree into
``extraction_template_versions.schema_`` was once done by two builders that
embedded separate copies of the ``jsonb_build_object`` SQL, and they drifted —
``role`` was added to one but not the other, forcing migration 0017 to
retro-patch. This module owns the single, widened query so that cannot recur,
and so migration 0026 can backfill old snapshots to the same shape. Only
``TemplateVersionService.republish`` writes a version now (the run-creation
builder was deleted as unreachable), but the reads below share the same shape.

The key set mirrors the data columns of ``ExtractionEntityType`` and
``ExtractionField`` that the run-open form renders from (FK/audit columns are
intentionally excluded — the form does not read them).

The top-level ``llm_template_instruction`` key is **conditional**: appended in
Python only when the template's live column is non-NULL/non-empty (absent ≡
NULL — a legacy template's next republish stays byte-identical, no phantom
v+1). It is deliberately NOT backfilled into old snapshots and needs no
migration-0026-style copy: 0026 only rewrites snapshots lacking ``role``,
which all pre-date this key.

The template's quality-assessment rules, ``derived_judgments`` and
``scope_rules`` (from ``project_extraction_templates.schema``), are
conditional top-level keys under the same absent ≡ empty rule: appended only
when the template declares a non-empty value, so a template without rules
republishes byte-identically. Freezing them means a re-import that changes
the rules cannot change what runs pinned to an older version compute.
Migration 0085 backfilled them into the versions that existed before.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping
from copy import deepcopy
from typing import Any
from uuid import UUID

from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.llm.claim_value import normalize_options
from app.models.extraction import ExtractionEntityType
from app.models.extraction_versioning import ExtractionTemplateVersion
from app.schemas.extraction_run import RunViewEntityType, RunViewField

# WARNING: migration 0026_widen_template_snapshot embeds a copy of this
# key set for its one-time backfill. If you add a key here for a column that
# already existed at 0026's revision, update that migration's SQL too
# (migrations must stay self-contained; they cannot import app code that may
# change after they are committed). Keys for columns added AFTER 0026's slot
# (e.g. ``entry_label``, 0051; ``is_entity_key``, 0059; ``analysis_role`` and
# ``measure``, 0101) are exempt by
# construction — on a fresh-DB upgrade 0026 runs before the column exists, so
# mirroring them would fail
# with UndefinedColumn; readers treat the absent key as its null default
# (same precedent as ``llm_template_instruction`` in the module docstring).
# ``analysis_role`` and ``measure`` are emitted ONLY when set, so a template
# nobody mapped publishes a snapshot byte-identical to what it was before 0101.
SNAPSHOT_SQL = text(
    """
    SELECT jsonb_build_object(
        'entity_types', COALESCE(
            (
                SELECT jsonb_agg(
                    jsonb_build_object(
                        'id', et.id,
                        'name', et.name,
                        'label', et.label,
                        'description', et.description,
                        'entry_label', et.entry_label,
                        'parent_entity_type_id', et.parent_entity_type_id,
                        'cardinality', et.cardinality,
                        'sort_order', et.sort_order,
                        'is_required', et.is_required,
                        'fields', COALESCE(
                            (
                                SELECT jsonb_agg(jsonb_build_object(
                                    'id', f.id,
                                    'name', f.name,
                                    'label', f.label,
                                    'description', f.description,
                                    'field_type', f.field_type,
                                    'is_required', f.is_required,
                                    'validation_schema', f.validation_schema,
                                    'allowed_values', f.allowed_values,
                                    'unit', f.unit,
                                    'allowed_units', f.allowed_units,
                                    'sort_order', f.sort_order,
                                    'llm_description', f.llm_description,
                                    'allow_other', f.allow_other,
                                    'other_label', f.other_label,
                                    'other_placeholder', f.other_placeholder,
                                    'allows_not_applicable', f.allows_not_applicable,
                                    'allows_not_evaluated', f.allows_not_evaluated,
                                    'allows_no_information', f.allows_no_information,
                                    'is_entity_key', f.is_entity_key
                                )
                                || CASE WHEN f.analysis_role IS NOT NULL
                                    THEN jsonb_build_object('analysis_role', f.analysis_role)
                                    ELSE '{}'::jsonb END
                                || CASE WHEN f.measure IS NOT NULL
                                    THEN jsonb_build_object('measure', f.measure)
                                    ELSE '{}'::jsonb END
                                ORDER BY f.sort_order)
                                FROM public.extraction_fields f
                                WHERE f.entity_type_id = et.id
                            ),
                            '[]'::jsonb
                        )
                    ) ORDER BY et.sort_order
                )
                FROM public.extraction_entity_types et
                WHERE et.project_template_id = :tid
            ),
            '[]'::jsonb
        )
    )
    """
)


# WARNING: the instruction is the ONLY draft-editable template-level key the
# snapshot carries, and ``template_versioning._clone._refuse_if_instruction_draft_pending``
# depends on that being true — its zero-state guard compares exactly this key,
# because everything else in the snapshot is rebuilt from the global template.
# The QA rules keys (``_RULES_KEYS``) are template-level too but not
# draft-editable: they change only by re-import from the global catalogue,
# which refreshes and republishes them. Adding a draft-editable template-level
# key here without extending that guard silently re-opens the hole where a
# project MEMBER publishes a manager's draft.
_LIVE_TEMPLATE_SQL = text(
    """
    SELECT llm_template_instruction, schema
    FROM public.project_extraction_templates
    WHERE id = :tid
    """
)

#: Template-level QA rules frozen into a snapshot when the template declares them.
_RULES_KEYS = ("derived_judgments", "scope_rules")

_PINNED_INSTRUCTION_SQL = text(
    """
    SELECT schema ->> 'llm_template_instruction'
    FROM public.extraction_template_versions
    WHERE id = :vid
    """
)


async def general_instructions_for_version(db: AsyncSession, version_id: UUID) -> str | None:
    """Template-level general instruction pinned in a version snapshot.

    Prompts must read the pinned snapshot, never the live column — a run
    keeps the instruction it was opened under until a republish re-pins
    it (spec §4). Returns None when the version has no key (legacy) or
    the value is empty.
    """
    value = (
        await db.execute(_PINNED_INSTRUCTION_SQL, {"vid": str(version_id)})
    ).scalar_one_or_none()
    return value or None


_PINNED_RULES_SQL = text(
    """
    SELECT id, schema -> 'derived_judgments', schema -> 'scope_rules'
    FROM public.extraction_template_versions
    WHERE id = ANY(CAST(:ids AS uuid[]))
    """
)


async def pinned_template_rules(
    db: AsyncSession, version_ids: Iterable[UUID]
) -> dict[UUID, dict[str, Any]]:
    """The QA rules frozen in each version snapshot, keyed by version id.

    Every rules reader for a run (run view, finalize gate, AI field filter)
    evaluates the rules of the version the run is PINNED to, never the
    template's live ``schema`` — a re-import that changes the rules must not
    change what an open run computes. Each value is template-schema shaped
    (``derived_judgment_service.derived_spec`` / ``_scope_rules`` read it) and
    holds only the keys present; a version without rules maps to ``{}`` and
    an unknown id is absent, so callers use ``.get(vid, {})``.
    """
    rows = await db.execute(_PINNED_RULES_SQL, {"ids": [str(v) for v in version_ids]})
    return {
        vid: {
            key: value
            for key, value in zip(_RULES_KEYS, (derived, scope), strict=True)
            if value is not None
        }
        for vid, derived, scope in rows.all()
    }


async def build_template_version_snapshot(
    db: AsyncSession, project_template_id: UUID
) -> dict[str, Any]:
    """Build the frozen ``{entity_types: [...]}`` snapshot for a project template,
    plus the template-level keys it declares (instruction, QA rules)."""
    row = await db.execute(SNAPSHOT_SQL, {"tid": str(project_template_id)})
    snapshot: dict[str, Any] = row.scalar_one()
    live = (await db.execute(_LIVE_TEMPLATE_SQL, {"tid": str(project_template_id)})).one_or_none()
    instruction, template_schema = live if live is not None else (None, None)
    if instruction:
        snapshot["llm_template_instruction"] = instruction
    snapshot.update(qa_rules_of(template_schema))
    return snapshot


def qa_rules_of(template_schema: Mapping[str, Any] | None) -> dict[str, Any]:
    """The QA rules a snapshot freezes from *template_schema*: each declared,
    non-empty ``_RULES_KEYS`` entry. Also reads a version snapshot, so a
    re-import compares the catalogue's rules to the pinned ones by the same
    rule that froze them."""
    return {key: value for key in _RULES_KEYS if (value := (template_schema or {}).get(key))}


def snapshot_is_narrow(entity_types: list[dict[str, Any]]) -> bool:
    """Detect snapshots the run view / prompts cannot trust structurally.

    Narrow = empty, ANY element lacking ``cardinality``, or ANY field
    lacking a wide-builder key. Three eras motivate the three probes:

    - pre-0017: no structural key at all;
    - 0017-patched pre-0016 rows and 0016→0026-era clone snapshots: the
      structural key is present (0017 injected it in place) but the FIELD
      objects predate the wide builder — migration 0026's backfill keys on
      the same probe and skips exactly these, so ``model_validate`` would
      serve them with ``llm_description``/``allow_other`` silently
      defaulted where the pre-B-2 code read live rows;
    - heterogeneous mixes of the above.

    The era probe is ``cardinality``, NOT ``role``. It was ``role`` until
    trees B5, and 0069 removes that key from every snapshot the writer
    produces — so leaving the probe alone would classify EVERY newly
    published snapshot as pre-0017 and chain it to the live fallback,
    silently unpinning every run from the tree it was pinned to. Both keys
    were written by the same builder in the same era, so ``cardinality``
    dates a snapshot exactly as ``role`` did, and it is not going away:
    it is now the structure.

    Per-element, per-field: one narrow member chains the whole tree to
    the live fallback. Empty is narrow so the fallback repopulates it —
    which is also what keeps an empty pinned snapshot from turning AI
    extraction into a green no-op run.
    """
    if not entity_types:
        return True
    for et in entity_types:
        if "cardinality" not in et:
            return True
        for field in et.get("fields") or []:
            if "llm_description" not in field or "allow_other" not in field:
                return True
    return False


def canonical_snapshot(schema_: dict[str, Any] | None) -> dict[str, Any]:
    """A deep copy of a snapshot with every field's options canonical.

    Frozen snapshots keep whatever option shape they were published with, so a
    structural compare reads both sides through here: a legacy bare-string
    baseline and a canonical live tree with the same options are equal.
    """
    canonical = deepcopy(schema_ or {})
    for et in canonical.get("entity_types") or []:
        for field in et.get("fields") or []:
            if field.get("allowed_values") is not None:
                field["allowed_values"] = normalize_options(field["allowed_values"])
    return canonical


def baseline_is_restorable(schema_: dict[str, Any] | None) -> bool:
    """Can this published snapshot be written back over the live rows (B-9c1)?

    The gate is ``entity_types and snapshot_is_narrow(entity_types)`` and the
    leading truthiness test is load-bearing in the opposite direction from
    every other caller: :func:`snapshot_is_narrow` calls an EMPTY list narrow
    *by design*, so the run view falls back to live rows — but an empty
    published baseline is perfectly restorable, the restore being a plain
    delete-all. Only a pre-0026 baseline with actual content is unrestorable:
    writing it back would wipe ``llm_description``/``allow_other``
    project-wide (that era gets Discard in B-9x).

    Shared so the endpoint's refusal and the Configuration tab's
    ``discard_available`` flag can never disagree about the same template.
    """
    entity_types = (schema_ or {}).get("entity_types") or []
    return not (entity_types and snapshot_is_narrow(entity_types))


def baseline_isolated_for_agent(
    entity_types: list[dict[str, Any]], *, pinned_run_exists: bool
) -> bool:
    """May the MCP agent edit the draft over this published snapshot?

    A wide snapshot isolates every run pinned to it from the live rows. An
    EMPTY one is narrow (runs fall back to live rows), so it isolates only
    while no run is pinned to it: a blank template a manager is still
    building. A legacy (pre-wide) snapshot with content never isolates.
    """
    if not entity_types:
        return not pinned_run_exists
    return not snapshot_is_narrow(entity_types)


async def entity_types_for_version(
    db: AsyncSession, *, version_id: UUID, template_id: UUID
) -> list[RunViewEntityType]:
    """The frozen entity-types tree a run is pinned to (spec §1.1).

    THE shared provider for every snapshot-structure consumer — the run
    view and both AI prompt services — so the fallback chain lives in one
    place: pinned snapshot → live rows when the snapshot is narrow, empty,
    heterogeneous, or the version row is missing. Both paths produce the
    same shape via ``model_validate`` (``RunViewEntityType`` /
    ``RunViewField`` carry ``from_attributes=True``), and ids round-trip
    as ``UUID`` — consumers match them against DB-sourced ids, where a
    ``str`` would silently never hit.
    """
    version = await db.get(ExtractionTemplateVersion, version_id)
    snapshot_types: list[dict[str, Any]] = (
        (version.schema_ or {}).get("entity_types", []) if version else []
    )
    if not snapshot_is_narrow(snapshot_types):
        return [RunViewEntityType.model_validate(et) for et in snapshot_types]

    return await live_entity_types(db, template_id=template_id)


async def pinned_field(
    db: AsyncSession, *, version_id: UUID, template_id: UUID, field_id: UUID
) -> RunViewField | None:
    """The field as the run's template version pins it, or ``None`` when the
    run's tree does not hold it. A plain lookup in
    :func:`entity_types_for_version`, whose live fallback for a narrow
    snapshot is the only one: there is no second fallback here.
    """
    for et in await entity_types_for_version(db, version_id=version_id, template_id=template_id):
        for field in et.fields:
            if field.id == field_id:
                return field
    return None


async def live_entity_types(db: AsyncSession, *, template_id: UUID) -> list[RunViewEntityType]:
    """The live entity-types tree for a template, straight from the tables.

    One statement, fields eager-loaded (``selectinload``). The relationship
    is not guaranteed field-ordered, so the validated fields are sorted by
    ``sort_order`` to match the snapshot path. Shared by
    ``entity_types_for_version``'s live fallback and any reader that has no
    pinned version to fall back from (an MCP template read).
    """
    et_rows = (
        (
            await db.execute(
                select(ExtractionEntityType)
                .where(ExtractionEntityType.project_template_id == template_id)
                .options(selectinload(ExtractionEntityType.fields))
                .order_by(ExtractionEntityType.sort_order)
            )
        )
        .scalars()
        .all()
    )
    result: list[RunViewEntityType] = []
    for et in et_rows:
        view_et = RunViewEntityType.model_validate(et)
        view_et.fields.sort(key=lambda f: f.sort_order)
        result.append(view_et)
    return result
