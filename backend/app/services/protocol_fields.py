"""The registry of protocol fields and the pure rules over it.

Every later reader of the protocol (versions, restore, agent tools, the document
view) goes through :data:`PROTOCOL_FIELDS`. A field's ``key`` is its path in
``ProtocolDocument``. Reading is tolerant: legacy shapes (a nested ``timing``, a
bare-string slot, nulls) and their canonical form read as the same value, so a
change is only reported when the content moved. No function here touches the
database.
"""

from __future__ import annotations

import copy
from collections.abc import Mapping
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any, Literal, cast, get_args

from app.schemas.project_protocol import DatabaseQueryState
from app.schemas.protocol import (
    REVIEW_STAGE_PHASES,
    REVIEW_STAGE_STATES,
    ProtocolDocument,
    ProtocolFieldKind,
    ProtocolFieldsWrite,
    ProtocolFieldValue,
    ProtocolSection,
)
from app.services.project_ai_context import (
    eligibility_payload,
    slots_payload,
    string_list,
    study_design_payload,
)
from app.services.project_protocol import picots_switch_on

if TYPE_CHECKING:
    from app.models.project import Project


@dataclass(frozen=True, slots=True)
class ProtocolField:
    """One leaf of the protocol: where it lives and how it reads."""

    key: str
    section: ProtocolSection
    kind: ProtocolFieldKind
    column: str
    path: tuple[str, ...] = ()
    needed: int = 0  # non-blank items the field needs; 0 when it is not needed


_SLOTS = (
    "population",
    "index_models",
    "comparator_models",
    "outcomes",
    "timing",
    "setting_and_intended_use",
)
_PICOTS = "picots_config_ai_review"
_METADATA = "protocol_metadata"


def _plain(
    key: str, section: ProtocolSection, kind: ProtocolFieldKind = "text", needed: int = 0
) -> ProtocolField:
    return ProtocolField(key, section, kind, key, needed=needed)


def _nested(
    column: str,
    prefix: str,
    section: ProtocolSection,
    names: tuple[str, ...],
    kind: ProtocolFieldKind = "text",
    kinds: Mapping[str, ProtocolFieldKind] | None = None,
    needed: Mapping[str, int] | None = None,
) -> list[ProtocolField]:
    return [
        ProtocolField(
            f"{prefix}.{name}",
            section,
            (kinds or {}).get(name, kind),
            column,
            (name,),
            (needed or {}).get(name, 0),
        )
        for name in names
    ]


def _meta(
    section: ProtocolSection,
    names: tuple[str, ...],
    kinds: Mapping[str, ProtocolFieldKind] | None = None,
    needed: Mapping[str, int] | None = None,
) -> list[ProtocolField]:
    return _nested(_METADATA, "protocol_metadata", section, names, "text", kinds, needed)


_NEEDED_SLOTS = ("population", "index_models", "outcomes")


def _slot_fields() -> list[ProtocolField]:
    fields: list[ProtocolField] = []
    for slot in _SLOTS:
        for leaf, kind in (("description", "text"), ("inclusion", "list"), ("exclusion", "list")):
            fields.append(
                ProtocolField(
                    f"picots.{slot}.{leaf}",
                    "eligibility",
                    cast("ProtocolFieldKind", kind),
                    _PICOTS,
                    (slot, leaf),
                    int(leaf == "description" and slot in _NEEDED_SLOTS),
                )
            )
    return fields


