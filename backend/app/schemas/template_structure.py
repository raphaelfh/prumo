"""Request/response schemas for template-structure FIELD writes (B-7).

Server-side mirror of the frontend Zod ``ExtractionFieldSchema``
(frontend/types/extraction.ts) — every constraint here must stay in
lockstep with the Zod rules; the drift-guard vitest (B-7 task 5) reads
the committed openapi.json and asserts the create-field constraints
against Zod.

Layering: this module imports NOTHING from ``app.models`` — the
``field_type`` Literal is re-declared here so endpoints never touch the
model layer (scripts/fitness/check_layered_arch.py).

Deliberate scope cuts:
- ``other_label`` has NO default. The frontend Zod default
  ``'Outro (especificar)'`` was dead code (a ``.default()`` wrapped in
  ``.optional()`` never fires) and pt-BR in an English-only codebase —
  removed on both sides in this slice (panel 16).
- ``TemplateFieldReorderRequest`` is a pure payload-shape gate:
  duplicate-id rejection and template-membership verification are the
  SERVICE's job (panel 4) — multi-section batches are legal (a
  cross-section move renumbers two sections in one batch).
- Section request/response schemas (B-7 task 3) are APPENDED at the end
  of this module — the section-name rules mirror the AddSectionDialog
  Zod (looser than ``FieldName``: uppercase and a leading underscore are
  legal). ``SectionCreateRequest`` no longer mirrors a role/parent CHECK
  — 0069 dropped it; whether a named parent may own children (it must
  repeat) needs the parent ROW, so it is the service's rule.
"""

from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.llm.claim_value import normalize_options
from app.schemas.analysis_roles import MEASURE_MAX_LENGTH, AnalysisRole
from app.schemas.common import RequestId

# Re-declared from ExtractionFieldType (app.models.extraction) — see the
# layering note in the module docstring.
FieldType = Literal["text", "number", "date", "select", "multiselect", "boolean"]

FieldName = Annotated[
    str,
    StringConstraints(pattern=r"^[a-z][a-z0-9_]*$", min_length=2, max_length=50),
]


# Analysis measure label (0101): trimmed, then 1..80 characters. Whitespace-only
# is refused rather than stored as NULL; a client clears it with an explicit null.
Measure = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MEASURE_MAX_LENGTH),
]


def _reject_duplicate_items(items: list[str]) -> list[str]:
    if len(set(items)) != len(items):
        raise ValueError("items must be unique")
    return items


class OptionItem(BaseModel):
    """One select/multiselect option: ``value`` is the stored code an answer
    carries, ``label`` what a person reads. Renaming an option changes only
    its label."""

    model_config = ConfigDict(extra="forbid")

    value: str = Field(min_length=1, max_length=100)
    label: str = Field(min_length=1, max_length=100)


def _reject_duplicate_option_values(items: list[OptionItem]) -> list[OptionItem]:
    if len({item.value for item in items}) != len(items):
        raise ValueError("option values must be unique")
    return items


AllowedValues = Annotated[
    list[OptionItem],
    Field(min_length=1, max_length=100),
    AfterValidator(_reject_duplicate_option_values),
]
AllowedUnits = Annotated[
    list[Annotated[str, StringConstraints(max_length=50)]],
    Field(min_length=1, max_length=20),
    AfterValidator(_reject_duplicate_items),
]


