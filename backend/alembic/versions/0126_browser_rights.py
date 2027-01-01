"""The browser holds only the rights it uses; the API is the only door to the rest.

``authenticated`` is the role of a browser that talks to PostgREST. The rule:

* a table the browser does not write holds no write right for it;
* where the browser writes some columns, it holds those columns and no other;
* answers, rulings, runs and published values are read through the API only, which decides
  what each person may see of a colleague's work.

The policies stay as the floor under any future grant. The API connects as the owner and is
not affected. The rights that remain, each with its reason, are listed in
``tests/integration/test_browser_rights.py``.

``calculate_model_progress`` has no caller left and is dropped.

No row changes.

Revision ID: 0126_browser_rights
Revises: 0125_project_invitations
Create Date: 2027-01-01
"""

from alembic import op

revision = "0126_browser_rights"
down_revision = "0125_project_invitations"
branch_labels = None
depends_on = None

_WRITES = "INSERT, UPDATE, DELETE"

# Tables that lose every write right.
_NO_WRITES = (
    "article_annotations",
    "article_author_links",
    "article_authors",
    "article_boxes",
    "article_highlights",
    "extraction_hitl_configs",
    "extraction_reviewer_ready",
    "extraction_runs",
    "extraction_template_versions",
    "extraction_templates_global",
    "feedback_attachments",
    "feedback_reports",
)
# Tables that held DELETE only, and lose it.
_NO_DELETE = ("extraction_entity_types", "extraction_fields")
# Tables the API alone reads.
_API_READS = (
    "extraction_consensus_decisions",
    "extraction_evidence",
    "extraction_proposal_records",
    "extraction_published_states",
    "extraction_reviewer_decisions",
    "extraction_reviewer_ready",
    "extraction_reviewer_states",
    "extraction_runs",
)
# What the article form saves. Where a record came from is set once, when it is added.
_ARTICLE_COLUMNS = (
    "project_id",
    "title",
    "abstract",
    "authors",
    "publication_year",
    "publication_month",
    "publication_day",
    "journal_title",
    "journal_issn",
    "journal_eissn",
    "journal_publisher",
    "volume",
    "issue",
    "pages",
    "doi",
    "pmid",
    "pmcid",
    "arxiv_id",
    "pii",
    "keywords",
    "mesh_terms",
    "url_landing",
    "url_pdf",
    "language",
    "article_type",
    "publication_status",
    "study_design",
    "conflicts_of_interest",
    "data_availability",
    "open_access",
    "license",
)
_ARTICLE_ORIGIN = ("ingestion_source", "source_lineage", "sync_state")

_PROGRESS = "public.calculate_model_progress(uuid, uuid)"


