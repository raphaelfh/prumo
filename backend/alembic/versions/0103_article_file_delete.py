"""Only reviewers may delete an article file (row policy and storage object).

The browser deletes an article file straight through the Supabase client, so the
RLS policies are the only gate. The API's attach and re-parse routes already
require a reviewer-capable role (``ensure_project_reviewer``: manager / reviewer
/ consensus), but ``article_files_delete`` and the storage-object delete policy
both asked only for ``is_project_member``, so a read-only viewer could remove a
file. Both are recreated with ``public.is_project_reviewer`` (same name, same
shape); the storage policy keeps consulting the ``article_files`` row.

``article_files`` carries no INSERT/UPDATE grant for ``authenticated`` (0102
manifest), so its member-only insert/update policies are unreachable and stay.
The storage INSERT/UPDATE policies are left alone.

Downgrade restores the member predicates exactly.

Revision ID: 0103_article_file_delete
Revises: 0102_default_privileges
"""

from alembic import op

# revision identifiers, used by Alembic.
revision = "0103_article_file_delete"
down_revision = "0102_default_privileges"
branch_labels = None
depends_on = None


def _storage_delete(predicate: str) -> str:
    return f"""
    CREATE POLICY "Members can delete article files"
    ON storage.objects FOR DELETE
    USING (
      bucket_id = 'articles' AND
      EXISTS (
        SELECT 1 FROM public.article_files af
        JOIN public.projects p ON p.id = af.project_id
        WHERE af.storage_key = storage.objects.name
        AND public.{predicate}(p.id, auth.uid())
      )
    );
"""


def _swap(predicate: str) -> None:
    op.execute("DROP POLICY IF EXISTS article_files_delete ON public.article_files")
    op.execute(
        "CREATE POLICY article_files_delete ON public.article_files FOR DELETE "
        f"USING (public.{predicate}(project_id, auth.uid()))"
    )
    op.execute('DROP POLICY IF EXISTS "Members can delete article files" ON storage.objects')
    op.execute(_storage_delete(predicate))


def upgrade() -> None:
    _swap("is_project_reviewer")


def downgrade() -> None:
    _swap("is_project_member")