class TemplateFieldCreateRequest(BaseModel):
    """Create a field in a section of the path template.

    ``entity_type_id`` names the owning section (mirrors the frontend
    ``ExtractionFieldInsert``); the service re-verifies it belongs to the
    path template (BOLA chain entity_type -> template -> project).
    ``sort_order`` is client-supplied (panel 10): it is a per-section
    rendering convention computed at dequeue time by the optimistic-row
    ghost chain — the server validates >= 0 and otherwise trusts it.
    """

    model_config = ConfigDict(extra="forbid")

    entity_type_id: UUID
    name: FieldName
    label: str = Field(min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    field_type: FieldType
    is_required: bool = False
    unit: str | None = Field(default=None, max_length=50)
    allowed_units: AllowedUnits | None = None
    llm_description: str | None = Field(default=None, max_length=1000)
    allowed_values: AllowedValues | None = None
    allow_other: bool = False
    other_label: str | None = Field(default=None, max_length=100)
    other_placeholder: str | None = Field(default=None, max_length=200)
    allows_not_applicable: bool = False
    allows_not_evaluated: bool = False
    # 0062: TRUE by default — the marker was universal before the column, so
    # an omitting client must keep it, not silently retire it.
    allows_no_information: bool = True
    is_entity_key: bool = False
    analysis_role: AnalysisRole | None = None
    measure: Measure | None = None
    validation_schema: dict[str, Any] | None = Field(default_factory=dict)
    sort_order: int = Field(default=0, ge=0)
    request_id: RequestId = None


# Fields whose DB columns are NOT NULL: an update may omit them, never
# null them (mirrors Zod ``.partial()``, which keeps non-nullable keys
# non-nullable).
_NON_NULLABLE_UPDATE_FIELDS = frozenset(
    {
        "name",
        "label",
        "field_type",
        "is_required",
        "allow_other",
        "allows_not_applicable",
        "allows_not_evaluated",
        "allows_no_information",
        "sort_order",
        "is_entity_key",
    }
)


class TemplateFieldUpdateRequest(BaseModel):
    """Partial update — every field optional; the service applies only the
    explicitly-set keys (``model_dump(exclude_unset=True)``).

    ``entity_type_id`` is deliberately absent (``extra="forbid"`` rejects
    it): relocating a field across sections is a MOVE with its own model
    and server-side destination checks — an update must never smuggle one.
    """

    model_config = ConfigDict(extra="forbid")

    name: FieldName | None = None
    label: str | None = Field(default=None, min_length=1, max_length=100)
    description: str | None = Field(default=None, max_length=500)
    field_type: FieldType | None = None
    is_required: bool | None = None
    unit: str | None = Field(default=None, max_length=50)
    allowed_units: AllowedUnits | None = None
    llm_description: str | None = Field(default=None, max_length=1000)
    allowed_values: AllowedValues | None = None
    allow_other: bool | None = None
    other_label: str | None = Field(default=None, max_length=100)
    other_placeholder: str | None = Field(default=None, max_length=200)
    allows_not_applicable: bool | None = None
    allows_not_evaluated: bool | None = None
    allows_no_information: bool | None = None
    # 0059: which field identifies an instance of a repeating section. At
    # most one per section — the service refuses a second one before the
    # partial unique index has to.
    is_entity_key: bool | None = None
    # 0101: both clearable with an explicit null (not in ``_NON_NULLABLE_UPDATE_FIELDS``).
    analysis_role: AnalysisRole | None = None
    measure: Measure | None = None
    validation_schema: dict[str, Any] | None = None
    sort_order: int | None = Field(default=None, ge=0)

    @model_validator(mode="after")
    def _reject_explicit_null_on_non_nullable(self) -> "TemplateFieldUpdateRequest":
        for field in self.model_fields_set & _NON_NULLABLE_UPDATE_FIELDS:
            if getattr(self, field) is None:
                raise ValueError(f"{field} may be omitted but not null")
        return self


class TemplateFieldMoveRequest(BaseModel):
    """Move a field to another section: destination + landing position.

    Both required — a move always names where it lands. The service
    refuses a destination outside the path template (the cross-template
    hole this slice closes) and treats same-section as a plain reorder
    concern, not a move.
    """

    model_config = ConfigDict(extra="forbid")

    entity_type_id: UUID
    sort_order: int = Field(ge=0)


class TemplateFieldSortOrderUpdate(BaseModel):
    """One row of a reorder batch."""

    model_config = ConfigDict(extra="forbid")

    id: UUID
    sort_order: int = Field(ge=0)


class TemplateFieldReorderRequest(BaseModel):
    """Atomic batch renumber — callers renumber the whole affected
    section(s). Multi-section batches are legal (see module docstring);
    id ownership and duplicate rejection are enforced by the service."""

    model_config = ConfigDict(extra="forbid")

    updates: list[TemplateFieldSortOrderUpdate] = Field(min_length=1)


class TemplateFieldRead(BaseModel):
    """The full field row the config editor renders (mirrors the frontend
    ``ExtractionField`` interface). Built from the ORM row via
    ``model_validate`` — the create/update/move response payload."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    entity_type_id: UUID
    name: str
    label: str
    description: str | None = None
    field_type: FieldType
    is_required: bool
    unit: str | None = None
    allowed_units: list[str] | None = None
    llm_description: str | None = None
    allowed_values: list[OptionItem] | None = None
    allow_other: bool = False
    other_label: str | None = None
    other_placeholder: str | None = None
    is_entity_key: bool = False
    allows_not_applicable: bool = False
    allows_not_evaluated: bool = False
    allows_no_information: bool = True
    analysis_role: AnalysisRole | None = None
    measure: str | None = None
    validation_schema: dict[str, Any] | None = None
    sort_order: int
    created_at: datetime

    @field_validator("allowed_values", mode="before")
    @classmethod
    def _canonical_options(cls, raw: Any) -> list[dict[str, str]] | None:
        # Legacy rows still hold bare strings; read every shape canonical.
        if raw is None:
            return None
        return normalize_options(raw) or None


class TemplateFieldDeleteResponse(BaseModel):
    """Payload of the field DELETE endpoint."""

    id: UUID
    deleted: bool


class TemplateFieldReorderResponse(BaseModel):
    """Payload of the reorder endpoint: how many rows the atomic batch
    renumbered (equals the request batch size on success)."""

    updated_count: int


# =================== SECTION SCHEMAS (B-7 task 3) ===================

# Re-declared from ExtractionCardinality (app.models.extraction) — see the
# layering note in the module docstring. ``SectionRole`` left with 0069:
# structure is the parent link plus cardinality.
SectionCardinality = Literal["one", "many"]

# Mirrors the AddSectionDialog Zod rules (frontend/components/extraction/
# dialogs/AddSectionDialog.tsx): section names are looser than field
# names — uppercase letters and a leading underscore are legal.
SectionName = Annotated[
    str,
    StringConstraints(pattern=r"^[a-zA-Z_][a-zA-Z0-9_]*$", min_length=2, max_length=50),
]

# Trimmed server-side so a whitespace-only label can never rename a
# section into invisibility (the rename path's "non-empty trimmed" rule).
SectionLabel = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
]

# The entry noun on updates: when provided it must survive a trim (a
# blanked input is a frontend no-op, never an API write). The create side
# enforces the same non-blank rule in ``_enforce_entry_label_rules``.
SectionEntryLabel = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
]

# The section description on updates — the section's AI instruction (sent
# with every extraction of the section and, for a repeating one, as the
# entry-identification instruction; the run form never shows it). Unlike a
# label, a blank is a legitimate edit: the service clears the column. Max
# length mirrors the create request and the dialog's Zod rule.
SectionDescription = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=500),
]


class SectionCreateRequest(BaseModel):
    """Create a section (entity type) in the path template.

    ``role`` is gone (0069): a section's place in the tree is its
    ``parent_entity_type_id`` plus its ``cardinality``. A new section sends
    no ``sort_order``: the server computes max+1 template-wide inside the
    INSERT itself, killing the frontend's read-then-write race. Undo of a
    delete sends the one the section had; the service makes room for it.
    Whether the named parent may HAVE children — it must repeat — is the
    service's job, because it needs the parent row; parent OWNERSHIP
    (parent belongs to THIS template) is the service's BOLA job.
    ``entry_label`` is a repeating section's entry noun (B-8, D3 — unlocked
    from the container in the entry-group train): REQUIRED, non-blank, on
    every ``cardinality='many'`` section, container included, and refused
    on a section that does not repeat. The rule lives at this API boundary:
    rows created before it may still carry NULL, the portable importer keeps
    a bundle's NULL verbatim, and the column stays nullable until the
    entry-group trees spec makes it NOT NULL; every reader falls back to
    :data:`app.models.extraction.DEFAULT_ENTRY_LABEL` meanwhile.
    """

    model_config = ConfigDict(extra="forbid")

    name: SectionName
    label: SectionLabel
    description: str | None = Field(default=None, max_length=500)
    cardinality: SectionCardinality
    parent_entity_type_id: UUID | None = None
    entry_label: SectionEntryLabel | None = None
    is_required: bool = False
    sort_order: int | None = Field(default=None, ge=0)
    request_id: RequestId = None

    @model_validator(mode="after")
    def _enforce_entry_label_rules(self) -> "SectionCreateRequest":
        """A repeating section is created WITH its entry noun — the
        identification prompt and the run form read it — so a missing one is
        refused on every section (``SectionEntryLabel`` already refuses a
        blank); a section that does not repeat cannot carry one. 0069 makes
        the same rule a CHECK, so this is the readable half of a pair."""
        if self.cardinality == "many" and self.entry_label is None:
            raise ValueError("entry_label is required on a repeating section")
        if self.cardinality != "many" and self.entry_label is not None:
            raise ValueError("entry_label is only valid for a repeating section")
        return self


class SectionUpdateRequest(BaseModel):
    """Partial section update: ``label`` and ``description`` (any
    section), ``entry_label`` (repeating sections only) and
    ``cardinality`` (any section since 0069) — the rules live in the
    service, which owns the row and its children. At least one field must be provided, and
    explicit nulls are rejected (omit instead) so a smuggled ``{"label":
    null}`` can never blank a column; a description is cleared by sending
    it blank. Replaces the label-only SectionRenameRequest; the pre-B-8
    label-only body stays valid."""

    model_config = ConfigDict(extra="forbid")

    label: SectionLabel | None = None
    entry_label: SectionEntryLabel | None = None
    cardinality: SectionCardinality | None = None
    description: SectionDescription | None = None

    @model_validator(mode="after")
    def _require_one_field_no_nulls(self) -> "SectionUpdateRequest":
        if not self.model_fields_set:
            raise ValueError(
                "at least one of label, entry_label, cardinality, description is required"
            )
        for field in self.model_fields_set:
            if getattr(self, field) is None:
                raise ValueError(f"{field} may be omitted but not null")
        return self


class SectionRead(BaseModel):
    """The full section row the config editor renders. Built from the
    ORM row via ``model_validate`` — the create/rename response payload.

    ``project_template_id`` is non-optional: the section service writes
    only project-lineage rows (global-lineage sections are seed-owned)."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    project_template_id: UUID
    name: str
    label: str
    description: str | None = None
    cardinality: SectionCardinality
    parent_entity_type_id: UUID | None = None
    # Entry noun (B-8): every repeating section is created with one; legacy rows may be NULL.
    entry_label: str | None = None
    sort_order: int
    is_required: bool
    created_at: datetime


class SectionDeleteResponse(BaseModel):
    """Payload of the section DELETE endpoint."""

    id: UUID
    deleted: bool