def _tables(names: tuple[str, ...]) -> str:
    return ", ".join(f"public.{name}" for name in names)


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute(f"REVOKE {_WRITES} ON TABLE {_tables(_NO_WRITES)} FROM authenticated")
    op.execute(f"REVOKE DELETE ON TABLE {_tables(_NO_DELETE)} FROM authenticated")
    op.execute(f"REVOKE SELECT ON TABLE {_tables(_API_READS)} FROM authenticated")
    # A page opened before this release still removes an entry here; the policy lets managers only.
    op.execute("REVOKE INSERT, UPDATE ON TABLE public.extraction_instances FROM authenticated")

    op.execute(f"REVOKE {_WRITES} ON TABLE public.profiles FROM authenticated")
    op.execute("GRANT UPDATE (full_name, avatar_url) ON TABLE public.profiles TO authenticated")
    op.execute(f"REVOKE {_WRITES} ON TABLE public.zotero_integrations FROM authenticated")
    op.execute("GRANT UPDATE (is_active) ON TABLE public.zotero_integrations TO authenticated")
    op.execute(f"REVOKE {_WRITES} ON TABLE public.articles FROM authenticated")
    form = ", ".join(_ARTICLE_COLUMNS)
    added = ", ".join((*_ARTICLE_COLUMNS, *_ARTICLE_ORIGIN))
    op.execute(f"GRANT INSERT ({added}), UPDATE ({form}) ON TABLE public.articles TO authenticated")

    op.execute(f"DROP FUNCTION {_PROGRESS}")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    # The body of 0022, the last one it had.
    op.execute("""
        CREATE FUNCTION public.calculate_model_progress(p_article_id uuid, p_model_id uuid)
        RETURNS TABLE(completed_fields integer, total_fields integer, percentage numeric)
        LANGUAGE plpgsql STABLE
        SECURITY DEFINER
        SET search_path = public, pg_temp
        AS $$
        BEGIN
            RETURN QUERY
            WITH model_instances AS (
                SELECT id, entity_type_id
                FROM public.extraction_instances
                WHERE article_id = p_article_id
                  AND (id = p_model_id OR parent_instance_id = p_model_id)
            ),
            active_run AS (
                SELECT r.id
                FROM public.extraction_runs r
                WHERE r.article_id = p_article_id
                  AND r.template_id = (
                      SELECT template_id
                      FROM public.extraction_instances
                      WHERE id = p_model_id
                  )
                  AND r.stage <> 'cancelled'
                ORDER BY r.created_at DESC
                LIMIT 1
            ),
            field_universe AS (
                SELECT mi.id AS instance_id, ef.id AS field_id
                FROM model_instances mi
                JOIN public.extraction_fields ef ON ef.entity_type_id = mi.entity_type_id
            ),
            filled AS (
                SELECT fu.instance_id, fu.field_id
                FROM field_universe fu
                WHERE EXISTS (
                    SELECT 1
                    FROM public.extraction_published_states ps
                    WHERE ps.instance_id = fu.instance_id
                      AND ps.field_id = fu.field_id
                      AND ps.value IS NOT NULL
                )
                OR EXISTS (
                    SELECT 1
                    FROM public.extraction_reviewer_states rs
                    JOIN public.extraction_reviewer_decisions rd
                        ON rd.id = rs.current_decision_id
                    WHERE rs.instance_id = fu.instance_id
                      AND rd.field_id = fu.field_id
                      AND rd.decision <> 'reject'
                      AND rs.run_id = (SELECT id FROM active_run)
                )
            )
            SELECT
                (SELECT COUNT(*)::integer FROM filled)         AS completed_fields,
                (SELECT COUNT(*)::integer FROM field_universe) AS total_fields,
                CASE
                    WHEN (SELECT COUNT(*) FROM field_universe) = 0
                        THEN 0::numeric
                    ELSE ROUND(
                        (SELECT COUNT(*) FROM filled)::numeric * 100.0
                            / (SELECT COUNT(*) FROM field_universe)::numeric,
                        2
                    )
                END AS percentage;
        END;
        $$;
    """)
    op.execute(f"REVOKE EXECUTE ON FUNCTION {_PROGRESS} FROM PUBLIC")
    op.execute(f"REVOKE EXECUTE ON FUNCTION {_PROGRESS} FROM anon")
    op.execute(f"GRANT EXECUTE ON FUNCTION {_PROGRESS} TO authenticated, service_role")

    # A table revoke drops its column grants too, so the columns go before the table returns.
    for table in ("articles", "zotero_integrations", "profiles"):
        op.execute(f"REVOKE {_WRITES} ON TABLE public.{table} FROM authenticated")
        op.execute(f"GRANT {_WRITES} ON TABLE public.{table} TO authenticated")
    op.execute("GRANT INSERT, UPDATE ON TABLE public.extraction_instances TO authenticated")
    op.execute(f"GRANT SELECT ON TABLE {_tables(_API_READS)} TO authenticated")
    op.execute(f"GRANT DELETE ON TABLE {_tables(_NO_DELETE)} TO authenticated")
    op.execute(f"GRANT {_WRITES} ON TABLE {_tables(_NO_WRITES)} TO authenticated")
