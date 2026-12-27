"""Create ``screening_orders`` and add ``screening_decisions.sorting_version``.

An order is one person's own list of one project's title/abstract records, learned from that
person's answers. It is working state, one row per person and project, and is written over;
it goes with the project or the person. Only the API reads and writes it: RLS is on with no
policy, and ``anon`` and ``authenticated`` have no privilege.

``sorting_version`` says of each answer whether a sorted list brought its record. It is null,
"not recorded", on every answer there is; no row is changed. Its CHECK scans
``screening_decisions`` once, closed to reads and writes meanwhile. ``projects`` and
``profiles`` can be read but not written until the commit: the new foreign keys lock them
(SHARE ROW EXCLUSIVE). A lock it cannot get in 10 seconds fails the upgrade.

The downgrade is for local use; production goes forward. It loses every order and the mark
of every answer, and keeps the answers.

Revision ID: 0119_screening_orders
Revises: 0116_search_strategy_versions
Create Date: 2026-12-27
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0119_screening_orders"
down_revision = "0116_search_strategy_versions"
branch_labels = None
depends_on = None

_ORDERS = "screening_orders"


def _key(column: str, target: str) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete="CASCADE", name=f"{_ORDERS}_{column}_fkey"),
        primary_key=True,
    )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        _ORDERS,
        _key("project_id", "projects"),
        _key("person_id", "profiles"),
        sa.Column("is_on", sa.Boolean(), nullable=False, server_default=sa.true()),
        sa.Column("requested_at", sa.DateTime(timezone=True)),
        sa.Column("assignment_ids", ARRAY(PG_UUID(as_uuid=True))),
        sa.Column("learned_at", sa.DateTime(timezone=True)),
        sa.Column("learned_through", sa.DateTime(timezone=True)),
        sa.Column("learned_from", sa.Integer()),
        sa.Column("version", sa.SmallInteger()),
        # SHORT names: the "ck" convention expands them to ck_screening_orders_<name>.
        sa.CheckConstraint(
            "num_nulls(assignment_ids, learned_at, learned_through, learned_from, version) "
            "IN (0, 5)",
            name="learned_together",
        ),
        sa.CheckConstraint("learned_from >= 0", name="learned_from"),
        sa.CheckConstraint("version >= 0", name="version"),
        schema="public",
    )
    op.create_index(f"ix_{_ORDERS}_person_id", _ORDERS, ["person_id"], schema="public")
    op.execute(f"ALTER TABLE public.{_ORDERS} ENABLE ROW LEVEL SECURITY;")
    op.execute(f"REVOKE ALL ON public.{_ORDERS} FROM anon, authenticated;")

    op.add_column(
        "screening_decisions", sa.Column("sorting_version", sa.SmallInteger()), schema="public"
    )
    op.create_check_constraint(
        "sorting_version", "screening_decisions", "sorting_version >= 0", schema="public"
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.drop_column("screening_decisions", "sorting_version", schema="public")
    op.drop_table(_ORDERS, schema="public")
