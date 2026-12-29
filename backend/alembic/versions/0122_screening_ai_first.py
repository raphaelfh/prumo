"""One person, AI first: when the AI match is shown, and two marks of what it did.

``screening_policies.match_shows`` says when the match of a title/abstract record is shown:
``after`` the person's own answer, as every choice there is does, or ``before`` it. ``before``
needs the AI and one person.

``screening_ai_views.what`` takes ``order``: the match gave the record its place in the list of a
person, who was shown nothing of it. It is no result seen. It takes ``suggestion`` too: the
findings the person opened came with the side the AI suggests, which only AI first shows.

No row is changed. Both CHECKs of a policy and the one of the views scan their table once; a lock
the upgrade cannot get in 10 seconds fails it.

The downgrade is for local use; production goes forward. It loses the marks of both kinds, and an
AI first choice stays as the AI match after the answer.

Revision ID: 0122_screening_ai_first
Revises: 0121_screening_ai_match
Create Date: 2026-12-28
"""

import sqlalchemy as sa

from alembic import op

revision = "0122_screening_ai_first"
down_revision = "0121_screening_ai_match"
branch_labels = None
depends_on = None

_POLICIES = "screening_policies"
_VIEWS = "screening_ai_views"

# Copies of ``app.models.screening_ai``: a migration never imports app code.
_OLD_WHAT = "what IN ('match', 'findings', 'second_look', 'earlier')"
_WHAT = "what IN ('match', 'findings', 'second_look', 'earlier', 'order', 'suggestion')"


def _replace_what(rule: str) -> None:
    op.execute(f"ALTER TABLE public.{_VIEWS} DROP CONSTRAINT ck_{_VIEWS}_what")
    op.create_check_constraint("what", _VIEWS, rule, schema="public")


def upgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.add_column(
        _POLICIES,
        sa.Column("match_shows", sa.Text(), server_default="after", nullable=False),
        schema="public",
    )
    op.create_check_constraint(
        "match_shows", _POLICIES, "match_shows IN ('after', 'before')", schema="public"
    )
    op.create_check_constraint(
        "before_needs_ai",
        _POLICIES,
        "match_shows = 'after' OR (ai_match AND decides = 'one_person')",
        schema="public",
    )
    _replace_what(_WHAT)


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    # The append-only trigger lets the owner of the table through.
    op.execute(f"DELETE FROM public.{_VIEWS} WHERE what IN ('order', 'suggestion')")
    _replace_what(_OLD_WHAT)
    # A dropped column takes the CHECKs that name it along.
    op.drop_column(_POLICIES, "match_shows", schema="public")
