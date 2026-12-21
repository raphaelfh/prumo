"""The pure analysis dataset: one row per unit, values copied, flags and gaps (spec D7).

No statistic is produced anywhere: every value that leaves ``build_dataset`` is the
very object that went in under the same role of the same unit, and the modules
that build the dataset and the workbook import no numeric library and do no
arithmetic.
"""

from __future__ import annotations

import ast
import dataclasses
import re
from pathlib import Path
from uuid import uuid4

import pytest

from app.services.analysis.dataset import (
    RawUnit,
    RawValue,
    StudyContext,
    build_dataset,
)

#: Column-name fragments that would mean a statistic leaked into the output.
FORBIDDEN_COLUMN_FRAGMENTS: tuple[str, ...] = (
    "pooled",
    "weight",
    "i2",
    "i_squared",
    "tau",
    "heterogeneity",
    "effect_size",
    "smd",
    "z_score",
    "p_value",
)

A1, A2, A3 = uuid4(), uuid4(), uuid4()
VALUE_ROLES = ("estimate", "lower", "upper", "se", "n", "events")
ALL_MAPPED = frozenset({"estimate", "lower", "upper", "outcome", "timepoint", "model", "cohort"})


def val(role: str, value, *, unit: str | None = None, status: str = "answered") -> RawValue:
    return RawValue(
        role=role,
        field_id=uuid4(),
        field_name=role,
        status=status,
        value=value,
        unit=unit,
        run_id=uuid4(),
        instance_id=uuid4(),
    )


def unit(
    article,
    label,
    *,
    est=0.8,
    lower=0.7,
    upper=0.9,
    unit_="",
    cohort="Cohort A",
    outcome="Mortality",
    timepoint="1 year",
    model="LR",
    measure="c-statistic",
    extra=(),
    est_status="answered",
    version_differs=False,
) -> RawUnit:
    vals = [val("estimate", est, unit=unit_ or None, status=est_status)]
    if lower is not None:
        vals.append(val("lower", lower))
    if upper is not None:
        vals.append(val("upper", upper))
    vals.extend(extra)
    return RawUnit(
        article_id=article,
        article_label=label,
        unit_key=str(uuid4()),
        identity={"outcome": outcome, "timepoint": timepoint, "model": model, "cohort": cohort},
        measure=measure,
        values=tuple(vals),
        joinable=True,
        version_differs=version_differs,
    )


NO_STUDY = StudyContext(study_of={}, open_overlap=frozenset())


def build(units, study=NO_STUDY, mapped=ALL_MAPPED):
    return build_dataset(units, study, mapped_roles=mapped)


def test_rows_pass_values_through_unchanged() -> None:
    ds = build([unit(A1, "Smith 2020", est=0.8123, lower=0.71, upper=0.9)])
    row = ds.rows[0]
    assert (row.estimate, row.lower, row.upper) == (0.8123, 0.71, 0.9)
    assert row.flags == ()
    assert ds.omitted == ()


def test_odd_formatting_comes_out_byte_identical() -> None:
    """Strings stay the same objects of the same type: no parse, round or reformat."""
    est, lower, upper, se, n = " 0.80 ", "0.7e0", "+.900", "1E-2", "1,234"
    u = unit(
        A1,
        "Smith 2020",
        est=est,
        lower=lower,
        upper=upper,
        extra=(val("se", se), val("n", n), val("events", 3), val("events", True)),
    )
    row = build([u]).rows[0]
    assert (row.estimate, row.lower, row.upper, row.se, row.n) == (est, lower, upper, se, n)
    for got, sent in ((row.estimate, est), (row.lower, lower), (row.upper, upper), (row.n, n)):
        assert type(got) is str and got.encode() == sent.encode()
    assert type(row.events) is int and row.events == 3  # an int is not widened to a float


@pytest.mark.parametrize(
    ("lower", "upper"), [(0.1, 0.9), (None, 0.9), (0.1, None), (None, None), ("0.1", "0.9")]
)
def test_se_is_never_derived_from_the_interval(lower, upper) -> None:
    """Whatever lower/upper hold, an unmapped-in-data ``se`` stays missing."""
    row = build([unit(A1, "Smith 2020", lower=lower, upper=upper)]).rows[0]
    assert row.se is None
    assert all(v.role != "se" for v in row.values)


