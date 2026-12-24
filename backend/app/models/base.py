"""
SQLAlchemy Base Model.

Defines the base class for all ORM models.
Includes common mixins such as timestamps and UUID primary keys.
Includes PostgreSQLEnumType for correct mapping of PostgreSQL ENUMs.
"""

from datetime import datetime
from enum import Enum as PyEnum
from typing import Any
from uuid import UUID, uuid4

from sqlalchemy import DateTime, MetaData, String, TypeDecorator, func
from sqlalchemy.dialects.postgresql import ENUM as PG_ENUM
from sqlalchemy.dialects.postgresql import UUID as PG_UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, declared_attr, mapped_column

# =============================================================================
# POSTGRESQL ENUM MAPPING
# =============================================================================
# Source of truth: supabase/migrations/0002_enums.sql
# Each key is the name of the ENUM type in PostgreSQL,
# and the value is the list of allowed values.
# =============================================================================

POSTGRESQL_ENUM_VALUES: dict[str, list[str]] = {
    # Project enums
    "review_type": [
        "interventional",
        "predictive_model",
        "diagnostic",
        "prognostic",
        "qualitative",
        "other",
        "scoping",
    ],
    "project_member_role": ["manager", "reviewer", "viewer", "consensus"],
    # File enums
    "file_role": ["MAIN", "SUPPLEMENT", "PROTOCOL", "DATASET", "APPENDIX", "FIGURE", "OTHER"],
    # Extraction enums
    "extraction_framework": ["CHARMS", "PICOS", "CUSTOM"],
    "extraction_field_type": ["text", "number", "date", "select", "multiselect", "boolean"],
    "extraction_cardinality": ["one", "many"],
    "extraction_run_stage": [
        "pending",
        "extract",
        "consensus",
        "finalized",
        "cancelled",
    ],
    "extraction_run_status": ["pending", "running", "completed", "failed"],
    # Extraction versioning + HITL config enums
    "hitl_config_scope_kind": ["project", "template"],
    "consensus_rule": ["unanimous", "majority", "arbitrator"],
    "template_kind": ["extraction", "quality_assessment"],
    "extraction_proposal_source": ["ai", "human", "system"],
    "extraction_reviewer_decision": ["accept_proposal", "reject", "edit"],
    "extraction_consensus_mode": ["select_existing", "manual_override"],
}


class PostgreSQLEnumType(TypeDecorator[str]):
    """
    TypeDecorator that forces correct use of the native PostgreSQL ENUM type.

    This TypeDecorator solves the ::VARCHAR casting problem that occurs
    with asyncpg + SQLAlchemy when a Python Enum is used directly.

    Usage:
        # In the model
        status: Mapped[str] = mapped_column(
            PostgreSQLEnumType("extraction_run_status"),
            default="pending",
            nullable=False,
        )

    How it works:
        - On PostgreSQL: uses the native ENUM type (no ::VARCHAR)
        - On other dialects: falls back to String
        - Accepts both a string and a Python Enum as the value

    Args:
        enum_name: Name of the ENUM type in PostgreSQL (must exist in POSTGRESQL_ENUM_VALUES)

    Raises:
        ValueError: If enum_name is not registered in POSTGRESQL_ENUM_VALUES
    """

    impl = String
    cache_ok = True

    def __init__(self, enum_name: str, *args: Any, **kwargs: Any):
        super().__init__(*args, **kwargs)
        self.enum_name = enum_name

        # Look up the values in the mapping
        enum_values = POSTGRESQL_ENUM_VALUES.get(enum_name)
        if enum_values is None:
            raise ValueError(
                f"ENUM '{enum_name}' is not registered in POSTGRESQL_ENUM_VALUES. "
                f"Available values: {list(POSTGRESQL_ENUM_VALUES.keys())}"
            )

        # Create the native PostgreSQL ENUM type
        self._enum_type = PG_ENUM(
            *enum_values,
            name=enum_name,
            create_type=False,  # Type already created via Supabase migrations
            native_enum=True,
        )

    def load_dialect_impl(self, dialect: Any) -> Any:
        """Return the appropriate type for the dialect."""
        if dialect.name == "postgresql":
            return self._enum_type
        # Fallback for other databases (e.g. SQLite in tests)
        return dialect.type_descriptor(String())

    def process_bind_param(self, value: Any, _dialect: Any) -> str | None:
        """Process the value before sending it to the database."""
        if value is None:
            return None
        if isinstance(value, PyEnum):
            return str(value.value)
        return str(value)

    def process_result_value(self, value: Any, _dialect: Any) -> str | None:
        """Process the value received from the database."""
        if value is None:
            return None
        return str(value)


_naming_convention: dict[str, str] = {
    # Use PostgreSQL's default naming scheme for FK/PK/UQ so that autogenerate
    # comparisons against the existing database (which uses PG defaults) produce
    # a clean diff.  New constraints created via Alembic will follow the same
    # convention, keeping names consistent across the schema.
    "ix": "ix_%(column_0_label)s",
    "uq": "%(table_name)s_%(column_0_name)s_key",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "fk": "%(table_name)s_%(column_0_name)s_fkey",
    "pk": "%(table_name)s_pkey",
}


class Base(DeclarativeBase):
    """
    Base class for SQLAlchemy models.

    Configuration:
    - Naming convention for constraints (deterministic names for Alembic)
    - Default schema: public
    - Native type annotations
    """

    metadata = MetaData(naming_convention=_naming_convention)

    # Default schema for all application tables. The union covers both
    # forms accepted by SQLAlchemy: a bare options dict, or a tuple of
    # SchemaItems (Index / Constraint / FK) terminated by an options dict.
    __table_args__: dict[str, Any] | tuple[Any, ...] = {
        "schema": "public",
    }

    @declared_attr.directive
    def __tablename__(cls) -> str:
        """Generate the table name from the class name."""
        # CamelCase -> snake_case
        name = cls.__name__
        return "".join(f"_{c.lower()}" if c.isupper() else c for c in name).lstrip("_")


class TimestampMixin:
    """
    Mixin for timestamp fields.

    Adds created_at and updated_at automatically.
    """

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        nullable=False,
    )

    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        onupdate=func.now(),
        nullable=False,
    )


class UUIDMixin:
    """
    Mixin for a UUID primary key.

    Generates the UUID automatically.
    """

    id: Mapped[UUID] = mapped_column(
        PG_UUID(as_uuid=True),
        primary_key=True,
        default=uuid4,
    )


class BaseModel(Base, UUIDMixin, TimestampMixin):
    """
    Base model with UUID and timestamps.

    Use for tables that need id, created_at and updated_at.
    """

    __abstract__ = True
