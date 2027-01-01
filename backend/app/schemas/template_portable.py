# backend/app/schemas/template_portable.py
"""The ``prumo-template@1`` portable template format.

One JSON object, no UUIDs: nesting carries the hierarchy, array order carries
``sort_order``, and defaults are omitted on export (serialize with
``model_dump(by_alias=True, exclude_defaults=True)``). ``role`` is never
written — it is DERIVED from nesting plus the ``group`` flag, so a file cannot
express a role/parent combination the DB CHECK constraints reject.

Validation reuses the aliases from ``template_structure`` verbatim, with ONE
deliberate relaxation: ``llm_description`` allows 4000 chars (the editor caps
at 1000, but the seeded CHARMS+Multimodal ships ~1.4k-char descriptions and the
DB has no CHECK — spec §4.3). Section/template ``description`` are capped here
(500 / 2000) because they reach prompts.

Aliases (``type``/``required``) are a deliberate deviation from the
``common.py`` "no aliases" guidance: the file is hand/LLM-authored and these
are the JSON-Schema spellings (spec §4.3). ``populate_by_name`` stays OFF so a
file cannot spell them as ``field_type``/``is_required``; ORM rows are read
with ``model_validate(row, from_attributes=True, by_name=True)`` instead.

Layering: imports nothing from ``app.models`` (check_layered_arch).
"""

from __future__ import annotations

from typing import Any, Literal, get_args

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    ValidationInfo,
    field_validator,
    model_validator,
)

from app.llm.claim_value import choice_without_options, normalize_options
from app.schemas.analysis_roles import AnalysisRole
from app.schemas.extraction import Framework, InstrumentCode
from app.schemas.template_structure import (
    AllowedUnits,
    AllowedValues,
    FieldName,
    FieldType,
    Measure,
    SectionEntryLabel,
    SectionLabel,
    SectionName,
)

PORTABLE_FORMAT_VERSION: Literal[1] = 1


# Spec §5.5: a pathological file becomes a fast 422, never a long transaction.
# The per-level caps multiply (100 × 200 × 2 levels), so a total bounds them.
MAX_SECTIONS_PER_LEVEL = 100
MAX_FIELDS_PER_SECTION = 200
MAX_TOTAL_FIELDS = 2000


#: The validation context of a file that is imported.
IMPORTING = "importing"


class PortableField(BaseModel):
    """One ``extraction_fields`` row. ``type``/``required`` are the file keys
    (JSON Schema convention); the attributes keep the column names."""

    model_config = ConfigDict(extra="forbid")

    name: FieldName
    label: str = Field(min_length=1, max_length=100)
    field_type: FieldType = Field(alias="type")
    description: str | None = Field(default=None, max_length=500)
    is_required: bool = Field(default=False, alias="required")
    llm_description: str | None = Field(default=None, max_length=4000)
    allowed_values: AllowedValues | None = None
    unit: str | None = Field(default=None, max_length=50)
    allowed_units: AllowedUnits | None = None
    allow_other: bool = False
    other_label: str | None = Field(default=None, max_length=100)
    other_placeholder: str | None = Field(default=None, max_length=200)
    allows_not_applicable: bool = False
    allows_not_evaluated: bool = False
    # 0062. TRUE by default, unlike the two above: a bundle exported before the
    # column existed carries no key, and the marker WAS available then — so it
    # must re-import as available rather than silently off.
    allows_no_information: bool = True
    # 0059. Export and import are both generic — ``model_validate(...,
    # from_attributes=True)`` on the way out and ``**f.model_dump()`` in
    # ``_field_row`` on the way in — so this line is the whole feature.
    # Omitting it would not merely skip the flag: ``extra="forbid"`` makes
    # a bundle exported WITH the key fail to re-import, and one exported
    # without it degrades the template to "no key declared", which the AI
    # path refuses rather than duplicating.
    is_entity_key: bool = False
    # 0101. Optional analysis mapping; absent key means unmapped, and an unmapped
    # field is omitted on export (defaults are dropped), so old bundles round-trip.
    analysis_role: AnalysisRole | None = None
    measure: Measure | None = None

    @field_validator("allowed_values", mode="before")
    @classmethod
    def _canonical_options(cls, raw: Any) -> list[dict[str, str]] | None:
        # Legacy files and legacy live rows hold bare strings or the
        # ``{"options": [...]}`` wrapper; ``AllowedValues`` then checks the
        # canonical items (1..100, unique by value).
        if raw is None:
            return None
        return normalize_options(raw)

    @model_validator(mode="after")
    def _choice_has_options(self, info: ValidationInfo) -> PortableField:
        # Only a file coming in: an import is published at once. Export reads the
        # live draft, where such a question is one still being written.
        if info.context == IMPORTING and choice_without_options(
            self.field_type, self.allowed_values
        ):
            raise ValueError("a choice question needs at least one option")
        return self


