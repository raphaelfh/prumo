"""Only reviewers may write an article file (row delete, storage insert/update/delete).

The browser reads, uploads, overwrites and deletes article files straight
through the Supabase client, so the RLS policies are the only gate. The API's
attach and re-parse routes already require a reviewer-capable role
(``ensure_project_reviewer``: manager / reviewer / consensus), but the policies
asked less:

* ``article_files_delete`` and the storage DELETE policy asked only for
  ``is_project_member``: a read-only viewer could remove a file.
* The storage UPDATE policy asked only for ``is_project_member``: a viewer could
  overwrite the bytes of an existing file.
* The storage INSERT policy asked only for ``auth.uid() IS NOT NULL``: any
  signed-in user, a non-member included, could plant an object under any
  ``{project}/{article}/...`` key, and a viewer's upload left an orphan.

All four are recreated with ``public.is_project_reviewer`` (same names). The
INSERT check reads the project from the key: the first path segment of an
object in the ``articles`` bucket is always the project uuid (every browser
writer builds the key with ``generateStorageKey(projectId, ...)`` and the
register route checks the ``{project}/{article}/`` prefix; server-side writers,
Zotero import, the seed and the export jobs, use the service role and bypass
RLS). A first segment that is not a uuid is refused by the policy itself: the
regex guards the cast, so a malformed key is an ordinary RLS refusal, never a
SQL error. The UPDATE and DELETE policies keep consulting the ``article_files``
row.

``article_files`` carries no INSERT/UPDATE grant for ``authenticated`` (0102
manifest), so its member-only insert/update policies are unreachable and stay.

Upgrade ends with a post-condition: exactly one policy per command for this
bucket on ``storage.objects`` and exactly one DELETE policy on
``public.article_files``. A differently named policy left behind in an
environment would OR with the new one and silently reopen the write, so it
fails the deploy instead.

Downgrade restores the 0003 / 0102 predicates exactly.

Revision ID: 0103_article_file_reviewer_rls
Revises: 0102_default_privileges
"""

from alembic import op

# revision identifiers, used by Alembic.
revision = "0103_article_file_reviewer_rls"
down_revision = "0102_default_privileges"
branch_labels = None
depends_on = None

_ROW_PREDICATE = """
      bucket_id = 'articles' AND
      EXISTS (
        SELECT 1 FROM public.article_files af
        JOIN public.projects p ON p.id = af.project_id
        WHERE af.storage_key = storage.objects.name
        AND public.{predicate}(p.id, auth.uid())
      )
"""

_PROJECT_KEY_REVIEWER = """
      bucket_id = 'articles' AND
      CASE
        WHEN name ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/'
        THEN public.is_project_reviewer(split_part(name, '/', 1)::uuid, auth.uid())
        ELSE false
      END
"""

_POSTCONDITION = """
DO $$
DECLARE
  cmd_name text;
  n integer;
BEGIN
  FOREACH cmd_name IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE'] LOOP
    SELECT count(*) INTO n FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND cmd IN (cmd_name, 'ALL')
      AND (coalesce(qual, '') || coalesce(with_check, '')) LIKE '%''articles''%';
    IF n <> 1 THEN
      RAISE EXCEPTION 'storage.objects: % policies for % on the articles bucket, expected 1',
        n, cmd_name;
    END IF;
  END LOOP;
  SELECT count(*) INTO n FROM pg_policies
  WHERE schemaname = 'public' AND tablename = 'article_files'
    AND cmd IN ('DELETE', 'ALL');
  IF n <> 1 THEN
    RAISE EXCEPTION 'public.article_files: % DELETE policies, expected 1', n;
  END IF;
END
$$;
"""


def _recreate(name: str, command: str, clause: str, body: str) -> None:
    op.execute(f'DROP POLICY IF EXISTS "{name}" ON storage.objects')
    op.execute(f'CREATE POLICY "{name}" ON storage.objects FOR {command} {clause} ({body})')


def _row_policies(predicate: str) -> None:
    body = _ROW_PREDICATE.format(predicate=predicate)
    _recreate("Members can update article files", "UPDATE", "USING", body)
    _recreate("Members can delete article files", "DELETE", "USING", body)
    op.execute("DROP POLICY IF EXISTS article_files_delete ON public.article_files")
    op.execute(
        "CREATE POLICY article_files_delete ON public.article_files FOR DELETE "
        f"USING (public.{predicate}(project_id, auth.uid()))"
    )


def upgrade() -> None:
    _row_policies("is_project_reviewer")
    _recreate(
        "Authenticated users can upload article files",
        "INSERT",
        "WITH CHECK",
        _PROJECT_KEY_REVIEWER,
    )
    op.execute(_POSTCONDITION)


def downgrade() -> None:
    _row_policies("is_project_member")
    _recreate(
        "Authenticated users can upload article files",
        "INSERT",
        "WITH CHECK",
        "\n      bucket_id = 'articles' AND\n      auth.uid() IS NOT NULL\n    ",
    )
