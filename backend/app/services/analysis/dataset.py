"""Pure analysis dataset: one row per analysis unit, values passed through, flags and gaps.

No database, no layout and, above all, no arithmetic on the values (spec D7): a
value leaves ``build_dataset`` as the very object that went in under the same
role of the same unit. A missing value stays missing and is reported as a gap.
``tests/unit/test_analysis_dataset.py`` guards this module's source.
"""

from __future__ import annotations

from collections import Counter, defaultdict
from dataclasses import dataclass, field
from typing import Final
from uuid import UUID

COLUMNS: Final[tuple[str, ...]] = (
    "article_id",
    "article",
    "outcome",
    "timepoint",
    "model",
    "cohort",
    "measure",
    "estimate",
    "lower",
    "upper",
    "se",
    "n",
    "events",
    "unit",
    "flags",
    "missing",
)

#: Roles whose value sits in the unit's own section; the rest are identity roles.
VALUE_ROLES: Final[tuple[str, ...]] = ("estimate", "lower", "upper", "se", "n", "events")
IDENTITY_ROLES: Final[tuple[str, ...]] = ("outcome", "timepoint", "model", "cohort")

Scalar = int | float | str | bool | None


@dataclass(frozen=True)
class RawValue:
    """One published value of a unit. ``status`` is the export status of the cell."""

    role: str
    field_id: UUID
    field_name: str
    status: str  # answered | absent | rejected | cleared | nonconforming
    value: Scalar
    unit: str | None
    run_id: UUID
    instance_id: UUID
    # The ids the evidence of this published value hangs on (never who decided).
    selected_decision_id: UUID | None = None
    proposal_id: UUID | None = None
    # How an identity role prints (the stored text, else the export's own rendering);
    # ``None`` for a value role, which travels as ``value``.
    text: str | None = None


@dataclass(frozen=True)
class RawUnit:
    article_id: UUID
    article_label: str
    unit_key: str
    identity: dict[str, str | None]
    measure: str | None
    values: tuple[RawValue, ...]
    joinable: bool
    version_differs: bool = False
    # Sibling roles the unit's section holds but that were NOT attached because the
    # section has 2+ estimate fields (which estimate would own them is unknowable).
    ambiguous_roles: frozenset[str] = frozenset()


@dataclass(frozen=True)
class StudyContext:
    study_of: dict[UUID, str]
    open_overlap: frozenset[frozenset[UUID]]


@dataclass(frozen=True)
class Gap:
    """A mapped role the unit has no usable value for, and why."""

    role: str
    reason: str  # not_extracted | ambiguous_siblings | absent | rejected | cleared | nonconforming


@dataclass(frozen=True)
class AnalysisRow:
    unit_key: str
    article_id: UUID
    article_label: str
    outcome: str | None
    timepoint: str | None
    model: str | None
    cohort: str | None
    measure: str | None
    estimate: Scalar
    lower: Scalar
    upper: Scalar
    se: Scalar
    n: Scalar
    events: Scalar
    unit: str | None
    flags: tuple[str, ...]
    gaps: tuple[Gap, ...]
    values: tuple[RawValue, ...]  # for the evidence lookup of the service


@dataclass(frozen=True)
class OmittedRow:
    article_id: UUID
    article_label: str
    unit_key: str | None
    reason: str
    detail: str | None = None  # a readable name of the unit (model, outcome, ...); no ids


@dataclass(frozen=True)
class MissingSummary:
    """What is missing overall: rows kept, rows with a gap, and rows missing each role."""

    rows: int
    rows_with_gaps: int
    by_role: tuple[tuple[str, int], ...]


@dataclass(frozen=True)
class Dataset:
    rows: tuple[AnalysisRow, ...]
    omitted: tuple[OmittedRow, ...]
    missing: MissingSummary
    columns: tuple[str, ...] = field(default=COLUMNS)
    mapped_roles: frozenset[str] = frozenset()


def _answered(unit: RawUnit, role: str) -> RawValue | None:
    for v in unit.values:
        if v.role == role and v.status == "answered" and v.value is not None:
            return v
    return None


def _gap(unit: RawUnit, role: str) -> Gap | None:
    """The gap of ``role`` in ``unit``, or ``None`` when it holds a usable value."""
    if _answered(unit, role) is not None:
        return None
    seen = [v.status for v in unit.values if v.role == role]
    if seen:
        return Gap(role, seen[0])
    return Gap(role, "ambiguous_siblings" if role in unit.ambiguous_roles else "not_extracted")


def _group(unit: RawUnit) -> tuple[str | None, str | None, str | None]:
    i = unit.identity
    return (i.get("outcome"), i.get("timepoint"), unit.measure)


def _detail(unit: RawUnit) -> str | None:
    """The unit named by its identity text, for people (never an id)."""
    parts = [unit.identity.get(role) for role in ("model", "outcome", "timepoint", "cohort")]
    return " / ".join(p for p in parts if p) or None


