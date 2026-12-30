"""AI only: what the AI decided in title/abstract, and the choice that lets it.

``screening_ai_decisions`` holds one row for each record the AI excluded or kept on the strength of
an accepted check, with the reading it used and, for an exclusion, the criterion and its quote. A
decision is taken back with a further row that names it (``withdraws_id``) and the person who did,
as in ``screening_decisions``; no row is changed or deleted, by the owner neither, unless its record
or its check went first. An include opens the full-text assignment with the function of 0114.
Backend-only: RLS on, ``deny_all``, no privilege for ``anon`` or ``authenticated``.

``screening_ai_check_records`` tells when the AI was done with a drawn record (``handled_at``) and,
where a person must answer it, why (``left_because``). ``screening_ai_checks`` tells when and why an
accepted check stopped deciding. Each is filled once, by the triggers of 0123 written anew.
``screening_policies.decides`` also takes ``ai_only``, in title/abstract with the AI match alone.

No stored row changes. A lock the upgrade cannot get in 10 seconds fails it.

The downgrade is for local use; production goes forward. It loses the decisions of the AI, so their
records wait for a person again, and a choice of ``ai_only`` becomes one person with the AI match.

Revision ID: 0124_ai_only
Revises: 0123_ai_random_check
Create Date: 2026-12-29
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0124_ai_only"
down_revision = "0123_ai_random_check"
branch_labels = None
depends_on = None

_DECISIONS = "screening_ai_decisions"
_CHECKS = "screening_ai_checks"
_RECORDS = "screening_ai_check_records"
_POLICIES = "screening_policies"
_REFUSE = "refuse_screening_ai_decision_change"

_ENDING = (
    "ARRAY['ended_at', 'ended_by', 'ended_how', 'answered', 'kept', 'left_review', 'dropped', "
    "'placed_before', 'seen_before']"
)


def _check_function(steps: str, message: str) -> str:
    """The function of 0123 that guards a check, with the changes it lets through."""
    return f"""
        CREATE OR REPLACE FUNCTION public.refuse_screening_ai_check_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        DECLARE
          ending CONSTANT text[] := {_ENDING};
          accepting CONSTANT text[] := ARRAY['accepted_by', 'accepted_at'];
          stopping CONSTANT text[] := ARRAY['stopped_at', 'stopped_why'];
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
          {steps}
          RAISE EXCEPTION 'screening_ai_checks: {message}' USING ERRCODE = '42501';
        END $$;
    """


def _record_function(steps: str, message: str) -> str:
    """The function of 0123 that guards a drawn record, with the changes it lets through."""
    return f"""
        CREATE OR REPLACE FUNCTION public.refuse_ai_check_record_change() RETURNS trigger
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
          {steps}
          RAISE EXCEPTION 'screening_ai_check_records: {message}' USING ERRCODE = '42501';
        END $$;
    """


_STOPPING = """
          IF TG_OP = 'UPDATE' AND OLD.accepted_at IS NOT NULL
             AND OLD.stopped_at IS NULL AND NEW.stopped_at IS NOT NULL
             AND to_jsonb(NEW) - stopping = to_jsonb(OLD) - stopping THEN
            RETURN NEW;
          END IF;
"""
_HANDLING = """
          IF TG_OP = 'UPDATE' AND OLD.handled_at IS NULL AND NEW.handled_at IS NOT NULL
             AND to_jsonb(NEW) - 'handled_at' - 'left_because'
               = to_jsonb(OLD) - 'handled_at' - 'left_because' THEN
            RETURN NEW;
          END IF;
