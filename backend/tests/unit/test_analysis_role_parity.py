"""One role vocabulary: Python Literal, model CHECK and migration literal."""

from __future__ import annotations

import re

from sqlalchemy import CheckConstraint

from app.models.extraction import ExtractionField
from app.schemas.analysis_roles import ANALYSIS_ROLES, MEASURE_MAX_LENGTH
from tests.integration.helpers.migrations import migration_source

_QUOTED = re.compile(r"'(\w+)'")


def _check(name: str) -> str:
    for constraint in ExtractionField.__table__.constraints:
        if isinstance(constraint, CheckConstraint) and str(constraint.name).endswith(name):
            return str(constraint.sqltext)
    raise AssertionError(f"no CHECK named {name}")


def test_model_check_lists_exactly_the_roles() -> None:
    assert set(_QUOTED.findall(_check("analysis_role_enum"))) == set(ANALYSIS_ROLES)


def test_migration_literal_lists_exactly_the_roles() -> None:
    source = migration_source("0101_analysis_roles.py")
    block = source[source.index("_ROLES = (") : source.index(")\n", source.index("_ROLES = ("))]
    assert set(re.findall(r'"(\w+)"', block)) == set(ANALYSIS_ROLES)


def test_measure_bound_is_shared_by_model_and_migration() -> None:
    assert f"BETWEEN 1 AND {MEASURE_MAX_LENGTH}" in _check("measure_len")
    assert f"BETWEEN 1 AND {MEASURE_MAX_LENGTH}" in migration_source("0101_analysis_roles.py")