def _estimate_unit(unit: RawUnit) -> str:
    est = _answered(unit, "estimate")
    return (est.unit or "").strip() if est is not None else ""


def build_dataset(
    units: list[RawUnit], study: StudyContext, *, mapped_roles: frozenset[str] = frozenset()
) -> Dataset:
    kept: list[tuple[RawUnit, RawValue]] = []
    omitted: list[OmittedRow] = []
    for u in units:
        if not u.joinable:
            omitted.append(
                OmittedRow(
                    u.article_id, u.article_label, u.unit_key, "identity_not_joinable", _detail(u)
                )
            )
            continue
        est = _answered(u, "estimate")
        if est is None:
            reason = (
                "estimate_not_answered"
                if any(v.role == "estimate" for v in u.values)
                else "no_estimate"
            )
            omitted.append(
                OmittedRow(u.article_id, u.article_label, u.unit_key, reason, _detail(u))
            )
            continue
        kept.append((u, est))

    groups: dict[tuple[str | None, str | None, str | None], list[RawUnit]] = defaultdict(list)
    for u, _ in kept:
        groups[_group(u)].append(u)

    flags_by_key: dict[str, set[str]] = defaultdict(set)
    for u, _ in kept:
        if u.version_differs:
            flags_by_key[u.unit_key].add("version_differs")
    for members in groups.values():
        if len({_estimate_unit(m) for m in members if _estimate_unit(m)}) > 1:
            for m in members:
                flags_by_key[m.unit_key].add("unit_mismatch")
        by_cohort: dict[str, set[UUID]] = defaultdict(set)
        for m in members:
            label = (m.identity.get("cohort") or "").strip().casefold()
            if label:
                by_cohort[label].add(m.article_id)
        by_study: dict[str, set[UUID]] = defaultdict(set)
        for m in members:
            sid = study.study_of.get(m.article_id)
            if sid:
                by_study[sid].add(m.article_id)
        present = {m.article_id for m in members}
        for m in members:
            label = (m.identity.get("cohort") or "").strip().casefold()
            if label and len(by_cohort[label]) > 1:
                flags_by_key[m.unit_key].add("repeated_cohort")
            sid = study.study_of.get(m.article_id)
            if sid and len(by_study[sid]) > 1:
                flags_by_key[m.unit_key].add("shared_study")
            if any(pair <= present and m.article_id in pair for pair in study.open_overlap):
                flags_by_key[m.unit_key].add("open_overlap")

    rows: list[AnalysisRow] = []
    missing_by_role: Counter[str] = Counter()
    rows_with_gaps: list[str] = []
    for u, est in kept:
        lower, upper, se = (_answered(u, r) for r in ("lower", "upper", "se"))
        if not ((lower is not None and upper is not None) or se is not None):
            flags_by_key[u.unit_key].add("missing_uncertainty")
        gaps = tuple(
            g
            for role in (*VALUE_ROLES, *IDENTITY_ROLES)
            if role in mapped_roles and role != "estimate"
            for g in [_unit_gap(u, role)]
            if g is not None
        )
        if gaps:
            rows_with_gaps.append(u.unit_key)
        missing_by_role.update(g.role for g in gaps)

        def pick(role: str, unit: RawUnit = u) -> Scalar:
            v = _answered(unit, role)
            return v.value if v is not None else None

        rows.append(
            AnalysisRow(
                unit_key=u.unit_key,
                article_id=u.article_id,
                article_label=u.article_label,
                outcome=u.identity.get("outcome"),
                timepoint=u.identity.get("timepoint"),
                model=u.identity.get("model"),
                cohort=u.identity.get("cohort"),
                measure=u.measure,
                estimate=est.value,
                lower=pick("lower"),
                upper=pick("upper"),
                se=pick("se"),
                n=pick("n"),
                events=pick("events"),
                unit=est.unit,
                flags=tuple(sorted(flags_by_key[u.unit_key])),
                gaps=gaps,
                values=u.values,
            )
        )
    return Dataset(
        rows=tuple(rows),
        omitted=tuple(omitted),
        mapped_roles=mapped_roles,
        missing=MissingSummary(
            rows=len(rows),
            rows_with_gaps=len(rows_with_gaps),
            by_role=tuple(sorted(missing_by_role.items())),
        ),
    )


def _unit_gap(unit: RawUnit, role: str) -> Gap | None:
    """Identity roles read the joined text in ``identity``; value roles read ``values``."""
    if role in IDENTITY_ROLES:
        if (unit.identity.get(role) or "") != "":
            return None
        seen = [v.status for v in unit.values if v.role == role]
        return Gap(role, seen[0] if seen else "not_extracted")
    return _gap(unit, role)
