"""Enter every article in title/abstract screening, and every kept record in full text.

Two triggers create the assignments from now on, and two statements create the missing ones
for the rows that exist. Nobody enrolls or sends any more, so ``enrolled_by`` stays null.

``enter_title_abstract`` runs for each article inserted or moved to another project, whoever
writes it: the API, an import, the browser through PostgREST. It is SECURITY DEFINER because
``authenticated`` has no right on ``screening_assignments`` (deny-all); it runs after the
article's own RLS check and uses only the row's id and project. A plain edit that sends the
same project does nothing. An article moved back finds its old assignment, and its answers.

``enter_full_text`` runs for each include or maybe, an answer or a ruling, at title/abstract.
It does not wait for the outcome: two answers in agreement become one when five minutes pass,
with no write. A full-text assignment is read only while its record is kept, so an early one
shows nowhere. It is SECURITY INVOKER: only the API writes those two tables.

No client role may execute either function. The backfill covers removed duplicates too, so a
restored record is back in the queue, and an include that was taken back, which shows nowhere.

It runs in one transaction. The triggers come first: their locks hold new writes until the
commit, so no article falls between them and the backfill. A lock it cannot get in 10 seconds
fails it, and with it every migration of the same ``alembic upgrade``, which is one transaction.

The downgrade drops the triggers and the functions and keeps every row: an assignment carries
its answers with it, and which ones the triggers made is not recorded. Upgrading again adds
only what is missing.

Revision ID: 0113_screening_entry
Revises: 0112_search_strategies
"""

from alembic import op

revision = "0113_screening_entry"
down_revision = "0112_search_strategies"
branch_labels = None
depends_on = None

_KEPT_TABLES = ("screening_decisions", "screening_arbitrations")


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")

    op.execute(
        """
        CREATE FUNCTION public.enter_title_abstract() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
        BEGIN
          INSERT INTO public.screening_assignments (project_id, article_id, phase)
          VALUES (NEW.project_id, NEW.id, 'title_abstract')
          ON CONFLICT (project_id, article_id, phase) DO NOTHING;
          RETURN NULL;
        END $$
        """
    )
    op.execute(
        """
        CREATE FUNCTION public.enter_full_text() RETURNS trigger
        LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
        BEGIN
          INSERT INTO public.screening_assignments (project_id, article_id, phase)
          SELECT a.project_id, a.article_id, 'full_text' FROM public.screening_assignments a
          WHERE a.id = NEW.assignment_id AND a.phase = 'title_abstract'
          ON CONFLICT (project_id, article_id, phase) DO NOTHING;
          RETURN NULL;
        END $$
        """
    )
    op.execute(
        "REVOKE ALL ON FUNCTION public.enter_title_abstract(), public.enter_full_text() "
        "FROM PUBLIC, anon, authenticated"
    )

    op.execute(
        "CREATE TRIGGER trg_articles_enter_title_abstract "
        "AFTER INSERT OR UPDATE OF project_id ON public.articles "
        "FOR EACH ROW EXECUTE FUNCTION public.enter_title_abstract()"
    )
    for table in _KEPT_TABLES:
        op.execute(
            f"CREATE TRIGGER trg_{table}_enter_full_text "
            f"AFTER INSERT ON public.{table} FOR EACH ROW "
            "WHEN (NEW.decision IN ('include', 'maybe')) "
            "EXECUTE FUNCTION public.enter_full_text()"
        )

    op.execute(
        """
        INSERT INTO public.screening_assignments (project_id, article_id, phase)
        SELECT project_id, id, 'title_abstract' FROM public.articles
        ON CONFLICT (project_id, article_id, phase) DO NOTHING
        """
    )
    # OFFSET 0 as in app/repositories/row_lookup.py: one index lookup for each assignment,
    # since the statistics do not know the rows just written.
    op.execute(
        """
        INSERT INTO public.screening_assignments (project_id, article_id, phase)
        SELECT a.project_id, a.article_id, 'full_text' FROM public.screening_assignments a
        WHERE a.phase = 'title_abstract' AND (
          EXISTS (SELECT 1 FROM public.screening_decisions d
                  WHERE d.assignment_id = a.id AND d.decision IN ('include', 'maybe') OFFSET 0)
          OR EXISTS (SELECT 1 FROM public.screening_arbitrations r
                     WHERE r.assignment_id = a.id AND r.decision IN ('include', 'maybe') OFFSET 0))
        ON CONFLICT (project_id, article_id, phase) DO NOTHING
        """
    )


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    for table in _KEPT_TABLES:
        op.execute(f"DROP TRIGGER trg_{table}_enter_full_text ON public.{table}")
    op.execute("DROP TRIGGER trg_articles_enter_title_abstract ON public.articles")
    op.execute("DROP FUNCTION public.enter_full_text()")
    op.execute("DROP FUNCTION public.enter_title_abstract()")
