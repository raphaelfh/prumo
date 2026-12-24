"""review_type gains 'scoping' (scoping review)

A value cannot be taken back: Postgres has no ``DROP VALUE``. The downgrade
therefore leaves it, and rows that use it stay as they are.

A later migration in the same upgrade run must not use the value: Postgres
refuses it before the commit.

After a project uses it, go forward instead of back to the previous API, which
does not know the value and must not be relied on to load that project.

The privilege manifest is unchanged: no object, signature or grant changes.

Revision ID: 0107_review_type_scoping
Revises: 0106_protocol_drafts
Create Date: 2026-12-24
"""

from alembic import op

revision = "0107_review_type_scoping"
down_revision = "0106_protocol_drafts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TYPE public.review_type ADD VALUE IF NOT EXISTS 'scoping'")


def downgrade() -> None:
    """Nothing: see the module docstring."""
