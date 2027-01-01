"""An article stays in its project; a signed-in person is answered about themselves.

* ``articles.project_id`` does not change, for any role. Nothing in the API moves an article,
  and the page sends the unchanged value with every save, which still saves.
* ``is_project_member``, ``is_project_manager``, ``is_project_reviewer`` and
  ``is_project_arbitrator`` answer a signed-in person (``auth.uid()``) about themselves and
  say no for anybody else. Every policy asks about ``auth.uid()``. The API connects as the
  owner, with no signed-in person, and asks about anybody as before.

No row changes.

Revision ID: 0127_two_rules
Revises: 0126_browser_rights
Create Date: 2027-01-01
"""

from alembic import op

revision = "0127_two_rules"
down_revision = "0126_browser_rights"
branch_labels = None
depends_on = None

# What each helper asks of the membership, beside whose it is.
_HELPERS = {
    "is_project_member": "",
    "is_project_manager": " AND role = 'manager'",
    "is_project_reviewer": " AND role IN ('manager', 'reviewer', 'consensus')",
    "is_project_arbitrator": " AND role IN ('manager', 'consensus')",
}

# One look at the claims for a policy, which asks about the signed-in person.
_SELF_ONLY = """
          IF p_user_id IS DISTINCT FROM auth.uid() AND auth.uid() IS NOT NULL THEN
            RETURN false;
          END IF;"""


def _define_helpers(first: str) -> None:
    """``CREATE OR REPLACE`` keeps the grants."""
    for name, role in _HELPERS.items():
        op.execute(
            f"""
        CREATE OR REPLACE FUNCTION public.{name}(p_project_id uuid, p_user_id uuid)
        RETURNS boolean
        LANGUAGE plpgsql
        STABLE SECURITY DEFINER
        SET search_path = public, pg_catalog
        AS $$
        BEGIN{first}
          RETURN EXISTS (
            SELECT 1 FROM public.project_members
            WHERE project_id = p_project_id AND user_id = p_user_id{role}
          );
        END;
        $$;
            """  # noqa: S608 - fixed names above
        )


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute(
        """
        CREATE FUNCTION public.refuse_article_project_change() RETURNS trigger
        LANGUAGE plpgsql SET search_path = '' AS $$
        BEGIN
          RAISE EXCEPTION 'An article stays in its project' USING ERRCODE = 'check_violation';
        END $$;
        """
    )
    for role in ("PUBLIC", "anon", "authenticated"):
        op.execute(f"REVOKE EXECUTE ON FUNCTION public.refuse_article_project_change() FROM {role}")
    op.execute(
        "CREATE TRIGGER refuse_article_project_change BEFORE UPDATE OF project_id "
        "ON public.articles FOR EACH ROW "
        "WHEN (NEW.project_id IS DISTINCT FROM OLD.project_id) "
        "EXECUTE FUNCTION public.refuse_article_project_change()"
    )
    _define_helpers(_SELF_ONLY)


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    _define_helpers("")
    op.execute("DROP TRIGGER refuse_article_project_change ON public.articles")
    op.execute("DROP FUNCTION public.refuse_article_project_change()")
