"""
Tests for PostgreSQLEnumType and the ENUM mapping.

Verifies that:
1. PostgreSQLEnumType processes values correctly
2. All Python ENUMs are aligned with PostgreSQL
3. The POSTGRESQL_ENUM_VALUES mapping is complete
"""

from enum import Enum as PyEnum

import pytest

# Import all Python ENUMs for validation
from app.models.article import FileRole
from app.models.base import POSTGRESQL_ENUM_VALUES, PostgreSQLEnumType
from app.models.extraction import (
    ExtractionCardinality,
    ExtractionFieldType,
    ExtractionFramework,
    ExtractionRunStage,
    ExtractionRunStatus,
)
from app.models.project import ProjectMemberRole, ReviewType


class TestPostgreSQLEnumType:
    """Tests for the PostgreSQLEnumType TypeDecorator."""

    def test_create_with_valid_enum_name(self):
        """Verify creation with a valid enum name."""
        enum_type = PostgreSQLEnumType("extraction_run_status")
        assert enum_type.enum_name == "extraction_run_status"

    def test_create_with_invalid_enum_name_raises(self):
        """Verify that an invalid name raises an exception."""
        with pytest.raises(ValueError) as exc_info:
            PostgreSQLEnumType("invalid_enum_name")

        assert "is not registered" in str(exc_info.value)
        assert "invalid_enum_name" in str(exc_info.value)

    def test_process_bind_param_with_string(self):
        """Verifica processamento de string."""
        enum_type = PostgreSQLEnumType("extraction_run_status")

        result = enum_type.process_bind_param("pending", None)
        assert result == "pending"

    def test_process_bind_param_with_enum(self):
        """Verifica processamento de Enum Python."""
        enum_type = PostgreSQLEnumType("extraction_run_status")

        result = enum_type.process_bind_param(ExtractionRunStatus.PENDING, None)
        assert result == "pending"

    def test_process_bind_param_with_none(self):
        """Verify that None is preserved."""
        enum_type = PostgreSQLEnumType("extraction_run_status")

        result = enum_type.process_bind_param(None, None)
        assert result is None

    def test_process_result_value(self):
        """Verify that the database value is returned unmodified."""
        enum_type = PostgreSQLEnumType("extraction_run_status")

        result = enum_type.process_result_value("completed", None)
        assert result == "completed"

    def test_cache_ok_is_true(self):
        """Verify that caching is enabled."""
        enum_type = PostgreSQLEnumType("extraction_run_status")
        assert enum_type.cache_ok is True


class TestPostgreSQLEnumValuesMapping:
    """Tests for the POSTGRESQL_ENUM_VALUES mapping."""

    def test_all_enums_are_registered(self):
        """Verify that all expected ENUMs are registered."""
        expected_enums = {
            "review_type",
            "project_member_role",
            "file_role",
            "extraction_framework",
            "extraction_field_type",
            "extraction_cardinality",
            "extraction_run_stage",
            "extraction_run_status",
            "hitl_config_scope_kind",
            "consensus_rule",
            "template_kind",
            "extraction_proposal_source",
            "extraction_reviewer_decision",
            "extraction_consensus_mode",
        }

        actual_enums = set(POSTGRESQL_ENUM_VALUES.keys())

        assert expected_enums == actual_enums

    def test_each_enum_has_values(self):
        """Verify that each enum has at least one value."""
        for enum_name, values in POSTGRESQL_ENUM_VALUES.items():
            assert len(values) > 0, f"Enum '{enum_name}' has no values"
            assert all(isinstance(v, str) for v in values), (
                f"Enum '{enum_name}' has non-string values"
            )