PROTOCOL_FIELDS: tuple[ProtocolField, ...] = (
    _plain("review_title", "question", needed=1),
    *_meta("question", ("review_question",), needed={"review_question": 1}),
    _plain("review_type", "question", "choice", needed=1),
    _plain("condition_studied", "question", needed=1),
    _plain("review_rationale", "question", needed=1),
    _plain("review_keywords", "question", "list", needed=3),
    *_meta("question", ("check_similar", "original_language_title")),
    *_meta("question", ("is_living_review",), {"is_living_review": "bool"}),
    *_slot_fields(),
    *_nested(
        "eligibility_criteria",
        "eligibility_criteria",
        "eligibility",
        ("inclusion", "exclusion", "notes"),
        kinds={"inclusion": "list", "exclusion": "list"},
    ),
    *_nested(
        "study_design",
        "study_design",
        "eligibility",
        ("types", "notes"),
        kinds={"types": "list"},
        needed={"types": 1},
    ),
    _plain("review_context", "eligibility"),
    *_meta("eligibility", ("study_date_restrictions", "additional_outcomes")),
    ProtocolField("picots_enabled", "eligibility", "switch", "settings"),
    *_meta(
        "searches",
        (
            "databases",
            "search_date_from",
            "search_date_to",
            "language_restrictions",
            "other_id_methods",
            "unpublished_studies",
        ),
        {"databases": "list"},
        {"databases": 1},
    ),
    _plain("search_strategy", "searches", needed=1),
    *_meta(
        "searches",
        ("database_queries", "published_search_url"),
        {"database_queries": "queries"},
    ),
    *_meta(
        "methods",
        (
            "screening_plan",
            "data_extraction_plan",
            "rob_plan",
            "data_synthesis_strategy",
            "subgroups",
            "reporting_bias",
            "certainty",
            "planned_ai_use",
        ),
        needed=dict.fromkeys(
            ("screening_plan", "data_extraction_plan", "rob_plan", "data_synthesis_strategy"), 1
        ),
    ),
    *_meta(
        "registration",
        (
            "review_stage",
            "start_date",
            "completion_date",
            "review_status",
            "publication_plans",
            "named_contact",
            "named_contact_email",
            "organisational_affiliation",
            "funding",
            "conflicts_of_interest",
            "country",
            "registration_id",
            "published_protocol_url",
            "other_registration_details",
            "same_author_existing_review",
            "additional_info",
        ),
        {"review_stage": "stage", "review_status": "choice"},
        dict.fromkeys(
            (
                "start_date",
                "named_contact",
                "named_contact_email",
                "organisational_affiliation",
                "funding",
                "conflicts_of_interest",
                "country",
            ),
            1,
        ),
    ),
)

_BY_KEY = {field.key: field for field in PROTOCOL_FIELDS}

#: What a save of the search part of the protocol may touch.
SEARCH_KEYS: frozenset[str] = frozenset(
    field.key for field in PROTOCOL_FIELDS if field.section == "searches"
)

DraftRule = Literal["idea", "paste", "quote", "never"]


def _rule(rule: DraftRule, *keys: str) -> dict[str, DraftRule]:
    return dict.fromkeys(keys, rule)


def _meta_rule(rule: DraftRule, *names: str) -> dict[str, DraftRule]:
    return _rule(rule, *(f"{_METADATA}.{name}" for name in names))


#: What an AI draft may do with each field: fill it from a bare question
#: (``idea``), only move it from a pasted protocol (``paste``), only when its
#: words are found in that text (``quote``), or never.
DRAFT_RULES: Mapping[str, DraftRule] = {
    **_rule("idea", "review_title", "review_type", "condition_studied", "review_keywords"),
    **_meta_rule("idea", "review_question"),
    **_rule("idea", *(field.key for field in _slot_fields()), "study_design.types"),
    **_rule(
        "paste",
        "review_rationale",
        "review_context",
        "search_strategy",
        "eligibility_criteria.inclusion",
        "eligibility_criteria.exclusion",
        "eligibility_criteria.notes",
        "study_design.notes",
    ),
    **_meta_rule(
        "paste",
        "check_similar",
        "original_language_title",
        "study_date_restrictions",
        "additional_outcomes",
        "databases",
        "language_restrictions",
        "other_id_methods",
        "unpublished_studies",
        "screening_plan",
        "data_extraction_plan",
        "rob_plan",
        "data_synthesis_strategy",
        "subgroups",
        "reporting_bias",
        "certainty",
        "publication_plans",
        "additional_info",
    ),
    **_meta_rule(
        "quote",
        "search_date_from",
        "search_date_to",
        "start_date",
        "completion_date",
        "review_status",
        "named_contact",
        "named_contact_email",
        "organisational_affiliation",
        "funding",
        "registration_id",
        "published_search_url",
        "conflicts_of_interest",
        "country",
        "published_protocol_url",
        "other_registration_details",
        "same_author_existing_review",
    ),
    **_rule("never", "picots_enabled"),
    **_meta_rule("never", "is_living_review", "review_stage", "planned_ai_use", "database_queries"),
}

