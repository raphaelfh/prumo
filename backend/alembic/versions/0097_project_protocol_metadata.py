"""Add ``projects.protocol_metadata`` JSONB column for PROSPERO registration fields.

Revision ID: 0097_project_protocol_metadata
Revises: 0096_screening_full_text
Create Date: 2026-12-17
"""

from alembic import op

revision = "0097_project_protocol_metadata"
down_revision = "0096_screening_full_text"
branch_labels = None
depends_on = None


def upgrade() -> None:
    """Store structured PROSPERO 2025/2026 protocol fields on ``projects``.

    The column holds human-facing registration metadata (overview extras, search
    restrictions, methods prose, timeline/stage, and funding/admin details) that
    does NOT feed AI prompts (ADR 0023 — prompts stay byte-identical on PICOTS,
    ``eligibility_criteria``, and ``study_design``). Written through the existing
    manager-gated ``PATCH /api/v1/projects/{id}/details`` endpoint with typed
    Pydantic validation and optimistic concurrency (``409 STALE_VALUE``).

    ``NOT NULL DEFAULT '{}'::jsonb`` keeps existing rows and the
    ``create_project_with_member`` RPC valid without backfilling, matching
    ``eligibility_criteria`` and ``study_design``.
    """
    op.execute(
        """
        ALTER TABLE public.projects
        ADD COLUMN protocol_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
        """
    )


def downgrade() -> None:
    op.execute(
        """
        ALTER TABLE public.projects
        DROP COLUMN IF EXISTS protocol_metadata;
        """
    )
