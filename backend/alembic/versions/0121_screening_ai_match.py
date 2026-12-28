"""AI match of screening: consents, seen marks, and the columns of a reading.

``screening_ai_consents`` holds one row for each time a manager let the AI read a phase: the
engine, whose key pays, what is asked (``identity``) and how many records at most. A project has
at most one open consent for each phase. Its trigger lets a row change once, when it ends, and
be deleted only with its project; it holds for the owner too, since the backend writes as one.
``screening_ai_views`` holds what the AI showed to whom and when, one row for each person,
result and ``what``. It is append-only by the 0081 trigger. Both tables are backend-only: RLS
on, ``deny_all``, no privilege for ``anon`` or ``authenticated``.

A scored record gets an outcome of its own, ``read``, with ``side``, ``match`` and
``input_hash``. ``ok`` stays for the rows there are, by its old rule: the server before this
migration picks the newest ``ok`` row, so it never picks a new one, during the deploy or after a
rollback. ``no_pdf``, ``unreadable`` and ``too_long`` join ``no_abstract`` as "not scored".
``screening_ai_runs.consent_id`` is NO ACTION, deferred: a project delete takes consents and
runs in an order of its own, and RESTRICT could refuse it.

No row is deleted. Each answer and ruling given beside an old suggestion (``ai_suggestion_id``)
is copied to a view ``earlier``: one for each person and suggestion, at the first such answer.
``projects.settings`` is not touched, and the AI is off in every project (``ai_match`` false).
The ``ai_flag`` CHECK goes from answers and rulings, whose AI columns are history from here on.

The ``shape`` and ``outcome`` CHECKs scan ``screening_ai_suggestions`` once. The changed and the
referenced tables are locked until the commit; a lock it cannot get in 10 seconds fails the
upgrade.

The downgrade is for local use; production goes forward. It loses every consent, every view and
every run made under a consent, with its results. It keeps the answers, the old runs, and the
choices of who decides without what they said about the AI.

Revision ID: 0121_screening_ai_match
Revises: 0120_screening_terms
Create Date: 2026-12-28
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0121_screening_ai_match"
down_revision = "0120_screening_terms"
branch_labels = None
depends_on = None

_RUNS = "screening_ai_runs"
_RESULTS = "screening_ai_suggestions"
_CONSENTS = "screening_ai_consents"
_VIEWS = "screening_ai_views"
_POLICIES = "screening_policies"
_ANSWERS = ("screening_decisions", "screening_arbitrations")
_PHASE = "phase IN ('title_abstract', 'full_text')"

# Copies of ``app.models.screening_ai``: a migration never imports app code.
_OLD_OUTCOMES = "outcome IN ('ok', 'failed', 'no_abstract')"
_OUTCOMES = "outcome IN ('ok', 'read', 'failed', 'no_abstract', 'no_pdf', 'unreadable', 'too_long')"
_OLD_SHAPE = (
    "(outcome = 'ok' AND suggestion IS NOT NULL AND criteria IS NOT NULL "
    "AND confidence IS NOT NULL AND reason IS NOT NULL AND error_code IS NULL "
    "AND generation_snapshot IS NOT NULL) "
    "OR (outcome = 'failed' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NOT NULL) "
    "OR (outcome = 'no_abstract' AND suggestion IS NULL AND criteria IS NULL "
    "AND confidence IS NULL AND reason IS NULL AND error_code IS NULL "
    "AND input_text IS NULL AND generation_snapshot IS NULL)"
)
_NO_RESULT = (
    "suggestion IS NULL AND criteria IS NULL AND confidence IS NULL AND reason IS NULL "
    "AND side IS NULL AND match IS NULL"
)
_SHAPE = (
    "(outcome = 'ok' AND suggestion IS NOT NULL AND criteria IS NOT NULL "
    "AND confidence IS NOT NULL AND reason IS NOT NULL AND error_code IS NULL "
    "AND generation_snapshot IS NOT NULL "
    "AND side IS NULL AND match IS NULL AND input_hash IS NULL) "
    "OR (outcome = 'read' AND criteria IS NOT NULL AND reason IS NOT NULL "
    "AND side IS NOT NULL AND match IS NOT NULL AND input_hash IS NOT NULL "
    "AND generation_snapshot IS NOT NULL "
    "AND suggestion IS NULL AND confidence IS NULL AND error_code IS NULL) "
    f"OR (outcome = 'failed' AND {_NO_RESULT} AND error_code IS NOT NULL) "
    "OR (outcome IN ('no_abstract', 'no_pdf', 'unreadable', 'too_long') "
    f"AND {_NO_RESULT} AND error_code IS NULL "
    "AND input_text IS NULL AND generation_snapshot IS NULL)"
)


def _id() -> sa.Column:
    return sa.Column(
        "id", PG_UUID(as_uuid=True), primary_key=True, server_default=sa.text("gen_random_uuid()")
    )


def _link(table: str, column: str, target: str, ondelete: str) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{table}_{column}_fkey"),
        nullable=False,
    )


def _dated(column: str) -> sa.Column:
    # clock_timestamp(), not now(): the time of the INSERT, not of the transaction's start.
    return sa.Column(
        column,
        sa.DateTime(timezone=True),
        nullable=False,
        server_default=sa.func.clock_timestamp(),
    )


def _replace_check(table: str, name: str, expression: str) -> None:
    # Raw DDL names the full constraint: the "ck" convention made it ck_<table>_<name>.
    full = f"ck_{table}_{name}"
    op.execute(f"ALTER TABLE public.{table} DROP CONSTRAINT {full}")
    op.execute(f"ALTER TABLE public.{table} ADD CONSTRAINT {full} CHECK ({expression})")


def _create_consents() -> None:
    op.create_table(
        _CONSENTS,
        _id(),
        _link(_CONSENTS, "project_id", "projects", "CASCADE"),
        sa.Column("phase", sa.Text(), nullable=False),
        _link(_CONSENTS, "created_by", "profiles", "RESTRICT"),
        _dated("created_at"),
        sa.Column("engine", JSONB(), nullable=False),
        sa.Column("key_owner", sa.Text(), nullable=False),
        sa.Column("identity", sa.Text(), nullable=False),
        sa.Column("record_limit", sa.Integer(), nullable=False),
        sa.Column("ended_at", sa.DateTime(timezone=True)),
        sa.Column("ended_why", sa.Text()),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint(_PHASE, name="phase"),
        sa.CheckConstraint("key_owner IN ('user', 'project')", name="key_owner"),
        sa.CheckConstraint("record_limit > 0", name="record_limit"),
        sa.CheckConstraint(
            "ended_why IN ('turned_off', 'not_manager', 'key_lost', 'replaced')", name="ended_why"
        ),
        sa.CheckConstraint("(ended_at IS NULL) = (ended_why IS NULL)", name="ended_together"),
        schema="public",
    )
    op.create_index(
        f"uq_{_CONSENTS}_open",
        _CONSENTS,
        ["project_id", "phase"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("ended_at IS NULL"),
    )
    op.execute(
        f"CREATE INDEX ix_{_CONSENTS}_newest ON public.{_CONSENTS} "
        "(project_id, phase, created_at DESC, id DESC)"
    )
    op.create_index(f"ix_{_CONSENTS}_created_by", _CONSENTS, ["created_by"], schema="public")
    op.execute(
        """
        CREATE FUNCTION public.refuse_screening_ai_consent_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          -- A project delete removes the parent first, then cascades here (0043).
          IF TG_OP = 'DELETE' AND NOT EXISTS (
               SELECT 1 FROM public.projects WHERE id = OLD.project_id) THEN
            RETURN OLD;
          END IF;
          IF TG_OP = 'UPDATE' AND OLD.ended_at IS NULL
             AND to_jsonb(NEW) - 'ended_at' - 'ended_why'
               = to_jsonb(OLD) - 'ended_at' - 'ended_why' THEN
            RETURN NEW;
          END IF;
          RAISE EXCEPTION 'screening_ai_consents: a consent changes only when it ends'
            USING ERRCODE = '42501';
        END $$;
        """
    )
    for role in ("PUBLIC", "anon", "authenticated"):
        op.execute(
            f"REVOKE EXECUTE ON FUNCTION public.refuse_screening_ai_consent_change() FROM {role};"
        )
    op.execute(
        "CREATE TRIGGER refuse_screening_ai_consent_change BEFORE UPDATE OR DELETE "
        f"ON public.{_CONSENTS} FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_screening_ai_consent_change();"
    )


def _create_views() -> None:
    op.create_table(
        _VIEWS,
        _id(),
        _link(_VIEWS, "assignment_id", "screening_assignments", "CASCADE"),
        _link(_VIEWS, "person_id", "profiles", "RESTRICT"),
        _link(_VIEWS, "suggestion_id", _RESULTS, "CASCADE"),
        sa.Column("what", sa.Text(), nullable=False),
        sa.Column("show_now", sa.Boolean(), nullable=False, server_default=sa.false()),
        _dated("first_seen_at"),
        sa.CheckConstraint("what IN ('match', 'findings', 'second_look', 'earlier')", name="what"),
        sa.UniqueConstraint(
            "suggestion_id", "person_id", "what", name=f"uq_{_VIEWS}_person_result_what"
        ),
        schema="public",
    )
    for column in ("assignment_id", "person_id"):
        op.create_index(f"ix_{_VIEWS}_{column}", _VIEWS, [column], schema="public")
    op.execute(
        "CREATE TRIGGER refuse_append_only_change BEFORE UPDATE OR DELETE "
        f"ON public.{_VIEWS} FOR EACH ROW "
        "EXECUTE FUNCTION public.refuse_append_only_change();"
    )


def _copy_marks() -> None:
    op.execute(
        f"""
        INSERT INTO public.{_VIEWS}
          (assignment_id, person_id, suggestion_id, what, first_seen_at)
        SELECT assignment_id, person_id, ai_suggestion_id, 'earlier', min(created_at)
        FROM (
          SELECT assignment_id, reviewer_id AS person_id, ai_suggestion_id, created_at
          FROM public.screening_decisions
          UNION ALL
          SELECT assignment_id, decided_by, ai_suggestion_id, created_at
          FROM public.screening_arbitrations
        ) marked
        WHERE ai_suggestion_id IS NOT NULL
        GROUP BY assignment_id, person_id, ai_suggestion_id
        """
    )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    _create_consents()
    _create_views()
    for table in (_CONSENTS, _VIEWS):
        op.execute(f"ALTER TABLE public.{table} ENABLE ROW LEVEL SECURITY;")
        op.execute(f'CREATE POLICY "deny_all" ON public.{table} FOR ALL USING (false);')
        op.execute(f"REVOKE ALL ON public.{table} FROM anon, authenticated;")
    _copy_marks()

    op.add_column(
        _RUNS,
        sa.Column("phase", sa.Text(), nullable=False, server_default="title_abstract"),
        schema="public",
    )
    op.add_column(_RUNS, sa.Column("identity", sa.Text()), schema="public")
    op.add_column(_RUNS, sa.Column("consent_id", PG_UUID(as_uuid=True)), schema="public")
    op.create_check_constraint("phase", _RUNS, _PHASE, schema="public")
    op.create_check_constraint(
        "consented", _RUNS, "(consent_id IS NULL) = (identity IS NULL)", schema="public"
    )
    op.create_foreign_key(
        f"fk_{_RUNS}_consent_id",
        _RUNS,
        _CONSENTS,
        ["consent_id"],
        ["id"],
        source_schema="public",
        referent_schema="public",
        deferrable=True,
        initially="DEFERRED",
    )
    op.create_index(
        f"ix_{_RUNS}_consent_id",
        _RUNS,
        ["consent_id"],
        schema="public",
        postgresql_where=sa.text("consent_id IS NOT NULL"),
    )

    op.add_column(_RESULTS, sa.Column("side", sa.Text()), schema="public")
    op.add_column(_RESULTS, sa.Column("match", sa.SmallInteger()), schema="public")
    op.add_column(_RESULTS, sa.Column("input_hash", sa.Text()), schema="public")
    op.create_check_constraint(
        "side_value", _RESULTS, "side IN ('include', 'exclude', 'unsure')", schema="public"
    )
    op.create_check_constraint("match_range", _RESULTS, "match BETWEEN 0 AND 100", schema="public")
    _replace_check(_RESULTS, "outcome", _OUTCOMES)
    _replace_check(_RESULTS, "shape", _SHAPE)

    op.add_column(
        _POLICIES,
        sa.Column("ai_match", sa.Boolean(), nullable=False, server_default=sa.false()),
        schema="public",
    )
    op.add_column(_POLICIES, sa.Column("line", sa.SmallInteger()), schema="public")
    op.create_check_constraint(
        "none_has_no_ai", _POLICIES, "decides <> 'none' OR NOT ai_match", schema="public"
    )
    op.create_check_constraint(
        "line_needs_ai",
        _POLICIES,
        "line IS NULL OR (ai_match AND decides = 'one_person')",
        schema="public",
    )
    op.create_check_constraint("line_range", _POLICIES, "line BETWEEN 0 AND 100", schema="public")

    for table in _ANSWERS:
        op.execute(f"ALTER TABLE public.{table} DROP CONSTRAINT ck_{table}_ai_flag")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    for table in _ANSWERS:
        op.create_check_constraint(
            "ai_flag",
            table,
            "ai_visible_at_decision = (ai_suggestion_id IS NOT NULL)",
            schema="public",
        )
    # A dropped column takes the CHECKs that name it along.
    op.drop_column(_POLICIES, "line", schema="public")
    op.drop_column(_POLICIES, "ai_match", schema="public")

    op.drop_table(_VIEWS, schema="public")
    # The old outcomes cannot say what a run made under a consent holds.
    op.execute(f"DELETE FROM public.{_RUNS} WHERE consent_id IS NOT NULL")
    _replace_check(_RESULTS, "shape", _OLD_SHAPE)
    _replace_check(_RESULTS, "outcome", _OLD_OUTCOMES)
    for column in ("input_hash", "match", "side"):
        op.drop_column(_RESULTS, column, schema="public")
    for column in ("consent_id", "identity", "phase"):
        op.drop_column(_RUNS, column, schema="public")
    op.drop_table(_CONSENTS, schema="public")
    op.execute("DROP FUNCTION IF EXISTS public.refuse_screening_ai_consent_change();")