def test_each_column_equals_the_same_unit_role_value() -> None:
    """A wrong-field copy would pass an 'is in the input set' check; this does not."""
    units = []
    for i, art in enumerate((A1, A2, A3)):
        base = (i + 1) * 100
        units.append(
            unit(
                art,
                f"R{i}",
                est=base + 1,
                lower=base + 2,
                upper=base + 3,
                extra=(val("se", base + 4), val("n", base + 5), val("events", base + 6)),
                cohort=f"C{i}",
            )
        )
    ds = build(units)
    assert len(ds.rows) == len(units)  # one row per unit: nothing aggregated
    for row, source in zip(ds.rows, units, strict=True):
        by_role = {v.role: v.value for v in source.values}
        for role in VALUE_ROLES:
            assert getattr(row, role) == by_role[role], role


def test_missing_uncertainty_is_flagged_never_computed() -> None:
    row = build([unit(A1, "Smith 2020", lower=None, upper=None)]).rows[0]
    assert "missing_uncertainty" in row.flags
    assert row.se is None and row.lower is None and row.upper is None


def test_se_alone_counts_as_uncertainty() -> None:
    u = unit(A1, "Smith 2020", lower=None, upper=None, extra=(val("se", 0.03),))
    assert "missing_uncertainty" not in build([u]).rows[0].flags


def test_unit_mismatch_within_group_is_flagged_on_every_row_of_the_group() -> None:
    a = unit(A1, "Smith 2020", unit_="%")
    b = unit(A2, "Jones 2021", unit_="ratio", cohort="Cohort B")
    c = unit(A3, "Other 2022", unit_="%", outcome="Stroke", cohort="Cohort C")
    flags = {r.article_label: r.flags for r in build([a, b, c]).rows}
    assert "unit_mismatch" in flags["Smith 2020"] and "unit_mismatch" in flags["Jones 2021"]
    assert "unit_mismatch" not in flags["Other 2022"]


def test_repeated_cohort_across_articles_is_flagged_case_insensitively() -> None:
    a = unit(A1, "Smith 2020", cohort="UK Biobank")
    b = unit(A2, "Jones 2021", cohort="uk biobank")
    assert all("repeated_cohort" in r.flags for r in build([a, b]).rows)


def test_same_cohort_inside_one_article_is_not_repeated() -> None:
    a = unit(A1, "Smith 2020", cohort="X", model="LR")
    b = unit(A1, "Smith 2020", cohort="X", model="RF")
    assert all("repeated_cohort" not in r.flags for r in build([a, b]).rows)


def test_shared_study_and_open_overlap_flags() -> None:
    a = unit(A1, "Smith 2020", cohort="A")
    b = unit(A2, "Smith 2021 follow-up", cohort="B")
    c = unit(A3, "Lee 2022", cohort="C")
    study = StudyContext(
        study_of={A1: "S1", A2: "S1"}, open_overlap=frozenset({frozenset({A1, A3})})
    )
    flags = {r.article_label: set(r.flags) for r in build([a, b, c], study).rows}
    assert "shared_study" in flags["Smith 2020"] and "shared_study" in flags["Smith 2021 follow-up"]
    assert "open_overlap" in flags["Smith 2020"] and "open_overlap" in flags["Lee 2022"]
    assert "open_overlap" not in flags["Smith 2021 follow-up"]


def test_a_report_pinned_to_another_template_version_is_flagged_not_hidden() -> None:
    old = unit(A1, "Smith 2020", version_differs=True)
    new = unit(A2, "Jones 2021", cohort="B")
    ds = build([old, new])
    flags = {r.article_label: r.flags for r in ds.rows}
    assert "version_differs" in flags["Smith 2020"]
    assert "version_differs" not in flags["Jones 2021"]
    assert len(ds.rows) == 2


