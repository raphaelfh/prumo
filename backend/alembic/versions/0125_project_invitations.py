"""Create ``project_invitations`` and give the team one door.

An invitation binds a project and a role to an email address. It holds no secret: only a
signed-in person whose confirmed ``auth.users`` email equals it may see or answer it. It
never says whether the address has an account, so ``find_user_id_by_email``, which did, is
dropped.

At most one invitation per project and address is neither accepted nor cancelled
(``uq_project_invitations_open``). Inviting the address again renews that row.

The API is the only writer of the team:

* ``project_invitations`` has RLS on with no policy, and ``anon`` and ``authenticated`` have
  no privilege.
* ``authenticated`` loses INSERT, UPDATE and DELETE on ``project_members``. A write that RLS
  filters to zero rows reads as a success in PostgREST, which told a reviewer "Role changed"
  when nothing had. The policies stay as the floor under any future grant.

``get_project_members`` ran as its owner and checked nothing, so any signed-in person who
knew a project's id could read its members' email addresses, somebody who left it included.
It now answers members only.

``create_project_with_member`` runs as its owner too and takes the person who will own the
project. A signed-in person could name somebody else, and so give them a project and a manager
seat they never accepted. It now refuses that. The app names nobody; without a signed-in person
(the service role) any owner is taken, as before.

No row changes. The downgrade drops every invitation; memberships stay.

Revision ID: 0125_project_invitations
Revises: 0124_ai_only
Create Date: 2027-01-01
"""

import sqlalchemy as sa
from sqlalchemy.dialects.postgresql import ENUM
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from alembic import op

revision = "0125_project_invitations"
down_revision = "0124_ai_only"
branch_labels = None
depends_on = None

_TABLE = "project_invitations"


def _link(column: str, target: str) -> sa.Column:
    return sa.Column(
        column,
        PG_UUID(as_uuid=True),
        sa.ForeignKey(f"public.{target}.id", ondelete="CASCADE", name=f"{_TABLE}_{column}_fkey"),
        nullable=False,
    )


def _moment(name: str) -> sa.Column:
    return sa.Column(name, sa.DateTime(timezone=True))


# CREATE OR REPLACE drops a setting it does not repeat: both functions keep the search_path of 0008.
def _members_function(only_members: str) -> str:
    return f"""
        CREATE OR REPLACE FUNCTION public.get_project_members(p_project_id uuid)
        RETURNS TABLE(id uuid, user_id uuid, role public.project_member_role, permissions jsonb,
                      created_at timestamptz, user_email text, user_full_name text,
                      user_avatar_url text)
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = public, pg_catalog
        AS $fn$
        BEGIN
          RETURN QUERY
          SELECT pm.id, pm.user_id, pm.role, pm.permissions, pm.created_at,
                 u.email::text, p.full_name::text, p.avatar_url::text
          FROM project_members pm
          JOIN auth.users u ON u.id = pm.user_id
          LEFT JOIN profiles p ON p.id = pm.user_id
          WHERE pm.project_id = p_project_id{only_members};
        END;
        $fn$;
    """


# ``auth.uid()`` is NULL for the service role and for a direct connection.
_ONLY_FOR_YOURSELF = """
          IF auth.uid() IS NOT NULL AND p_created_by IS DISTINCT FROM auth.uid() THEN
            RAISE EXCEPTION 'forbidden: you create a project only for yourself'
              USING ERRCODE = '42501';
          END IF;
"""


def _create_project_function(guard: str) -> str:
    return f"""
        CREATE OR REPLACE FUNCTION public.create_project_with_member(
          p_name text,
          p_description text DEFAULT NULL::text,
          p_review_type public.review_type DEFAULT 'other'::public.review_type,
          p_created_by uuid DEFAULT auth.uid()
        )
        RETURNS uuid
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = public, pg_catalog
        AS $$
        DECLARE
          v_project_id uuid;
          BEGIN{guard}
          INSERT INTO projects (name, description, review_type, created_by_id)
          VALUES (p_name, p_description, p_review_type, p_created_by) RETURNING id
          INTO v_project_id;

          INSERT INTO project_members (project_id, user_id, role)
          VALUES (v_project_id, p_created_by, 'manager');

          RETURN v_project_id;
          END;
        $$;
    """


def upgrade() -> None:
    # The app upgrades at boot: a stuck session must fail that at once, not hang it.
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.create_table(
        _TABLE,
        sa.Column(
            "id",
            PG_UUID(as_uuid=True),
            primary_key=True,
            server_default=sa.text("gen_random_uuid()"),
        ),
        _link("project_id", "projects"),
        sa.Column("email", sa.Text(), nullable=False),
        sa.Column("role", ENUM(name="project_member_role", create_type=False), nullable=False),
        _link("invited_by", "profiles"),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        _moment("accepted_at"),
        _moment("declined_at"),
        _moment("cancelled_at"),
        # SHORT names: the "ck" convention expands them to ck_<table>_<name>.
        sa.CheckConstraint("email = lower(email)", name="email_lowercase"),
        sa.CheckConstraint("num_nonnulls(accepted_at, cancelled_at) <= 1", name="one_end"),
        schema="public",
    )
    op.create_index(
        "uq_project_invitations_open",
        _TABLE,
        ["project_id", "email"],
        unique=True,
        schema="public",
        postgresql_where=sa.text("accepted_at IS NULL AND cancelled_at IS NULL"),
    )
    for column in ("project_id", "invited_by", "email"):
        op.create_index(f"ix_{_TABLE}_{column}", _TABLE, [column], schema="public")
    op.execute(f"ALTER TABLE public.{_TABLE} ENABLE ROW LEVEL SECURITY;")
    op.execute(f"REVOKE ALL ON public.{_TABLE} FROM anon, authenticated;")

    op.execute("REVOKE INSERT, UPDATE, DELETE ON public.project_members FROM authenticated;")
    op.execute(_members_function(" AND public.is_project_member(p_project_id, auth.uid())"))
    op.execute(_create_project_function(_ONLY_FOR_YOURSELF))
    op.execute("DROP FUNCTION public.find_user_id_by_email(text, uuid);")


def downgrade() -> None:
    op.execute("SET LOCAL lock_timeout = '10s'")
    op.execute(
        """
        CREATE FUNCTION public.find_user_id_by_email(p_email text, p_project_id uuid)
        RETURNS uuid
        LANGUAGE plpgsql
        SECURITY DEFINER
        SET search_path = public, pg_catalog
        AS $fn$
        BEGIN
          IF NOT public.is_project_manager(p_project_id, auth.uid()) THEN
            RAISE EXCEPTION 'forbidden: caller is not a manager of the target project'
              USING ERRCODE = '42501';
          END IF;
          RETURN (
            SELECT id FROM auth.users WHERE email = p_email LIMIT 1
          );
        END;
        $fn$;
        """
    )
    op.execute(
        "REVOKE EXECUTE ON FUNCTION public.find_user_id_by_email(text, uuid) FROM PUBLIC, anon;"
    )
    op.execute(
        "GRANT EXECUTE ON FUNCTION public.find_user_id_by_email(text, uuid) TO authenticated;"
    )
    op.execute(_members_function(""))
    op.execute(_create_project_function(""))
    op.execute("GRANT INSERT, UPDATE, DELETE ON public.project_members TO authenticated;")
    op.drop_table(_TABLE, schema="public")
