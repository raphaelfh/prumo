"""Let a waiting duplicate pair carry the label ``translated_title``.

The CHECK of ``article_duplicate_pairs.label`` takes one more value: the title of one record is a
translated title of the other. No rule writes it yet. The rule version that will is 3, and it
comes in a later release, because web and worker do not change over together: a process that
meets a stored label it does not know may fail, so this release teaches every reader first. No
row is changed by the upgrade. A lock it cannot get in 10 seconds fails it and leaves 0117 as it
was.

The downgrade does nothing to the rows while the rule version is 2. It is written for the day
rule version 3 has run, when this file can no longer change. It DELETES the waiting pairs with
the label: the code before this revision fails on them, and relabelling one ``title`` would tell
a person that two titles are the same when they are not. What a person answered is a row of
``article_duplicate_verdicts`` and stays. Checks made by version 3 become checks of version 2, so
that after a new upgrade they read as outdated and the pairs are found again.

Revision ID: 0118_translated_title_label
Revises: 0117_feedback_report_source
Create Date: 2026-12-27
"""

from alembic import op

revision = "0118_translated_title_label"
down_revision = "0117_feedback_report_source"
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
