"""Create ``screening_term_runs`` and ``screening_terms``.

A run is one person's request for AI-suggested key terms: the engine and prompt it ran with,
its candidates and how it ended. A person has at most one open run in a project
(``uq_screening_term_runs_open``) and one run per request (``uq_screening_term_runs_request``).

``screening_terms`` holds one row for each thing a person did with a key term: added,
removed or restored it, hid or showed a word for themselves, used or dismissed a candidate.
It is append-only: the 0081 trigger refuses UPDATE and DELETE for every role but the owner.
Foreign-key actions run as the owner, so a project delete cascades, and deleting a person or
a record leaves the rows without their name or their record.

Only the API reads and writes both tables: RLS is on with no policy, and ``anon`` and
``authenticated`` have no privilege. A row says who marked which word beside which record,
which a colleague may not see before both have answered.

The migration only adds the two tables. The new foreign keys lock ``projects``, ``profiles``
and ``screening_assignments`` against writes (SHARE ROW EXCLUSIVE) until the commit. A lock
it cannot get in 10 seconds fails the upgrade.

The downgrade drops both tables and loses every term and run: once people have added terms,
roll forward.

Revision ID: 0120_screening_terms
Revises: 0116_search_strategy_versions
Create Date: 2026-12-27
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0120_screening_terms"
down_revision = "0116_search_strategy_versions"
branch_labels = None
depends_on = None

_RUNS = "screening_term_runs"
_TERMS = "screening_terms"

_NO_WORD = (
    "term IS NULL AND term_key IS NULL AND criterion_id IS NULL "
    "AND criterion_text IS NULL AND side IS NULL AND element IS NULL"
)
_SHAPE = (
    "CASE "
    "WHEN kind IN ('added', 'restored') THEN term_id IS NOT NULL AND term IS NOT NULL "
    "AND term_key IS NOT NULL AND run_id IS NULL AND candidate IS NULL "
    "WHEN kind = 'used' THEN term_id IS NOT NULL AND term IS NOT NULL "
    "AND term_key IS NOT NULL AND run_id IS NOT NULL AND candidate IS NOT NULL "
    "WHEN kind = 'removed' THEN term_id IS NOT NULL AND run_id IS NULL AND candidate IS NULL "
    f"AND {_NO_WORD} "
    "WHEN kind IN ('hidden', 'shown') THEN term_id IS NULL AND term IS NOT NULL "
    "AND term_key IS NOT NULL AND run_id IS NULL AND candidate IS NULL "
    "WHEN kind IN ('dismissed', 'undismissed') THEN term_id IS NULL AND run_id IS NOT NULL "
    f"AND candidate IS NOT NULL AND {_NO_WORD} "
    "ELSE true END"
)
_TARGET = (
    "(criterion_id IS NULL OR element IS NULL) "
    "AND (criterion_id IS NULL) = (side IS NULL) "
    "AND (criterion_text IS NULL) = (criterion_id IS NULL AND element IS NULL)"
)


def _id() -> sa.Column:
    return sa.Column(
        "id", PG_UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")
    )


def _link(
    table: str, column: str, target: str, ondelete: str, *, nullable: bool = True
) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{table}_{column}_fkey"),
        nullable=nullable,
    )


def _created_at() -> sa.Column:
    # clock_timestamp(), not now(): the newest row is the latest INSERT.
    return sa.Column(
        "created_at",
        sa.DateTime(timezone=True),
        server_default=sa.func.clock_timestamp(),
        nullable=False,
    )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        _RUNS,
        _id(),
        _link(_RUNS, "project_id", "projects", "CASCADE", nullable=False),
        _link(_RUNS, "created_by", "profiles", "SET NULL"),
        sa.Column("request_id", PG_UUID(as_uuid=True), nullable=False),
        sa.Column("criteria_hash", sa.Text(), nullable=False),
        sa.Column("engine", JSONB(), nullable=False),
        sa.Column("prompt", JSONB(), nullable=False),
        _created_at(),
        sa.Column("deadline", sa.DateTime(timezone=True), nullable=False),
        sa.Column("claimed_at", sa.DateTime(timezone=True)),
        sa.Column("finished_at", sa.DateTime(timezone=True)),
        sa.Column("outcome", sa.Text()),
        sa.Column("error_code", sa.Text()),
        sa.Column("candidates", JSONB(), nullable=False, server_default=sa.text("'[]'")),
        sa.Column("generation_snapshot", JSONB()),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("outcome IN ('done', 'nothing', 'failed')", name="outcome"),
        sa.CheckConstraint("(finished_at IS NULL) = (outcome IS NULL)", name="finished_shape"),
        sa.CheckConstraint(
            "(error_code IS NOT NULL) = (outcome IS NOT DISTINCT FROM 'failed')",
            name="error_shape",
        ),
        # CASE: jsonb_array_length raises on anything but an array.
        sa.CheckConstraint(
            "CASE WHEN jsonb_typeof(candidates) = 'array' "
            "THEN jsonb_array_length(candidates) <= 15 ELSE false END",
            name="candidates",
        ),
        # A deleted account leaves NULL, and two NULLs are not equal: neither key refuses it.
        sa.UniqueConstraint(
            "project_id", "created_by", "request_id", name="uq_screening_term_runs_request"
        ),
        schema="public",
    )
    op.create_index(
        "uq_screening_term_runs_open",
        _RUNS,
        ["project_id", "created_by"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("finished_at IS NULL"),
    )
    op.create_index(f"ix_{_RUNS}_created_by", _RUNS, ["created_by"], schema="public")

    op.create_table(
        _TERMS,
        _id(),
        _link(_TERMS, "project_id", "projects", "CASCADE", nullable=False),
        _link(_TERMS, "person_id", "profiles", "SET NULL"),
        sa.Column("kind", sa.Text(), nullable=False),
        sa.Column("term_id", PG_UUID(as_uuid=True)),
        sa.Column("term", sa.Text()),
        sa.Column("term_key", sa.Text()),
        sa.Column("criterion_id", sa.Text()),
        sa.Column("criterion_text", sa.Text()),
        sa.Column("side", sa.Text()),
        sa.Column("element", sa.Text()),
        _link(_TERMS, "assignment_id", "screening_assignments", "SET NULL"),
        _link(_TERMS, "run_id", _RUNS, "CASCADE"),
        sa.Column("candidate", sa.SmallInteger()),
        _created_at(),
        sa.CheckConstraint(
            "kind IN ('added', 'restored', 'used', 'removed', 'hidden', 'shown', "
            "'dismissed', 'undismissed')",
            name="kind",
        ),
        sa.CheckConstraint(_SHAPE, name="shape"),
        sa.CheckConstraint(_TARGET, name="target"),
        sa.CheckConstraint("side IN ('include', 'exclude')", name="side"),
        sa.CheckConstraint("char_length(term) BETWEEN 2 AND 80", name="term"),
        sa.CheckConstraint("candidate BETWEEN 0 AND 14", name="candidate"),
        schema="public",
    )
    op.create_index(
        f"ix_{_TERMS}_project_created", _TERMS, ["project_id", "created_at"], schema="public"
    )
    for column in ("person_id", "assignment_id", "run_id"):
        op.create_index(f"ix_{_TERMS}_{column}", _TERMS, [column], schema="public")
    op.execute(
        "CREATE TRIGGER refuse_append_only_change BEFORE UPDATE OR DELETE "
        f"ON public.{_TERMS} FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_append_only_change();"
    )

    for table in (_RUNS, _TERMS):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f"REVOKE ALL ON public.{table} FROM anon, authenticated;")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.drop_table(_TERMS, schema="public")
    op.drop_table(_RUNS, schema="public")