"""


def _link(column: str, target: str, ondelete: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{_DECISIONS}_{column}_fkey"),
        nullable=nullable,
    )


def _create_decisions() -> None:
    op.create_table(
        _DECISIONS,
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        _link("check_id", _CHECKS, "CASCADE"),
        _link("assignment_id", "screening_assignments", "CASCADE"),
        sa.Column(
            "suggestion_id",
            PG_UUID(as_uuid=True),
            sa.ForeignKey(
                "public.screening_ai_suggestions.id",
                name=f"fk_{_DECISIONS}_suggestion_id",
                deferrable=True,
                initially="DEFERRED",
            ),
            nullable=False,
        ),
        sa.Column("decision", sa.Text(), nullable=False),
        sa.Column("criterion", sa.Text()),
        sa.Column("quote", sa.Text()),
        sa.Column("withdraws_id", PG_UUID(as_uuid=True)),
        _link("withdrawn_by", "profiles", "RESTRICT", nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.func.clock_timestamp(),
        ),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("decision IN ('include', 'exclude', 'withdrawn')", name="decision"),
        sa.CheckConstraint(
            "(decision = 'exclude') = (criterion IS NOT NULL) "
            "AND (decision = 'exclude') = (quote IS NOT NULL)",
            name="exclude_has_grounds",
        ),
        sa.CheckConstraint(
            "(decision = 'withdrawn') = (withdraws_id IS NOT NULL) "
            "AND (decision = 'withdrawn') = (withdrawn_by IS NOT NULL)",
            name="withdrawn_names_one",
        ),
        sa.UniqueConstraint("assignment_id", "check_id", "id", name=f"uq_{_DECISIONS}_place"),
        sa.ForeignKeyConstraint(
            ["assignment_id", "check_id", "withdraws_id"],
            [f"public.{_DECISIONS}.{column}" for column in ("assignment_id", "check_id", "id")],
            name=f"fk_{_DECISIONS}_withdraws_match",
        ),
        schema="public",
    )
    op.create_index(
        f"uq_{_DECISIONS}_check_record",
        _DECISIONS,
        ["check_id", "assignment_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("decision <> 'withdrawn'"),
    )
    op.create_index(
        f"uq_{_DECISIONS}_withdraws",
        _DECISIONS,
        ["withdraws_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("withdraws_id IS NOT NULL"),
    )
    op.create_index(
        f"ix_{_DECISIONS}_withdrawn_by",
        _DECISIONS,
        ["withdrawn_by"],
        schema="public",
        postgresql_where=sa.text("withdrawn_by IS NOT NULL"),
    )
    for column in ("check_id", "suggestion_id"):
        op.create_index(f"ix_{_DECISIONS}_{column}", _DECISIONS, [column], schema="public")
    op.execute(
        f"""
        CREATE FUNCTION public.{_REFUSE}() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          IF TG_OP = 'DELETE' AND (
               NOT EXISTS (SELECT 1 FROM public.screening_ai_checks WHERE id = OLD.check_id)
               OR NOT EXISTS (
                 SELECT 1 FROM public.screening_assignments WHERE id = OLD.assignment_id)) THEN
            RETURN OLD;
          END IF;
          RAISE EXCEPTION
            'screening_ai_decisions: a decision of the AI is taken back with a further row'
            USING ERRCODE = '42501';
        END $$;
        """
    )
    op.execute(f"REVOKE ALL ON FUNCTION public.{_REFUSE}() FROM PUBLIC, anon, authenticated;")
    op.execute(
        f"CREATE TRIGGER {_REFUSE} BEFORE UPDATE OR DELETE ON public.{_DECISIONS} "
        f"FOR EACH ROW EXECUTE FUNCTION public.{_REFUSE}();"
    )
    op.execute(
        f"CREATE TRIGGER trg_{_DECISIONS}_enter_full_text AFTER INSERT ON public.{_DECISIONS} "
        "FOR EACH ROW WHEN (NEW.decision = 'include') EXECUTE FUNCTION public.enter_full_text()"
    )
    op.execute(f"ALTER TABLE public.{_DECISIONS} ENABLE ROW LEVEL SECURITY;")
    op.execute(f'CREATE POLICY "deny_all" ON public.{_DECISIONS} FOR ALL USING (false);')
    op.execute(f"REVOKE ALL ON public.{_DECISIONS} FROM anon, authenticated;")


def _add_columns() -> None:
    for column in (
        sa.Column("stopped_at", sa.DateTime(timezone=True)),
        sa.Column("stopped_why", sa.Text()),
    ):
        op.add_column(_CHECKS, column, schema="public")
    op.create_check_constraint(
        "stopped",
        _CHECKS,
        "(stopped_at IS NULL) = (stopped_why IS NULL) "
        "AND (stopped_at IS NULL OR accepted_at IS NOT NULL)",
        schema="public",
    )
    op.create_check_constraint(
        "stopped_why", _CHECKS, "stopped_why IN ('choice', 'taken_back')", schema="public"
    )
    for column in (
        sa.Column("handled_at", sa.DateTime(timezone=True)),
        sa.Column("left_because", sa.Text()),
    ):
        op.add_column(_RECORDS, column, schema="public")
    op.create_check_constraint(
        "left_because",
        _RECORDS,
        "left_because IN ('rule', 'answered', 'seen', 'text', 'selected', 'duplicate', 'work', "
        "'gone', 'decided')",
        schema="public",
    )
    op.create_check_constraint(
        "left_is_handled",
        _RECORDS,
        "left_because IS NULL OR handled_at IS NOT NULL",
        schema="public",
    )
    op.execute(
        _check_function(
            _STOPPING, "a check changes only when it ends, when it is accepted and when it stops"
        )
    )
    op.execute(
        _record_function(
            _HANDLING, "a drawn record changes only when its check ends and when the AI is done"
        )
    )


def _replace_decides(rule: str) -> None:
    op.execute(f"ALTER TABLE public.{_POLICIES} DROP CONSTRAINT ck_{_POLICIES}_decides")
    op.create_check_constraint("decides", _POLICIES, rule, schema="public")


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    _replace_decides("decides IN ('one_person', 'two_people', 'ai_only', 'none')")
    op.create_check_constraint(
        "ai_only",
        _POLICIES,
        "decides <> 'ai_only' OR (phase = 'title_abstract' AND ai_match)",
        schema="public",
    )
    _add_columns()
    _create_decisions()


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.drop_table(_DECISIONS, schema="public")
    op.execute(f"DROP FUNCTION public.{_REFUSE}();")
    op.execute(
        _check_function("", "a check changes only when it ends and when it is accepted").replace(
            "          stopping CONSTANT text[] := ARRAY['stopped_at', 'stopped_why'];\n", ""
        )
    )
    op.execute(_record_function("", "a drawn record changes only when its check ends"))
    # A dropped column takes the CHECKs that name it along.
    for table, columns in (
        (_CHECKS, ("stopped_at", "stopped_why")),
        (_RECORDS, ("handled_at", "left_because")),
    ):
        for column in columns:
            op.drop_column(table, column, schema="public")
    op.execute(f"ALTER TABLE public.{_POLICIES} DROP CONSTRAINT ck_{_POLICIES}_ai_only")
    op.execute(
        f"UPDATE public.{_POLICIES} SET decides = 'one_person' WHERE decides = 'ai_only'"  # noqa: S608
    )
    _replace_decides("decides IN ('one_person', 'two_people', 'none')")