@pytest.mark.parametrize("status", ["absent", "rejected", "cleared", "nonconforming"])
def test_unanswered_estimate_is_omitted_with_reason(status: str) -> None:
    ds = build([unit(A1, "Smith 2020", est=None, est_status=status)])
    assert ds.rows == ()
    assert [(o.article_label, o.reason) for o in ds.omitted] == [
        ("Smith 2020", "estimate_not_answered")
    ]


def test_unit_without_any_estimate_value_is_omitted_as_no_estimate() -> None:
    u = unit(A1, "Smith 2020")
    u = dataclasses.replace(u, values=tuple(v for v in u.values if v.role != "estimate"))
    assert [o.reason for o in build([u]).omitted] == ["no_estimate"]


def test_not_joinable_unit_is_omitted_with_reason() -> None:
    u = dataclasses.replace(unit(A1, "Smith 2020"), joinable=False)
    assert [o.reason for o in build([u]).omitted] == ["identity_not_joinable"]


def test_incomplete_rows_are_returned_with_explicit_gaps_and_a_summary() -> None:
    complete = unit(A1, "Smith 2020", cohort="A")
    no_upper = unit(A2, "Jones 2021", upper=None, cohort="B")
    rejected_lower = unit(
        A3, "Lee 2022", cohort="C", lower=None, extra=(val("lower", None, status="rejected"),)
    )
    no_cohort = unit(A1, "Smith 2020", cohort=None, model="RF")
    ds = build([complete, no_upper, rejected_lower, no_cohort])
    gaps = {(r.article_label, r.model): {(g.role, g.reason) for g in r.gaps} for r in ds.rows}
    assert gaps[("Smith 2020", "LR")] == set()
    assert gaps[("Jones 2021", "LR")] == {("upper", "not_extracted")}
    assert gaps[("Lee 2022", "LR")] == {("lower", "rejected")}
    assert gaps[("Smith 2020", "RF")] == {("cohort", "not_extracted")}
    assert len(ds.rows) == 4  # a gap never drops a row
    assert ds.missing.rows == 4 and ds.missing.rows_with_gaps == 3
    assert dict(ds.missing.by_role) == {"upper": 1, "lower": 1, "cohort": 1}


def test_unmapped_roles_are_not_gaps() -> None:
    ds = build([unit(A1, "Smith 2020", upper=None)], mapped=frozenset({"estimate", "lower"}))
    assert ds.rows[0].gaps == ()
    assert ds.missing.rows_with_gaps == 0


def test_no_statistic_column_exists() -> None:
    ds = build([unit(A1, "Smith 2020"), unit(A2, "Jones 2021", cohort="B")])
    for column in ds.columns:
        assert not any(bad in column.lower() for bad in FORBIDDEN_COLUMN_FRAGMENTS), column
    for field in dataclasses.fields(ds.rows[0]):
        assert not any(bad in field.name.lower() for bad in FORBIDDEN_COLUMN_FRAGMENTS)


def test_dataset_exposes_no_authorship_keys() -> None:
    ds = build([unit(A1, "Smith 2020")])
    blob = repr(ds) + repr([f.name for f in dataclasses.fields(RawValue)])
    for banned in ("actor", "created_by", "attribution", "reviewer", "profile"):
        assert banned not in blob


def test_siblings_of_a_section_with_two_estimates_are_a_distinct_gap() -> None:
    u = dataclasses.replace(
        unit(A1, "Smith 2020", lower=None, upper=None),
        ambiguous_roles=frozenset({"lower", "upper"}),
    )
    gaps = {(g.role, g.reason) for g in build([u]).rows[0].gaps}
    assert gaps == {("lower", "ambiguous_siblings"), ("upper", "ambiguous_siblings")}


def test_an_ambiguous_role_with_a_recorded_status_keeps_that_status() -> None:
    u = unit(
        A1,
        "Smith 2020",
        lower=None,
        upper=0.9,
        extra=(val("lower", None, status="rejected"),),
    )
    u = dataclasses.replace(u, ambiguous_roles=frozenset({"lower"}))
    assert {(g.role, g.reason) for g in build([u]).rows[0].gaps} == {("lower", "rejected")}


