"""Close the default privileges, the open trigger functions and three policy-less tables.

A restore (``pg_restore --no-privileges``) and Supabase's default privileges
both hand ``anon`` and ``authenticated`` every new object, so a REVOKE written
into a migration is only as durable as the database it ran on. This revision
removes the source of the drift and the already-known leaks; the privilege
manifest (``app/infrastructure/privileges``) and its apply step keep them shut.

* Default privileges of the migration role in ``public``: no ``anon`` grant on
  new tables, sequences or functions, and no EXECUTE for PUBLIC on new
  functions. ``IN SCHEMA`` cannot revoke the built-in PUBLIC EXECUTE default
  (that entry is global), so that one statement carries no ``IN SCHEMA``.
  ``authenticated`` keeps its default: a new object that needs it is declared in
  the manifest, and the manifest test fails until it is.
* Trigger functions are not RPC endpoints. A trigger fires without any EXECUTE
  grant, yet twelve were executable by PUBLIC or ``authenticated`` (PostgREST
  exposes every executable function), so EXECUTE is revoked from PUBLIC, ``anon``
  and ``authenticated``.
* ``anon`` is closed on tables: every policy names ``authenticated`` or
  ``service_role``, the frontend only calls ``supabase.auth.*`` unauthenticated,
  so nothing reads a table as ``anon`` and the grants only widen the blast
  radius of a restore. ``REVOKE ALL`` on every table that held anything.
* TRUNCATE, TRIGGER, REFERENCES and MAINTAIN are not subject to RLS and no
  client path needs them: revoked from ``authenticated`` (SELECT, INSERT,
  UPDATE and DELETE stay exactly as earlier revisions left them).
* ``alembic_version`` is bookkeeping, not a client surface: revoked from
  ``authenticated`` entirely (``anon`` is covered above).
* ``extraction_attempts``, ``extraction_batches`` and ``extraction_batch_items``
  had RLS on and no policy (denied by default); an explicit ``deny_all`` policy,
  the 0099 shape, says so and satisfies the RLS-coverage gate.

Downgrade restores the Supabase defaults, the previous grants (per table, from
the frozen literals below, which are the 0101 ACLs) and drops the policies. The default-privilege statements act on the role running Alembic.

Revision ID: 0102_default_privileges
Revises: 0101_analysis_roles
"""

from alembic import op

revision = "0102_default_privileges"
down_revision = "0101_analysis_roles"
branch_labels = None
depends_on = None

# Trigger functions that were executable by PUBLIC, anon and authenticated.
_OPEN_TRIGGER_FUNCTIONS = (
    "assert_project_template_has_active_version",
    "assert_workflow_article_coherent",
    "check_attempt_proposal_coordinates",
    "check_extraction_attempt_scope",
    "check_section_parent_repeats",
    "enforce_consensus_override_justification",
    "enforce_extraction_instance_cardinality",
    "set_updated_at",
    "update_updated_at_column",
    "validate_extraction_instance_hierarchy",
    "validate_instance_project_consistency",
)
# Executable by authenticated only.
_AUTHENTICATED_TRIGGER_FUNCTION = "refuse_append_only_change"
_DENY_ALL_TABLES = ("extraction_attempts", "extraction_batch_items", "extraction_batches")
_NO_RLS_PRIVILEGES = ("MAINTAIN", "REFERENCES", "TRIGGER", "TRUNCATE")

