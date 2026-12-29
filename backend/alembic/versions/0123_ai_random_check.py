"""The random check of the AI match: its start and result, and the records it drew in their order.

``screening_ai_checks`` holds one row for each check of a project, numbered: what the AI was asked
(``identity``), how many people each record needed, how many records were drawn, how it ended and
the figures of that end. A project has at most one open check. Its trigger lets a row change
twice: when the check ends and, once it has finished, when its result is accepted.
``screening_ai_check_records`` holds the drawn records with their place, all stored in the
transaction of the start, so the draw can be repeated from the rows. A row changes once, when the
check ends. Both triggers hold for the owner too, since the backend writes as one, and let a
delete through only when the project or the assignment went first. Both tables are backend-only:
RLS on, ``deny_all``, no privilege for ``anon`` or ``authenticated``: a drawn record names the
reading the AI made of it.

``suggestion_id`` is NO ACTION, deferred: an article delete takes the reading and the drawn record
in an order of its own.

No row that is there is read or changed. A lock the upgrade cannot get in 10 seconds fails it.

The downgrade is for local use; production goes forward. It loses every check.

Revision ID: 0123_ai_random_check
Revises: 0122_screening_ai_first
Create Date: 2026-12-29
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0123_ai_random_check"
down_revision = "0122_screening_ai_first"
branch_labels = None
depends_on = None

_CHECKS = "screening_ai_checks"
_RECORDS = "screening_ai_check_records"
_FUNCTIONS = ("refuse_screening_ai_check_change", "refuse_ai_check_record_change")

# A copy of ``app.models.screening_ai``: a migration never imports app code.
_RESULT = (
    "(ended_how IS NULL AND num_nonnulls(answered, kept, left_review, dropped, placed_before, "
    "seen_before) = 0) "
    "OR (ended_how IS NOT NULL AND num_nulls(answered, kept, left_review) = 0 "
    "AND 0 <= kept AND kept <= answered AND left_review >= 0 AND ("
    "(ended_how = 'given_up' AND num_nonnulls(dropped, placed_before, seen_before) = 0) "
    "OR (num_nulls(dropped, placed_before, seen_before) = 0 "
    "AND dropped BETWEEN 0 AND kept AND placed_before BETWEEN 0 AND answered "
    "AND seen_before BETWEEN 0 AND answered "
    "AND ((ended_how = 'finished' AND kept = 10) OR (ended_how = 'too_few' AND kept < 10)))))"
)


def _id() -> sa.Column:
    return sa.Column(
        "id", PG_UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")
    )


def _link(
    table: str, column: str, target: str, ondelete: str, *, nullable: bool = False
) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{table}_{column}_fkey"),
        nullable=nullable,
    )


def _create_checks() -> None:
    op.create_table(
        _CHECKS,
        _id(),
        _link(_CHECKS, "project_id", "projects", "CASCADE"),
        sa.Column("phase", sa.Text(), nullable=False, server_default="title_abstract"),
        sa.Column("number", sa.Integer(), nullable=False),
        sa.Column("identity", sa.Text(), nullable=False),
        sa.Column("needed", sa.SmallInteger(), nullable=False),
        sa.Column("drawn", sa.Integer(), nullable=False),
        _link(_CHECKS, "started_by", "profiles", "RESTRICT"),
        # clock_timestamp(), not now(): the time of the INSERT, not of the transaction's start.
        sa.Column(
            "started_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.clock_timestamp(),
        ),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
        _link(_CHECKS, "ended_by", "profiles", "RESTRICT", nullable=True),
        sa.Column("ended_how", sa.Text()),
        sa.Column("answered", sa.Integer()),
        sa.Column("kept", sa.Integer()),
        sa.Column("left_review", sa.Integer()),
        sa.Column("dropped", sa.Integer()),
        sa.Column("placed_before", sa.Integer()),
        sa.Column("seen_before", sa.Integer()),
        _link(_CHECKS, "accepted_by", "profiles", "RESTRICT", nullable=True),
        sa.Column("accepted_at", sa.DateTime(timezone=True)),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("phase = 'title_abstract'", name="phase"),
        sa.CheckConstraint("number > 0", name="number"),
        sa.CheckConstraint("needed IN (1, 2)", name="needed"),
        sa.CheckConstraint("drawn > 0", name="drawn"),
        sa.CheckConstraint("ended_how IN ('finished', 'given_up', 'too_few')", name="ended_how"),
        sa.CheckConstraint(
            "(ended_at IS NULL) = (ended_how IS NULL) AND (ended_at IS NULL) = (ended_by IS NULL)",
            name="ended_together",
        ),
        sa.CheckConstraint(_RESULT, name="result"),
        sa.CheckConstraint(
            "(accepted_at IS NULL) = (accepted_by IS NULL) "
            "AND (accepted_at IS NULL OR ended_how IS NOT DISTINCT FROM 'finished')",
            name="accepted",
        ),
        sa.UniqueConstraint("project_id", "number", name=f"uq_{_CHECKS}_number"),
        schema="public",
    )
    op.create_index(
        f"uq_{_CHECKS}_open",
        _CHECKS,
        ["project_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("ended_at IS NULL"),
    )
    for column in ("started_by", "ended_by", "accepted_by"):
        op.create_index(f"ix_{_CHECKS}_{column}", _CHECKS, [column], schema="public")


def _create_records() -> None:
    op.create_table(
        _RECORDS,
        _id(),
        _link(_RECORDS, "check_id", _CHECKS, "CASCADE"),
        sa.Column("position", sa.Integer(), nullable=False),
        _link(_RECORDS, "assignment_id", "screening_assignments", "CASCADE"),
        sa.Column(
            "suggestion_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.screening_ai_suggestions.id",
                name=f"fk_{_RECORDS}_suggestion_id",
                deferrable=True,
                initially="DEFERRED",
            ),
        ),
        sa.Column("person_outcome", sa.Text()),
        sa.Column("would_drop", sa.Boolean()),
        sa.CheckConstraint("position > 0", name="position"),
        sa.CheckConstraint(
            "person_outcome IN ('include', 'exclude', 'maybe')", name="person_outcome"
        ),
        sa.CheckConstraint("(person_outcome IS NULL) = (would_drop IS NULL)", name="judged"),
        sa.UniqueConstraint("check_id", "position", name=f"uq_{_RECORDS}_position"),
        sa.UniqueConstraint("check_id", "assignment_id", name=f"uq_{_RECORDS}_assignment"),
        schema="public",
    )
    for column in ("assignment_id", "suggestion_id"):
        op.create_index(f"ix_{_RECORDS}_{column}", _RECORDS, [column], schema="public")


def _create_triggers() -> None:
    op.execute(
        """
        CREATE FUNCTION public.refuse_screening_ai_check_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        DECLARE
          ending CONSTANT text[] := ARRAY['ended_at', 'ended_by', 'ended_how', 'answered', 'kept',
            'left_review', 'dropped', 'placed_before', 'seen_before'];
          accepting CONSTANT text[] := ARRAY['accepted_by', 'accepted_at'];
        BEGIN
          -- A project delete removes the parent first, then cascades here (0043).
          IF TG_OP = 'DELETE' AND NOT EXISTS (
               SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
            RETURN OLD;
          END IF;
          IF TG_OP = 'UPDATE' AND OLD.ended_at IS NULL
             AND to_jsonb(NEW) - ending = to_jsonb(OLD) - ending THEN
            RETURN NEW;
          END IF;
          IF TG_OP = 'UPDATE' AND OLD.ended_at IS NOT NULL AND OLD.accepted_at IS NULL
             AND to_jsonb(NEW) - accepting = to_jsonb(OLD) - accepting THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION
            'screening_ai_checks: a check changes only when it ends and when it is accepted'
            USING ERRCODE = '42501';
        END $$;
        """
    )
    op.execute(
        """
        CREATE FUNCTION public.refuse_ai_check_record_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          IF TG_OP = 'DELETE' AND (
               NOT EXISTS (SELECT 1 FROM public.screening_ai_checks WHERE id = OLD.check_id)
               OR NOT EXISTS (
                 SELECT 1 FROM public.screening_assignments WHERE id = OLD.assignment_id)) THEN
            RETURN OLD;
          END IF;
          IF TG_OP = 'UPDATE' AND OLD.person_outcome IS NULL
             AND to_jsonb(NEW) - 'person_outcome' - 'would_drop'
               = to_jsonb(OLD) - 'person_outcome' - 'would_drop' THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION
            'screening_ai_check_records: a drawn record changes only when its check ends'
            USING ERRCODE = '42501';
        END $$;
        """
    )
    for table, function in zip((_CHECKS, _RECORDS), _FUNCTIONS, strict=True):
        for role in ("PUBLIC", "anon", "authenticated"):
            op.execute(f"REVOKE EXECUTE ON FUNCTION public.{function}() FROM {role};")
        op.execute(
            f"CREATE TRIGGER {function} BEFORE UPDATE OR DELETE ON public.{table} "
            f"FOR EACH ROW EXECUTE FUNCTION public.{function}();"
        )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    _create_checks()
    _create_records()
    _create_triggers()
    for table in (_CHECKS, _RECORDS):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f'CREATE POLICY "deny_all" ON public.{table} FOR ALL USING (false);')
        op.execute(f"REVOKE ALL ON public.{table} FROM anon, authenticated;")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    for table in (_RECORDS, _CHECKS):
        op.drop_table(table, schema="public")
    for function in _FUNCTIONS:
        op.execute(f"DROP FUNCTION IF EXISTS public.{function}();")