#: The ``projects`` columns a snapshot carries (the switch lives in ``settings``).
#: A column added later: restoring an older snapshot keeps the current text, so ``_replay``
#: in ``protocol_history.py`` must keep that field's provenance.
SNAPSHOT_COLUMNS: tuple[str, ...] = (
    "review_title",
    "condition_studied",
    "review_rationale",
    "review_context",
    "search_strategy",
    "review_type",
    "review_keywords",
    _PICOTS,
    "eligibility_criteria",
    "study_design",
    _METADATA,
)

#: Changes to these keys move what the eligibility screen is judged against.
ELIGIBILITY_CHANGE_KEYS: frozenset[str] = frozenset(
    field.key
    for field in PROTOCOL_FIELDS
    if field.column == _PICOTS
    or (field.column == "eligibility_criteria" and field.path[0] in ("inclusion", "exclusion"))
)


def snapshot_of(project: Project) -> dict[str, Any]:
    """The raw protocol columns of a project row, detached from it, plus the switch."""
    snapshot = {column: copy.deepcopy(getattr(project, column)) for column in SNAPSHOT_COLUMNS}
    snapshot["picots_enabled"] = picots_switch_on(project.settings)
    return snapshot


def _text(raw: Any) -> str:
    return raw if isinstance(raw, str) else ""


def _stage(raw: Any) -> dict[str, str]:
    stored = raw if isinstance(raw, Mapping) else {}
    return {
        phase: state
        if isinstance((state := stored.get(phase)), str) and state in REVIEW_STAGE_STATES
        else "not_started"
        for phase in REVIEW_STAGE_PHASES
    }


def _queries(raw: Any) -> dict[str, dict[str, str]]:
    """The entries with a text query, each with its state and base; any other is left out."""
    found: dict[str, dict[str, str]] = {}
    for name, entry in raw.items() if isinstance(raw, Mapping) else ():
        query = _text(entry.get("query")) if isinstance(entry, Mapping) else ""
        if query.strip():
            state = entry.get("state")
            found[name] = {
                "query": query,
                "state": state if state in get_args(DatabaseQueryState) else "written",
                "base": _text(entry.get("base")),
            }
    return found


def _read(field: ProtocolField, raw: Any) -> ProtocolFieldValue:
    if field.kind == "list":
        return string_list(raw)
    if field.kind == "bool" or field.kind == "switch":
        return raw is True
    if field.kind == "stage":
        return _stage(raw)
    if field.kind == "queries":
        return _queries(raw)
    if field.kind == "choice" and not field.path:
        return raw if isinstance(raw, str) else None
    return _text(raw)


def canonical_value(key: str, raw: Any) -> ProtocolFieldValue:
    """``raw`` as the field ``key`` reads it: how a caller's copy of a value is compared."""
    return _read(_BY_KEY[key], raw)


def field_values(snapshot: Mapping[str, Any]) -> dict[str, ProtocolFieldValue]:
    """Every field of the snapshot in canonical form, keyed in registry order."""
    payloads: dict[str, Mapping[str, Any]] = {
        _PICOTS: slots_payload(snapshot.get(_PICOTS)),
        "eligibility_criteria": eligibility_payload(snapshot.get("eligibility_criteria")),
        "study_design": study_design_payload(snapshot.get("study_design")),
    }
    metadata = snapshot.get(_METADATA)
    payloads[_METADATA] = metadata if isinstance(metadata, Mapping) else {}
    values: dict[str, ProtocolFieldValue] = {}
    for field in PROTOCOL_FIELDS:
        if field.column == "settings":
            values[field.key] = snapshot.get("picots_enabled") is True
            continue
        if not field.path:
            values[field.key] = _read(field, snapshot.get(field.column))
            continue
        raw: Any = payloads[field.column]
        for part in field.path:
            raw = raw.get(part) if isinstance(raw, Mapping) else None
        # Slots, eligibility and study design are already canonical, and ``_read`` is idempotent.
        values[field.key] = _read(field, raw)
    return values


