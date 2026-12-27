"""Let a waiting duplicate pair carry the label ``translated_title``.

The rules offer two records whose titles are translations of each other (rule version 3), so
the CHECK of ``article_duplicate_pairs.label`` takes one more value. No row is changed by the
upgrade. A lock it cannot get in 10 seconds fails it and leaves 0116 as it was.

The downgrade DELETES the waiting pairs with the new label: the older rules do not know them,
and relabelling one ``title`` would tell a person that two titles are the same when they are
not. What a person answered is a row of ``article_duplicate_verdicts`` and stays. Checks made by
version 3 become checks of version 2, so that after a new upgrade they read as outdated and the
pairs are found again.

Revision ID: 0117_translated_title_label
Revises: 0116_search_strategy_versions
Create Date: 2026-12-27
"""

from alembic import op

revision = "0117_translated_title_label"
down_revision = "0116_search_strategy_versions"
branch_labels = None
depends_on = None

_PAIRS = "article_duplicate_pairs"
_OLD = "'pmid', 'doi_title', 'title', 'doi_only', 'similar_title'"


def _set_labels(labels: str) -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute(f"ALTER TABLE public.{_PAIRS} DROP CONSTRAINT ck_{_PAIRS}_label")
    # SHORT name: the "ck" naming convention expands it to ck_<table>_<name>.
    op.create_check_constraint("label", _PAIRS, f"label IN ({labels})", schema="public")


def upgrade() -> None:
    _set_labels(f"{_OLD}, 'translated_title'")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute(f"DELETE FROM public.{_PAIRS} WHERE label = 'translated_title'")
    op.execute("UPDATE public.article_duplicate_checks SET rule_version = 2 WHERE rule_version = 3")
    _set_labels(_OLD)