def test_identity_text_keeps_stored_text_and_prints_numbers_like_the_export() -> None:
    from types import SimpleNamespace

    from app.services.analysis.adapter import _text
    from app.services.exports.values import ExportValue

    field = SimpleNamespace(unit="months", allowed_units=())
    stored = ExportValue(raw={"value": "12.0"}, status="answered", value_num=12.0)
    plain = ExportValue(raw={"value": 12}, status="answered", value_num=12)
    flag = ExportValue(raw={"value": True}, status="answered", value_bool=True)
    label = ExportValue(raw={"value": "a"}, status="answered", value_text="a", value_label="A")
    assert _text(stored, field) == "12.0"  # the stored text, not str(12.0) of a re-parse
    assert _text(plain, field) == "12 months"  # the export's matrix cell
    assert _text(flag, field) == "Yes"
    assert _text(label, field) == "A"


@pytest.mark.parametrize(
    ("num", "sent"),
    [
        (2**53 - 1, 2**53 - 1),
        (-(2**53 - 1), -(2**53 - 1)),
        (2**53, "9007199254740992"),
        (12345678901234567890, "12345678901234567890"),
        (-12345678901234567890, "-12345678901234567890"),
        (0.00001, 0.00001),
        (1e300, 1e300),
    ],
)
def test_an_integer_a_json_number_cannot_hold_travels_as_its_digits(num, sent) -> None:
    from app.services.analysis.adapter import _scalar
    from app.services.exports.values import ExportValue

    got = _scalar(ExportValue(raw={"value": num}, status="answered", value_num=num))
    assert got == sent and type(got) is type(sent)


def test_a_stored_text_number_keeps_its_spelling() -> None:
    from app.services.analysis.adapter import _scalar
    from app.services.exports.values import ExportValue

    for text in ("1e-5", "-0", "0.50", "12345678901234567890"):
        got = _scalar(ExportValue(raw={"value": text}, status="answered", value_num=float(text)))
        assert got == text and type(got) is str


# --- the source guard: no numeric library and no arithmetic in the analysis modules --------

_BACKEND = Path(__file__).resolve().parents[2] / "app"
_APP = _BACKEND / "services"
GUARDED = (
    _APP / "analysis" / "dataset.py",
    _APP / "analysis" / "adapter.py",
    _APP / "analysis" / "roles.py",
    _APP / "analysis" / "evidence.py",
    _APP / "analysis" / "service.py",
    _APP / "exports" / "extraction" / "analysis_sheets.py",
    _BACKEND / "schemas" / "extraction_analysis.py",
)
BANNED_IMPORTS = {
    "statistics",
    "math",
    "cmath",
    "numpy",
    "scipy",
    "pandas",
    "decimal",
    "fractions",
    "builtins",
}
BANNED_OPS = (ast.Add, ast.Sub, ast.Mult, ast.Div, ast.FloorDiv, ast.Mod, ast.Pow, ast.MatMult)
# ``getattr``/``vars``/``globals``/``eval``/``exec``/``format`` would reach ``round``, ``sum``
# and friends by name, past the checks below; ``format`` is the builtin spelling of a spec.
BANNED_CALLS = {
    "sum",
    "round",
    "abs",
    "pow",
    "divmod",
    "float",
    "int",
    "min",
    "max",
    "mean",
    "getattr",
    "vars",
    "globals",
    "locals",
    "eval",
    "exec",
    "format",
    "__import__",
}
BANNED_NAMES = {"Decimal", "Fraction", "__builtins__"}
#: A format spec that rounds or reformats a number: a precision (``.2``), a grouping
#: separator or a numeric type code (``f``, ``d``, ``%``, ...). A width or alignment is fine.
_NUMERIC_SPEC = re.compile(r"\.\d|[,_]|[bcdeEfFgGnoxX%]$")
#: Named exceptions to the guard: ``(file name, line)`` -> why. Empty on purpose.
ALLOWED: dict[tuple[str, int], str] = {}


def _spec_text(spec: ast.expr | None) -> str:
    if not isinstance(spec, ast.JoinedStr):
        return ""
    return "".join(p.value for p in spec.values if isinstance(p, ast.Constant))


