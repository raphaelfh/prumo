"""Add ``feedback_reports.source``: who sent the report, the app or an AI tool.

Every row written before this one came from the app's form, so the server default fills
them with ``in_app``.

Revision ID: 0118_feedback_report_source
Revises: 0116_search_strategy_versions
Create Date: 2026-12-27
"""

import sqlalchemy as sa

from alembic import op

revision = "0118_feedback_report_source"
down_revision = "0116_search_strategy_versions"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.add_column(
        "feedback_reports",
        sa.Column("source", sa.String(16), nullable=False, server_default="in_app"),
        schema="public",
    )
    op.create_check_constraint(
        "source_check",
        "feedback_reports",
        "source IN ('in_app', 'mcp')",
        schema="public",
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    # Dropping the column drops its CHECK with it.
    op.drop_column("feedback_reports", "source", schema="public")
