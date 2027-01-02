"""Turn the consensus export layout into raw analysis units (ruling R5).

The only file that knows the layout. Values are read ONLY from the consensus
slot (rater ``None``) of ``layout.value_map`` and ``layout.cells``; of a cell
only ``decision.selected_decision_id`` and ``linked_proposal.id`` are copied,
so evidence can be found, and nothing that names who decided (``actor_id``).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import replace
from typing import TYPE_CHECKING, Final
from uuid import UUID

from app.services.analysis.dataset import (
    IDENTITY_ROLES,
    VALUE_ROLES,
    Dataset,
    OmittedRow,
    RawUnit,
    RawValue,
    Scalar,
    StudyContext,
    build_dataset,
)
from app.services.analysis.roles import FieldRole, mapped_roles
from app.services.exports.descriptors import (
    ancestry,
    instance_in_record,
    iter_records,
    level_of,
    value_key,
    walk_sections,
)
from app.services.exports.values import ExportValue, display_value, peel_envelope

if TYPE_CHECKING:  # a runtime import closes the exports <-> export-service cycle
    from app.services.extraction_export_service import (
        ArticleDescriptor,
        ExportLayout,
        FieldDescriptor,
        SectionDescriptor,
    )

#: Roles read from the unit's own section, besides the estimate that defines the unit.
_SIBLING_ROLES = tuple(role for role in VALUE_ROLES if role != "estimate")


#: Bits of the integers a JS number (and an Excel cell) holds exactly (magnitude up to
#: 2**53 - 1, sign aside); one beyond is read back as its nearest double, so it travels,
#: on screen and in the export alike, as its decimal digits.
_EXACT_INT_BITS: Final = 53


def _scalar(v: ExportValue) -> Scalar:
    """The published value as stored: a number as the stored number, or as the stored
    text when the stored payload is text; never parsed, rounded or reformatted. An
    integer wider than ``_EXACT_INT_BITS`` is sent as the text of its digits, since the
    reader (JSON.parse, a spreadsheet cell) would otherwise round it."""
    if v.value_num is not None:
        payload = peel_envelope(v.raw).value
        if isinstance(payload, str):
            return payload
        num = v.value_num
        if isinstance(num, int) and num.bit_length() > _EXACT_INT_BITS:
            return str(num)
        return num
    if v.value_bool is not None:
        return v.value_bool
    return v.value_label or "; ".join(v.other_texts) or v.value_text


def _text(v: ExportValue, field: FieldDescriptor) -> str | None:
    """How an identity role prints. A number stored as text keeps that very text; any
    other number or a boolean prints as the consensus export's matrix cell does (a stored
    ``12`` with unit ``months`` is ``12 months``, ``True`` is ``Yes``), never a fresh
    ``str(float)``; every other kind keeps the scalar it already has."""
    if v.value_num is not None:
        payload = peel_envelope(v.raw).value
        if isinstance(payload, str):
            return payload
    elif v.value_bool is None:
        scalar = _scalar(v)
        return None if scalar is None else str(scalar)
    shown = display_value(v, field, target="matrix")
    return None if shown is None else str(shown)


def _raw_value(
    layout: ExportLayout,
    role: str,
    field: FieldDescriptor,
    run_id: UUID,
    instance_id: UUID,
) -> RawValue | None:
    key = value_key(run_id, instance_id, field.field_id)
    ev = layout.value_map.get(key)
    if ev is None:
        return None
    # A recorded value outside the template's scope rule is not an answer here.
    status = "absent" if ev.out_of_scope else ev.status
    cell = layout.cells.get(key)
    return RawValue(
        role=role,
        field_id=field.field_id,
        field_name=field.name or field.label,
        status=status,
        value=_scalar(ev) if status == "answered" else None,
        text=_text(ev, field) if status == "answered" else None,
        unit=(ev.unit or field.unit) if status == "answered" else None,
        run_id=run_id,
        instance_id=instance_id,
        selected_decision_id=cell.decision.selected_decision_id if cell is not None else None,
        proposal_id=(
            cell.linked_proposal.id if cell is not None and cell.linked_proposal else None
        ),
    )


def _role_fields(
    sections: Sequence[SectionDescriptor], roles: Mapping[UUID, FieldRole]
) -> dict[UUID, tuple[tuple[FieldDescriptor, FieldRole], ...]]:
    """``section_id -> (field, role)`` in field order, only for fields with a role."""
    out: dict[UUID, tuple[tuple[FieldDescriptor, FieldRole], ...]] = {}
    for s in sections:
        mapped = tuple((f, roles[f.field_id]) for f in s.fields if f.field_id in roles)
        if mapped:
            out[s.entity_type_id] = mapped
    return out


def _levels_of_unit(
    article: ArticleDescriptor, sections: Sequence[SectionDescriptor], instance_id: UUID
) -> dict[UUID, UUID]:
    """``repeating section id -> instance id`` on the path from the unit up to the article."""
    parent_of = {iid: (et, parent) for (et, parent), ids in article.entries.items() for iid in ids}
    repeating = {s.entity_type_id for s in sections if s.cardinality.value == "many"}
    levels: dict[UUID, UUID] = {}
    seen: set[UUID] = set()
    current: UUID | None = instance_id
    while current is not None and current in parent_of and current not in seen:
        seen.add(current)
        et, parent = parent_of[current]
        if et in repeating:
            levels[et] = current
        current = parent
    return levels


def _candidates(
    holders: Sequence[SectionDescriptor],
    unit_section: SectionDescriptor,
    sections: Sequence[SectionDescriptor],
) -> list[SectionDescriptor]:
    """Holders of one identity role, closest first: the unit's own section, then its
    ancestors (deepest first), then every other joinable section (deepest first)."""
    own = unit_section.entity_type_id
    above = {s.entity_type_id for s in ancestry(unit_section, sections)}
    deepest_first = sorted(holders, key=lambda s: len(ancestry(s, sections)), reverse=True)
    return sorted(
        deepest_first,
        key=lambda s: 0 if s.entity_type_id == own else 1 if s.entity_type_id in above else 2,
    )


def _join_identity(
    layout: ExportLayout,
    role: str,
    holders: Sequence[tuple[SectionDescriptor, FieldDescriptor]],
    unit_section: SectionDescriptor,
    article: ArticleDescriptor,
    run_id: UUID,
    levels: Mapping[UUID, UUID],
) -> tuple[RawValue | None, bool]:
    """``(value, joinable)`` of one identity role for one unit.

    ``joinable`` is False only when the role is held solely by sections that sit
    on a repeating level the unit is not part of (R5): a safe omission, never a guess.
    """
    by_section = {s.entity_type_id: (s, f) for s, f in holders}
    fallback: RawValue | None = None
    joinable_holder = False
    for section in _candidates([s for s, _ in holders], unit_section, layout.sections):
        level = level_of(section, layout.sections)
        if level is not None and level not in levels:
            continue
        joinable_holder = True
        instance = instance_in_record(
            section, article, None if level is None else levels[level], layout.sections
        )
        if instance is None:
            continue
        raw = _raw_value(layout, role, by_section[section.entity_type_id][1], run_id, instance)
        if raw is None:
            continue
        if raw.status == "answered":
            return raw, True
        fallback = fallback or raw
    return fallback, joinable_holder or not holders


def units_from_layout(layout: ExportLayout, roles: Mapping[UUID, FieldRole]) -> list[RawUnit]:
    """One unit per instance of a section holding an ``estimate`` field (per estimate field)."""
    role_fields = _role_fields(layout.sections, roles)
    by_id = {s.entity_type_id: s for s in layout.sections}
    identity_holders: dict[str, list[tuple[SectionDescriptor, FieldDescriptor]]] = {
        role: [
            (by_id[sid], f)
            for sid, pairs in role_fields.items()
            for f, r in pairs
            if r.role == role
        ]
        for role in IDENTITY_ROLES
    }
    active_version = layout.versions[0].version_id if layout.versions else None
    units: list[RawUnit] = []
    for section in walk_sections(layout.sections):
        pairs = role_fields.get(section.entity_type_id, ())
        estimates = [(f, r) for f, r in pairs if r.role == "estimate"]
        if not estimates:
            continue
        for article in layout.articles:
            if article.run_id is None:
                continue
            run_id = article.run_id
            for instance_id, _chain in iter_records(section, article, layout.sections):
                levels = _levels_of_unit(article, layout.sections, instance_id)
                identity: dict[str, str | None] = {}
                identity_values: list[RawValue] = []
                joinable = True
                for role in IDENTITY_ROLES:
                    raw, ok = _join_identity(
                        layout, role, identity_holders[role], section, article, run_id, levels
                    )
                    joinable = joinable and ok
                    identity[role] = raw.text if raw is not None else None
                    if raw is not None:
                        identity_values.append(raw)
                ambiguous = len(estimates) > 1
                siblings = [
                    raw
                    for role in _SIBLING_ROLES
                    for f, r in pairs
                    if r.role == role and not ambiguous
                    for raw in [_raw_value(layout, role, f, run_id, instance_id)]
                    if raw is not None
                ]
                for est_field, est_role in estimates:
                    est_raw = _raw_value(layout, "estimate", est_field, run_id, instance_id)
                    units.append(
                        RawUnit(
                            article_id=article.article_id,
                            article_label=article.article_label,
                            unit_key=f"{run_id}:{instance_id}:{est_field.field_id}",
                            identity=identity,
                            measure=est_role.measure,
                            values=(
                                *([est_raw] if est_raw is not None else []),
                                *siblings,
                                *identity_values,
                            ),
                            joinable=joinable,
                            ambiguous_roles=(
                                frozenset(r.role for _, r in pairs if r.role in _SIBLING_ROLES)
                                if ambiguous
                                else frozenset()
                            ),
                            version_differs=(
                                active_version is not None
                                and article.version_id is not None
                                and article.version_id != active_version
                            ),
                        )
                    )
    return units


def dataset_from_layout(
    layout: ExportLayout, roles: Mapping[UUID, FieldRole], study: StudyContext
) -> Dataset:
    """The dataset of a consensus layout; the articles the eligibility refused are listed
    as ``not_finalized`` whatever their stage, so nothing about an unfinished run shows."""
    dataset = build_dataset(
        units_from_layout(layout, roles), study, mapped_roles=mapped_roles(roles)
    )
    unfinished = tuple(
        OmittedRow(o.article_id, o.article_label, None, "not_finalized") for o in layout.omitted
    )
    return replace(dataset, omitted=(*unfinished, *dataset.omitted))