def _all_text_args(call: ast.Call) -> bool:
    args = [*call.args, *(k.value for k in call.keywords)]
    return all(isinstance(a, ast.Constant) and isinstance(a.value, str) for a in args)


def _violations(tree: ast.AST) -> list[tuple[int, str]]:
    found: list[tuple[int, str]] = []
    for node in ast.walk(tree):
        line = getattr(node, "lineno", 0)
        if isinstance(node, ast.Import):
            if {a.name.split(".")[0] for a in node.names} & BANNED_IMPORTS:
                found.append((line, "numeric import"))
        elif isinstance(node, ast.ImportFrom):
            if (node.module or "").split(".")[0] in BANNED_IMPORTS:
                found.append((line, "numeric import"))
            found += [(line, f"import {a.name}") for a in node.names if a.name in BANNED_NAMES]
        elif isinstance(node, ast.Name) and node.id in BANNED_NAMES:
            found.append((line, f"name {node.id}"))
        elif isinstance(node, ast.Attribute) and node.attr in BANNED_NAMES:
            found.append((line, f"attribute {node.attr}"))
        elif isinstance(node, ast.BinOp) and isinstance(node.op, BANNED_OPS):
            found.append((line, "arithmetic"))
        elif isinstance(node, ast.AugAssign):
            found.append((line, "augmented assignment"))
        elif isinstance(node, ast.UnaryOp) and isinstance(node.op, ast.USub):
            found.append((line, "negation"))
        elif isinstance(node, ast.FormattedValue) and _NUMERIC_SPEC.search(
            _spec_text(node.format_spec)
        ):
            found.append((line, "numeric f-string format spec"))
        elif isinstance(node, ast.Call):
            if isinstance(node.func, ast.Name) and node.func.id in BANNED_CALLS:
                found.append((line, f"call {node.func.id}"))
            elif (
                isinstance(node.func, ast.Attribute)
                and node.func.attr == "format"
                and not _all_text_args(node)
            ):
                # ``"...{role}...".format(role="lower")`` fills prose with text; any other
                # argument could carry a number through a template's format spec.
                found.append((line, "str.format with a non-text argument"))
    return found


@pytest.mark.parametrize("path", GUARDED, ids=lambda p: p.name)
def test_analysis_modules_import_no_numeric_library_and_do_no_arithmetic(path: Path) -> None:
    assert path.exists(), f"{path} is guarded but missing"
    bad = [
        f"{path.name}:{line} {what}"
        for line, what in _violations(ast.parse(path.read_text()))
        if (path.name, line) not in ALLOWED
    ]
    assert not bad, bad


@pytest.mark.parametrize(
    "source",
    [
        "from decimal import Decimal",
        "import decimal",
        "x = Decimal('1')",
        "from fractions import Fraction",
        "y = getattr(__builtins__, 'round')(a)",
        "z = getattr(row, name)",
        "s = f'{v:.2f}'",
        "s = f'{v:,d}'",
        "s = f'{v:{w}.1%}'",
        "s = '{:.2f}'.format(v)",
        "s = T.format(role=value)",
        "s = f'{v:.2}'",
        "s = format(v, '.2f')",
        "s = '%.2f' % v",
        "t = a + b",
        "t = -a",
        "t += 1",
        "t = round(a)",
    ],
)
def test_the_guard_catches_the_numeric_escapes(source: str) -> None:
    """The guard itself: each spelling of a computation or numeric format is a violation."""
    assert _violations(ast.parse(source))


@pytest.mark.parametrize(
    "source",
    [
        "s = f'{run_id}:{label!r}'",
        "s = f'{v:>10}'",
        "t = a | b",
        "s = T.format(role='lower')",
    ],
)
def test_the_guard_allows_plain_text_formatting(source: str) -> None:
    assert not _violations(ast.parse(source))


def test_the_guard_covers_every_analysis_module() -> None:
    """A module added under services/analysis must be listed, or this fails."""
    on_disk = {p for p in (_APP / "analysis").glob("*.py") if p.name != "__init__.py"}
    assert on_disk <= set(GUARDED), sorted(p.name for p in on_disk - set(GUARDED))