def changed_keys(before: Mapping[str, Any], after: Mapping[str, Any]) -> list[str]:
    """The fields whose canonical value differs, in registry order."""
    old, new = field_values(before), field_values(after)
    return [key for key in old if old[key] != new[key]]


def _is_set(dumped: Mapping[str, Any], key: str) -> bool:
    node: Any = dumped
    for part in key.split("."):
        if not isinstance(node, Mapping) or part not in node:
            return False
        node = node[part]
    return True


def submitted_values(fields: ProtocolFieldsWrite) -> dict[str, ProtocolFieldValue]:
    """The leaves the caller set, in canonical form. A leaf left out stays out."""
    dumped = fields.model_dump(exclude_unset=True)
    snapshot = {_PICOTS if k == "picots" else k: v for k, v in dumped.items()}
    values = field_values(snapshot)
    return {key: values[key] for key in values if _is_set(dumped, key)}


def merged_columns(
    snapshot: Mapping[str, Any], edits: Mapping[str, ProtocolFieldValue]
) -> dict[str, Any]:
    """Whole new values for the columns the edits touch; the switch is not a column here.

    A column keeps every stored key the registry does not know, and a PICOTS column
    also the stored form of every slot the edits leave alone. The queries by database
    are kept as stored too, unless they are edited. Only the registry's other leaves of
    the touched columns are overwritten, in canonical form.
    """
    current = field_values(snapshot)
    touched = [_BY_KEY[key] for key in edits]
    columns: dict[str, Any] = {}
    for column in dict.fromkeys(f.column for f in touched if f.column != "settings"):
        fields = [f for f in PROTOCOL_FIELDS if f.column == column]
        if not fields[0].path:
            columns[column] = copy.deepcopy(edits[fields[0].key])
            continue
        stored = snapshot.get(column)
        result: dict[str, Any] = copy.deepcopy(dict(stored)) if isinstance(stored, Mapping) else {}
        slots = {f.path[0] for f in touched if f.column == column}
        if column == _PICOTS:
            result.update({slot: {} for slot in slots})  # a stored bare string or legacy pair
        for field in fields:
            if column == _PICOTS and field.path[0] not in slots:
                continue
            if field.kind == "queries" and field.key not in edits:
                continue
            target = result
            for part in field.path[:-1]:
                target = target.setdefault(part, {})
            target[field.path[-1]] = copy.deepcopy(edits.get(field.key, current[field.key]))
        columns[column] = result
    return columns


def restored_columns(current: Mapping[str, Any], target: Mapping[str, Any]) -> dict[str, Any]:
    """The raw ``target`` value of each column that holds a field that differs from ``current``.

    Raw, not canonical: a legacy shape comes back as it was stored. The switch is
    not a column and is never here. A column the target snapshot lacks (taken before
    the column existed) is left alone: that version says nothing about it.
    """
    columns = dict.fromkeys(
        _BY_KEY[key].column
        for key in changed_keys(current, target)
        if _BY_KEY[key].column != "settings"
    )
    return {column: copy.deepcopy(target[column]) for column in columns if column in target}


def _nest(values: Mapping[str, ProtocolFieldValue]) -> dict[str, Any]:
    nested: dict[str, Any] = {}
    for key, value in values.items():
        target = nested
        *parents, leaf = key.split(".")
        for part in parents:
            target = target.setdefault(part, {})
        target[leaf] = value
    return nested


def document_of(snapshot: Mapping[str, Any]) -> ProtocolDocument:
    """The snapshot as a ``ProtocolDocument``: loose on read, never refuses stored text."""
    return ProtocolDocument.model_validate(_nest(field_values(snapshot)))
