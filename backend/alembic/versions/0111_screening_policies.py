"""Store who decides as dated rows, and let an answer be withdrawn.

``screening_policies`` holds one row per choice and phase: who decides (``one_person``,
``two_people``, or ``none`` at full text only), who set it and when. A new choice is a new
row. It is a backend-only table with the 0079 posture (RLS enabled, a single ``deny_all``
policy, every privilege revoked from ``authenticated`` / ``anon``), append-only as 0094's
decisions. ``screening_decisions`` takes the value ``withdrawn``, and ``withdraws_id``
names the decision of the same assignment that it takes back.

The upgrade writes the choices of each project whose ``screening.reviewer_count`` is a JSON
integer from 1 to 3 (1: one person; 2 or 3: two people; full text the same way, ``none``
without a valid ``full_text_reviewer_count``), dated at its first enrollment, else now. The
count keys stay: the old container reads them until the new one is healthy. It runs in one
transaction; a lock it cannot get in 10 seconds fails it and leaves 0110 as it was.

A count the old code saves in those minutes is not converted. After the deploy, this
read-only query lists the projects whose keys and latest choices differ:

    WITH latest AS (
      SELECT DISTINCT ON (project_id, phase) project_id, phase, decides
      FROM public.screening_policies ORDER BY project_id, phase, created_at DESC, id DESC
    ), keys AS (
      SELECT id AS project_id, 'title_abstract' AS phase,
             (settings -> 'screening' -> 'reviewer_count')::text AS n FROM public.projects
      UNION ALL
      SELECT id, 'full_text', (settings -> 'screening' -> 'full_text_reviewer_count')::text
      FROM public.projects
    ), expected AS (
      SELECT project_id, phase, CASE WHEN n = '1' THEN 'one_person'
        WHEN n IN ('2', '3') THEN 'two_people'
        WHEN phase = 'full_text' THEN 'none' END AS decides
      FROM keys
      WHERE project_id IN (SELECT project_id FROM keys
                           WHERE phase = 'title_abstract' AND n IN ('1', '2', '3'))
         OR project_id IN (SELECT project_id FROM latest)
    )
    SELECT project_id, phase, e.decides AS in_keys, l.decides AS latest_choice
    FROM expected e FULL JOIN latest l USING (project_id, phase)
    WHERE e.decides IS DISTINCT FROM l.decides;

The downgrade refuses to run while a ``withdrawn`` row exists: without the column that
answer would count again. Otherwise it writes the current choices back to the count keys
(a key of 3 stays 3 under two people) and drops the column and the table. Lost: the dates
of the choices, and with them some outcomes (a record one person decided before a change to
two people reads as pending under the old count). Going up, a count of 3 becomes two
people, so a record with two of three answers stops being pending. With no full-text step, a record
decided as maybe, by answer or by ruling, now waits for a second look.

Revision ID: 0111_screening_policies
Revises: 0110_protocol_draft_ask
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0111_screening_policies"
down_revision = "0110_protocol_draft_ask"
branch_labels = None
depends_on = None

_TABLE = "screening_policies"
_DECISIONS = "screening_decisions"
_WIDE = "decision IN ('include', 'exclude', 'maybe', 'not_retrieved', 'withdrawn')"
_NARROW = "decision IN ('include', 'exclude', 'maybe', 'not_retrieved')"
_COUNT_KEYS = (("title_abstract", "reviewer_count"), ("full_text", "full_text_reviewer_count"))


def _replace_decision_check(expression: str) -> None:
    # Raw DDL names the full constraint; the helper prefixes the short name.
    op.execute(f"ALTER TABLE public.{_DECISIONS} DROP CONSTRAINT ck_{_DECISIONS}_decision")
    op.create_check_constraint("decision", _DECISIONS, expression, schema="public")


def _link(column: str, target: str, ondelete: str, *, nullable: bool = False) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete=ondelete, name=f"{_TABLE}_{column}_fkey"),
        nullable=nullable,
    )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")

    op.create_table(
        _TABLE,
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        _link("project_id", "projects", "CASCADE"),
        sa.Column("phase", sa.Text(), nullable=False),
        sa.Column("decides", sa.Text(), nullable=False),
        _link("set_by", "profiles", "SET NULL", nullable=True),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            nullable=False,
            server_default=sa.text("clock_timestamp()"),
        ),
        # SHORT names: the "ck" convention expands them to ck_screening_policies_<name>.
        sa.CheckConstraint("phase IN ('title_abstract', 'full_text')", name="phase"),
        sa.CheckConstraint("decides IN ('one_person', 'two_people', 'none')", name="decides"),
        sa.CheckConstraint("decides <> 'none' OR phase = 'full_text'", name="none_is_full_text"),
        schema="public",
    )
    op.create_index(
        "ix_screening_policies_current",
        _TABLE,
        ["project_id", "phase", sa.text("created_at DESC"), sa.text("id DESC")],
        schema="public",
    )
    op.create_index(
        "ix_screening_policies_set_by",
        _TABLE,
        ["set_by"],
        schema="public",
        postgresql_where=sa.text("set_by IS NOT NULL"),
    )
    op.execute(f'ALTER TABLE "public"."{_TABLE}" ENABLE ROW LEVEL SECURITY;')
    op.execute(f'CREATE POLICY "deny_all" ON "public"."{_TABLE}" FOR ALL USING (false);')
    op.execute(f'REVOKE ALL ON "public"."{_TABLE}" FROM "authenticated", "anon";')
    op.execute(
        f"CREATE TRIGGER refuse_append_only_change BEFORE UPDATE OR DELETE ON public.{_TABLE} "
        "FOR EACH ROW EXECUTE FUNCTION public.refuse_append_only_change();"
    )

    op.add_column(_DECISIONS, sa.Column("withdraws_id", PG_UUID(as_uuid=True)), schema="public")
    _replace_decision_check(_WIDE)
    op.create_check_constraint(
        "withdrawn_names_one",
        _DECISIONS,
        "(decision = 'withdrawn') = (withdraws_id IS NOT NULL)",
        schema="public",
    )
    op.create_foreign_key(
        "fk_screening_decisions_withdraws_match",
        _DECISIONS,
        _DECISIONS,
        ["assignment_id", "withdraws_id"],
        ["assignment_id", "id"],
        source_schema="public",
        referent_schema="public",
        deferrable=True,
        initially="DEFERRED",
    )
    op.create_index(
        "uq_screening_decisions_withdraws",
        _DECISIONS,
        ["assignment_id", "withdraws_id"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("withdraws_id IS NOT NULL"),
    )

    # A count is valid when its JSON text is the digit: strings, booleans and 2.0 are not.
    op.execute(
        """
        INSERT INTO public.screening_policies (project_id, phase, decides, created_at)
        SELECT p.id, choice.phase, choice.decides,
               coalesce((SELECT min(a.enrolled_at) FROM public.screening_assignments a
                         WHERE a.project_id = p.id), now())
        FROM public.projects p
        CROSS JOIN LATERAL (SELECT
            (p.settings -> 'screening' -> 'reviewer_count')::text AS ta,
            (p.settings -> 'screening' -> 'full_text_reviewer_count')::text AS ft) n
        CROSS JOIN LATERAL (VALUES
            ('title_abstract',
             CASE WHEN n.ta = '1' THEN 'one_person' ELSE 'two_people' END),
            ('full_text',
             CASE WHEN n.ft = '1' THEN 'one_person'
                  WHEN n.ft IN ('2', '3') THEN 'two_people' ELSE 'none' END)
        ) choice (phase, decides)
        WHERE n.ta IN ('1', '2', '3')
        """
    )


def _as_object(value: str) -> str:
    # ``||`` on a JSON null, scalar or array would build an array.
    return f"CASE WHEN jsonb_typeof({value}) = 'object' THEN {value} ELSE jsonb_build_object() END"


def _write_count_key(phase: str, key: str) -> None:
    """Put the phase's current choice in ``settings.screening.<key>``, where it differs."""
    value = f"(p.settings -> 'screening' -> '{key}')::text"
    op.execute(
        f"""
        UPDATE public.projects p SET settings = CASE latest.decides
            WHEN 'none' THEN p.settings #- ARRAY['screening', '{key}']
            ELSE {_as_object("p.settings")} || jsonb_build_object(
                'screening',
                {_as_object("p.settings -> 'screening'")}
                || jsonb_build_object(
                    '{key}', CASE latest.decides WHEN 'one_person' THEN 1 ELSE 2 END))
            END
        FROM (
            SELECT DISTINCT ON (project_id) project_id, decides FROM public.screening_policies
            WHERE phase = '{phase}' ORDER BY project_id, created_at DESC, id DESC
        ) latest
        WHERE p.id = latest.project_id AND CASE latest.decides
            WHEN 'none' THEN coalesce({value} IN ('1', '2', '3'), false)
            WHEN 'one_person' THEN {value} IS DISTINCT FROM '1'
            ELSE coalesce({value} NOT IN ('2', '3'), true)
        END
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    withdrawn = (
        op.get_bind()
        .execute(sa.text(f"SELECT count(*) FROM public.{_DECISIONS} WHERE decision = 'withdrawn'"))
        .scalar_one()
    )
    if withdrawn:
        raise RuntimeError(
            f"Cannot downgrade: {withdrawn} withdrawn answer(s) in {_DECISIONS} "
            "would count again without withdraws_id."
        )
    for phase, key in _COUNT_KEYS:
        _write_count_key(phase, key)

    op.drop_index("uq_screening_decisions_withdraws", _DECISIONS, schema="public")
    op.drop_constraint(
        "fk_screening_decisions_withdraws_match", _DECISIONS, schema="public", type_="foreignkey"
    )
    op.execute(
        f"ALTER TABLE public.{_DECISIONS} DROP CONSTRAINT ck_{_DECISIONS}_withdrawn_names_one"
    )
    _replace_decision_check(_NARROW)
    op.drop_column(_DECISIONS, "withdraws_id", schema="public")
    op.drop_table(_TABLE, schema="public")
