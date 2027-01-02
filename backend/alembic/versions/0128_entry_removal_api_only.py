"""An entry of a form is removed by the API alone.

``authenticated`` holds no right to delete from ``extraction_instances``: the API decides who
may remove which entry. The policy stays as the floor under any future grant.

No row changes.

Revision ID: 0128_entry_removal_api_only
Revises: 0127_two_rules
Create Date: 2027-01-02
"""

from alembic import op

revision = "0128_entry_removal_api_only"
down_revision = "0127_two_rules"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("REVOKE DELETE ON TABLE public.extraction_instances FROM authenticated")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute("GRANT DELETE ON TABLE public.extraction_instances TO authenticated")