class TestPythonEnumsMatchPostgreSQL:
    """Tests that verify alignment between Python and PostgreSQL ENUMs."""

    @pytest.mark.parametrize(
        "python_enum,postgres_enum_name",
        [
            (FileRole, "file_role"),
            (ReviewType, "review_type"),
            (ProjectMemberRole, "project_member_role"),
            (ExtractionFramework, "extraction_framework"),
            (ExtractionFieldType, "extraction_field_type"),
            (ExtractionCardinality, "extraction_cardinality"),
            (ExtractionRunStage, "extraction_run_stage"),
            (ExtractionRunStatus, "extraction_run_status"),
        ],
    )
    def test_python_enum_matches_postgresql(
        self, python_enum: type[PyEnum], postgres_enum_name: str
    ):
        """Verify that Python Enum values match PostgreSQL."""
        # Valores do Python
        python_values = {e.value for e in python_enum}

        # Valores do PostgreSQL
        postgres_values = set(POSTGRESQL_ENUM_VALUES[postgres_enum_name])

        # Verify that they are equal
        assert python_values == postgres_values, (
            f"Mismatch para {postgres_enum_name}:\n"
            f"  Python:     {sorted(python_values)}\n"
            f"  PostgreSQL: {sorted(postgres_values)}"
        )

    @pytest.mark.parametrize(
        "python_enum,postgres_enum_name",
        [
            (FileRole, "file_role"),
            (ReviewType, "review_type"),
            (ProjectMemberRole, "project_member_role"),
            (ExtractionFramework, "extraction_framework"),
            (ExtractionFieldType, "extraction_field_type"),
            (ExtractionCardinality, "extraction_cardinality"),
            (ExtractionRunStage, "extraction_run_stage"),
            (ExtractionRunStatus, "extraction_run_status"),
        ],
    )
    def test_python_enum_is_str_subclass(self, python_enum: type[PyEnum], postgres_enum_name: str):
        """Verify that all Python ENUMs inherit from str."""
        assert issubclass(python_enum, str), (
            f"{python_enum.__name__} ({postgres_enum_name}) must inherit from str "
            "for PostgreSQL compatibility"
        )


class TestEnumDefaults:
    """Tests for ENUM default values."""

    def test_extraction_run_status_default(self):
        """Verify the default value of ExtractionRunStatus."""
        assert ExtractionRunStatus.PENDING.value == "pending"

    def test_file_role_default(self):
        """Verify the default value of FileRole."""
        assert FileRole.MAIN.value == "MAIN"

    def test_project_member_role_default(self):
        """Verify the default value of ProjectMemberRole."""
        assert ProjectMemberRole.REVIEWER.value == "reviewer"

    def test_review_type_default(self):
        """Verify the default value of ReviewType."""
        assert ReviewType.INTERVENTIONAL.value == "interventional"


class TestEnumCreationFromString:
    """Tests for creating ENUMs from strings."""

    @pytest.mark.parametrize(
        "python_enum,valid_value",
        [
            (FileRole, "MAIN"),
            (ReviewType, "interventional"),
            (ProjectMemberRole, "reviewer"),
            (ExtractionFramework, "CHARMS"),
            (ExtractionFieldType, "text"),
            (ExtractionCardinality, "one"),
            (ExtractionRunStage, "extract"),
            (ExtractionRunStatus, "pending"),
        ],
    )
    def test_enum_from_valid_string(self, python_enum: type[PyEnum], valid_value: str):
        """Verify that an enum can be created from a valid string."""
        instance = python_enum(valid_value)
        assert instance.value == valid_value

    @pytest.mark.parametrize(
        "python_enum",
        [
            FileRole,
            ReviewType,
            ProjectMemberRole,
            ExtractionFramework,
            ExtractionFieldType,
            ExtractionCardinality,
            ExtractionRunStage,
            ExtractionRunStatus,
        ],
    )
    def test_enum_from_invalid_string_raises(self, python_enum: type[PyEnum]):
        """Verify that an invalid string raises ValueError."""
        with pytest.raises(ValueError):
            python_enum("totally_invalid_value_12345")

    def test_schema_framework_literal_mirrors_the_orm_enum(self):
        """``app.schemas.extraction.Framework`` is the schema layer's hand copy
        of ``ExtractionFramework`` (schemas must not import models). A new
        framework added to one side but not the other would 422 every
        export of a template using it."""
        from typing import get_args

        from app.schemas.extraction import Framework

        assert set(get_args(Framework)) == {e.value for e in ExtractionFramework}