# Frozen at 0101: (privileges anon held, the tables holding exactly them).
_ANON_AT_0101 = (
    (
        ("DELETE", "INSERT", "MAINTAIN", "REFERENCES", "SELECT", "TRIGGER", "TRUNCATE", "UPDATE"),
        (
            "alembic_version",
            "article_annotations",
            "article_author_links",
            "article_authors",
            "article_boxes",
            "article_files",
            "article_highlights",
            "article_text_blocks",
            "articles",
            "extraction_consensus_decisions",
            "extraction_evidence",
            "extraction_hitl_configs",
            "extraction_instances",
            "extraction_proposal_records",
            "extraction_published_states",
            "extraction_reviewer_decisions",
            "extraction_reviewer_ready",
            "extraction_reviewer_states",
            "extraction_runs",
            "extraction_template_versions",
            "extraction_templates_global",
            "feedback_attachments",
            "feedback_reports",
            "profiles",
            "project_extraction_templates",
            "project_members",
            "projects",
            "zotero_integrations",
        ),
    ),
    (
        ("MAINTAIN", "REFERENCES", "SELECT", "TRIGGER", "TRUNCATE"),
        ("article_sync_events", "article_sync_runs"),
    ),
    (
        ("DELETE", "INSERT", "MAINTAIN", "REFERENCES", "TRIGGER", "TRUNCATE", "UPDATE"),
        ("extraction_entity_types", "extraction_fields"),
    ),
)
# Frozen at 0101: (the privileges among TRUNCATE, TRIGGER, REFERENCES and MAINTAIN
# that authenticated held, the tables holding exactly them).
_AUTHENTICATED_EXTRAS_AT_0101 = (
    (
        ("MAINTAIN", "REFERENCES", "TRIGGER", "TRUNCATE"),
        (
            "alembic_version",
            "article_annotations",
            "article_author_links",
            "article_authors",
            "article_boxes",
            "article_files",
            "article_highlights",
            "article_sync_events",
            "article_sync_runs",
            "article_text_blocks",
            "articles",
            "extraction_consensus_decisions",
            "extraction_entity_types",
            "extraction_evidence",
            "extraction_fields",
            "extraction_hitl_configs",
            "extraction_instances",
            "extraction_proposal_records",
            "extraction_published_states",
            "extraction_reviewer_decisions",
            "extraction_reviewer_ready",
            "extraction_reviewer_states",
            "extraction_runs",
            "extraction_template_versions",
            "extraction_templates_global",
            "feedback_attachments",
            "feedback_reports",
            "profiles",
            "project_extraction_templates",
            "project_members",
            "projects",
            "zotero_integrations",
        ),
    ),
    (
        ("MAINTAIN",),
        ("external_selections", "studies", "study_overlap_flags", "study_reports"),
    ),
)


def _tables(names: tuple[str, ...]) -> str:
    return ", ".join(f'public."{name}"' for name in names)


def upgrade() -> None:
    for kind in ("TABLES", "SEQUENCES", "FUNCTIONS"):
        op.execute(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON {kind} FROM anon")
    op.execute("ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC")

    for fn in (*_OPEN_TRIGGER_FUNCTIONS, _AUTHENTICATED_TRIGGER_FUNCTION):
        op.execute(f"REVOKE ALL ON FUNCTION public.{fn}() FROM PUBLIC, anon, authenticated")
    op.execute("REVOKE ALL ON TABLE public.alembic_version FROM authenticated")

    for _, names in _ANON_AT_0101:
        op.execute(f"REVOKE ALL ON TABLE {_tables(names)} FROM anon")
    for _, names in _AUTHENTICATED_EXTRAS_AT_0101:
        op.execute(
            f"REVOKE {', '.join(_NO_RLS_PRIVILEGES)} ON TABLE {_tables(names)} FROM authenticated"
        )

    for table in _DENY_ALL_TABLES:
        op.execute(f'CREATE POLICY "deny_all" ON "public"."{table}" FOR ALL USING (false);')


def downgrade() -> None:
    for table in _DENY_ALL_TABLES:
        op.execute(f'DROP POLICY "deny_all" ON "public"."{table}";')

    for privileges, names in _AUTHENTICATED_EXTRAS_AT_0101:
        op.execute(f"GRANT {', '.join(privileges)} ON TABLE {_tables(names)} TO authenticated")
    for privileges, names in _ANON_AT_0101:
        op.execute(f"GRANT {', '.join(privileges)} ON TABLE {_tables(names)} TO anon")
    op.execute("GRANT ALL ON TABLE public.alembic_version TO authenticated")
    for fn in _OPEN_TRIGGER_FUNCTIONS:
        op.execute(f"GRANT EXECUTE ON FUNCTION public.{fn}() TO PUBLIC, anon, authenticated")
    op.execute(
        f"GRANT EXECUTE ON FUNCTION public.{_AUTHENTICATED_TRIGGER_FUNCTION}() TO authenticated"
    )

    op.execute("ALTER DEFAULT PRIVILEGES GRANT EXECUTE ON FUNCTIONS TO PUBLIC")
    for kind in ("TABLES", "SEQUENCES", "FUNCTIONS"):
        op.execute(f"ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON {kind} TO anon")
