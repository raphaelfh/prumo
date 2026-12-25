"""A protocol draft takes a kind, a question and a choice; uses are counted by kind

``protocol_drafts`` gains ``kind`` (``ask``, ``draft`` or ``suggest``), ``may_replace``,
``question`` and ``choice``, and the outcome ``asked``. ``protocol_draft_uses`` gains
``kind`` (``draft`` or ``question``), now part of its key. Every new column has a default or
takes null, so an insert of the previous API stays valid. No new object and no grant: the
privilege manifest is unchanged.

The downgrade loses data. Every ``asked`` draft becomes ``failed`` / ``STOPPED`` with
``deadline`` set to now, so its author gets the idea back for 7 days from the rollback,
however old the question is. The ``question`` uses are deleted, and the stored question
calls and choices of every draft go with their columns.

Rolling the API back, in this order, because the previous image does not boot over a
migration it does not know, and cannot read the ending ``asked``:

1. Stop the worker, so that no draft ends ``asked`` any more.
2. With the NEW image, ``alembic downgrade`` to this revision's parent.
3. Roll web and worker back. Between 2 and 3 the new API cannot read or start drafts;
   saving works.

Revision ID: 0109_protocol_draft_ask
Revises: 0108_review_type_scoping
Create Date: 2026-12-24
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import JSONB

from alembic import op

revision = "0109_protocol_draft_ask"
down_revision = "0108_review_type_scoping"
branch_labels = None
depends_on = None

_DRAFTS = "protocol_drafts"
_USES = "protocol_draft_uses"
_TRACE = (
    "outcome IS NULL OR outcome = 'failed' "
    "OR (result IS NOT NULL AND generation_snapshot IS NOT NULL)"
)
_TRACE_ASKED = (
    "outcome IS NULL OR outcome = 'failed' "
    "OR (outcome = 'asked' AND question IS NOT NULL) "
    "OR (outcome <> 'asked' AND result IS NOT NULL AND generation_snapshot IS NOT NULL)"
)


def _check(table: str, name: str, condition: str) -> None:
    # SHORT names: the "ck" naming convention expands them to ck_<table>_<name>.
    op.create_check_constraint(name, table, condition, schema="public")


def _drop_check(table: str, name: str) -> None:
    op.drop_constraint(name, table, schema="public", type_="check")


def _uses_key(columns: list[str], index: list[str]) -> None:
    op.drop_constraint("protocol_draft_uses_pkey", _USES, schema="public", type_="primary")
    op.create_primary_key("protocol_draft_uses_pkey", _USES, columns, schema="public")
    op.drop_index("ix_protocol_draft_uses_user_created", table_name=_USES, schema="public")
    op.create_index("ix_protocol_draft_uses_user_created", _USES, index, schema="public")


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    for column in (
        sa.Column("kind", sa.Text(), nullable=False, server_default=sa.text("'draft'")),
        sa.Column("may_replace", sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column("question", JSONB()),
        sa.Column("choice", JSONB()),
    ):
        op.add_column(_DRAFTS, column, schema="public")
    _drop_check(_DRAFTS, "outcome")
    _drop_check(_DRAFTS, "trace_shape")
    _check(_DRAFTS, "outcome", "outcome IN ('done', 'nothing', 'failed', 'asked')")
    _check(_DRAFTS, "trace_shape", _TRACE_ASKED)
    _check(_DRAFTS, "kind", "kind IN ('ask', 'draft', 'suggest')")
    _check(_DRAFTS, "choice_shape", "choice IS NULL OR kind = 'draft'")
    _check(_DRAFTS, "ask_shape", "outcome IS DISTINCT FROM 'asked' OR kind IN ('ask', 'suggest')")

    op.add_column(
        _USES,
        sa.Column("kind", sa.Text(), nullable=False, server_default=sa.text("'draft'")),
        schema="public",
    )
    _check(_USES, "kind", "kind IN ('draft', 'question')")
    _uses_key(["draft_id", "kind"], ["user_id", "kind", "created_at"])


def downgrade() -> None:
    """Loses the question calls, the choices and the ``question`` uses, and ends every
    ``asked`` draft. Roll back in this order: stop the worker, downgrade with the new image,
    then roll web and worker back (see the module docstring)."""
    op.execute("SET LOCAL lock_timeout = '10s'")
    # Drafts before uses, as the app and the upgrade lock them: the other way round, a state
    # read that holds the drafts and wants the uses would deadlock with this.
    op.execute("LOCK TABLE public.protocol_drafts IN ACCESS EXCLUSIVE MODE")
    # A draft that is over keeps its deadline only to date the 7 days of its text.
    op.execute(
        "UPDATE public.protocol_drafts SET outcome = 'failed', error_code = 'STOPPED', "
        "deadline = clock_timestamp() WHERE outcome = 'asked'"
    )
    op.execute("DELETE FROM public.protocol_draft_uses WHERE kind = 'question'")

    _drop_check(_USES, "kind")
    _uses_key(["draft_id"], ["user_id", "created_at"])
    op.drop_column(_USES, "kind", schema="public")

    for name in ("ask_shape", "choice_shape", "kind", "trace_shape", "outcome"):
        _drop_check(_DRAFTS, name)
    _check(_DRAFTS, "outcome", "outcome IN ('done', 'nothing', 'failed')")
    _check(_DRAFTS, "trace_shape", _TRACE)
    for column in ("choice", "question", "may_replace", "kind"):
        op.drop_column(_DRAFTS, column, schema="public")