class PortableSection(BaseModel):
    """One ``extraction_entity_types`` row plus its fields and (for a group)
    its child sections. ``group`` and ``repeats`` both mean
    ``cardinality='many'``; nesting is ``parent_entity_type_id``, at any
    depth (0069 retired ``role``). ``entry_label`` is legal on any repeating
    section; the import keeps the bundle's value verbatim, NULL included,
    and readers fall back to
    :data:`app.models.extraction.DEFAULT_ENTRY_LABEL` for a NULL."""

    model_config = ConfigDict(extra="forbid")

    name: SectionName
    label: SectionLabel
    description: str | None = Field(default=None, max_length=500)
    is_required: bool = Field(default=False, alias="required")
    repeats: bool = False
    group: bool = False
    entry_label: SectionEntryLabel | None = None
    fields: list[PortableField] = Field(default_factory=list, max_length=MAX_FIELDS_PER_SECTION)
    sections: list[PortableSection] = Field(default_factory=list, max_length=MAX_SECTIONS_PER_LEVEL)

    @model_validator(mode="after")
    def _section_rules(self) -> PortableSection:
        if self.sections and not self.group:
            raise ValueError("sections are only allowed inside a group")
        if self.entry_label is not None and not (self.group or self.repeats):
            raise ValueError("entry_label is only allowed on a repeating section")
        # A child carrying its own ``sections`` already failed the rule above
        # on itself (it is never a group), so depth > 1 needs no extra branch.
        for child in self.sections:
            if child.group:
                raise ValueError("a group must be a root section")
        names = [f.name for f in self.fields]
        if len(set(names)) != len(names):
            raise ValueError("duplicate field name within a section")
        return self


class PortableTemplate(BaseModel):
    """The document. ``prumo_template`` and ``kind`` have NO default so they
    are always emitted even under ``exclude_defaults``."""

    model_config = ConfigDict(extra="forbid")

    prumo_template: Literal[1]
    kind: Literal["extraction"]
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=2000)
    framework: Framework = "CUSTOM"
    # The appraisal instrument the template implements. ``custom`` is the
    # default, so export omits it; a missing, null or unknown code (a file
    # from another tool, or a code a later release added) imports as
    # ``custom`` rather than refusing the whole file.
    instrument: InstrumentCode = "custom"
    version: str = Field(default="1.0.0", max_length=50)
    llm_template_instruction: str | None = Field(default=None, max_length=4000)
    sections: list[PortableSection] = Field(min_length=1, max_length=MAX_SECTIONS_PER_LEVEL)

    @field_validator("instrument", mode="before")
    @classmethod
    def _known_instrument(cls, raw: Any) -> str:
        return raw if isinstance(raw, str) and raw in get_args(InstrumentCode) else "custom"

    @model_validator(mode="after")
    def _document_rules(self) -> PortableTemplate:
        if sum(1 for s in self.sections if s.group) > 1:
            raise ValueError("at most one group per template")
        total = sum(len(s.fields) + sum(len(c.fields) for c in s.sections) for s in self.sections)
        if total > MAX_TOTAL_FIELDS:
            raise ValueError(f"at most {MAX_TOTAL_FIELDS} fields per template (found {total})")
        return self
