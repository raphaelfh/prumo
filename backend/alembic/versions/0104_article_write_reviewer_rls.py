"""Only reviewers may write article rows, PDF marks, author links, runs and instances.

Same class of gap 0103 closed for article files: these tables hold an
INSERT/UPDATE/DELETE grant for ``authenticated`` (0102 manifest) and their write
policies asked only for membership, so a read-only viewer could write straight
through PostgREST and skip the API's ``ensure_project_reviewer``:

* ``articles`` (INSERT, UPDATE): the article form writes them through the
  Supabase client; the form's Save and the Add entry points are gated by
  ``canEditArticles``. DELETE already needs a manager.
* ``article_annotations``, ``article_boxes``, ``article_highlights`` (INSERT,
  UPDATE, DELETE): rows of the PDF viewer, readable by every member, so a
  viewer's write is visible to every reviewer.
* ``article_author_links`` (INSERT, UPDATE, DELETE) and ``article_authors``
  (UPDATE): author metadata of an article. ``article_author_links`` carried a
  hand-rolled ``project_members`` join, a second copy of the membership
  predicate; it now asks the helper. ``article_authors`` DELETE already needs a
  manager.
* ``extraction_runs`` and ``extraction_instances`` (INSERT, UPDATE): the API
  creates a run (``POST /runs``) and an entry (``POST /instances``,
  ``PATCH /instances/{id}``) only for ``ensure_project_reviewer``. Instance
  DELETE already needs a manager; a run has no DELETE policy.

All are recreated with ``public.is_project_reviewer`` (manager / reviewer /
consensus; false for viewer), under the same names and with the same shape.
SELECT policies stay member-level. The backend connects with a role that
bypasses RLS, so the API is unaffected.

Left unchanged on purpose: ``article_files`` INSERT/UPDATE, ``article_text_blocks``
and the ``extraction_*`` child tables (evidence, proposal records, decisions,
states) still carry member-level write policies, but ``authenticated`` holds no
grant that reaches them (0102 manifest), so they are unreachable from a client
role.

Upgrade ends with a post-condition: for every touched table and command the
exact policy count, and no write policy left that asks for plain membership. A
differently named policy left behind in an environment would OR with the new one
and silently reopen the write, so it fails the deploy instead.

Every policy keeps the role list it had (``TO authenticated`` on the
``article_author_links`` trio and ``article_authors_update``, PUBLIC on the
rest). Every INSERT and UPDATE policy states a WITH CHECK with the same
reviewer predicate, so a row cannot be re-pointed to a project the caller is not
a reviewer of; the post-condition requires it.

Downgrade restores the baseline predicates, role lists and WITH CHECK presence
(``is_project_member``, and the raw ``project_members`` join on
``article_author_links``). The predicate text is rebuilt, so it is semantically
equal to the baseline, not byte-identical.

Known limit: a caller who is a reviewer of BOTH projects can still move a row by
changing its ``project_id``; no trigger guards that.

Revision ID: 0104_article_write_reviewer_rls
Revises: 0103_article_file_reviewer_rls
"""

from alembic import op

# revision identifiers, used by Alembic.
revision = "0104_article_write_reviewer_rls"
down_revision = "0103_article_file_reviewer_rls"
branch_labels = None
depends_on = None

# {pred} is a ``public`` helper name taking (project_id, auth.uid()).
_ARTICLE_OF = (
    "EXISTS (SELECT 1 FROM public.articles WHERE articles.id = {table}.article_id "
    "AND public.{pred}(articles.project_id, auth.uid()))"
)
_OWN_PROJECT = "public.{pred}(project_id, auth.uid())"
_AUTHOR_OF = (
    "EXISTS (SELECT 1 FROM public.article_author_links aal "
    "JOIN public.articles a ON a.id = aal.article_id "
    "WHERE aal.author_id = article_authors.id AND public.{pred}(a.project_id, auth.uid()))"
)
# The baseline copy of the membership predicate on article_author_links.
_LINK_RAW_MEMBER = (
    "EXISTS (SELECT 1 FROM public.articles a "
    "JOIN public.project_members pm ON pm.project_id = a.project_id "
    "WHERE a.id = article_author_links.article_id AND pm.user_id = auth.uid())"
)

# (table, policy, command, USING template, WITH CHECK on upgrade, WITH CHECK on
# downgrade, role clause). The downgrade check differs only where the baseline
# policy had none.
_PDF_MARKS = ("article_annotations", "article_boxes", "article_highlights")
_Policy = tuple[str, str, str, str | None, str | None, str | None, str]
_POLICIES: list[_Policy] = []
for _t in _PDF_MARKS:
    _a = _ARTICLE_OF.replace("{table}", _t)
    _POLICIES += [
        (_t, f"{_t}_insert", "INSERT", None, _a, _a, ""),
        (_t, f"{_t}_update", "UPDATE", _a, _a, None, ""),
        (_t, f"{_t}_delete", "DELETE", _a, None, None, ""),
    ]
_POLICIES += [
    ("articles", "articles_insert", "INSERT", None, _OWN_PROJECT, _OWN_PROJECT, ""),
    ("articles", "articles_update", "UPDATE", _OWN_PROJECT, _OWN_PROJECT, _OWN_PROJECT, ""),
    (
        "extraction_instances",
        "extraction_instances_insert",
        "INSERT",
        None,
        _OWN_PROJECT,
        _OWN_PROJECT,
        "",
    ),
    (
        "extraction_instances",
        "extraction_instances_update",
        "UPDATE",
        _OWN_PROJECT,
        _OWN_PROJECT,
        None,
        "",
    ),
    ("extraction_runs", "extraction_runs_insert", "INSERT", None, _OWN_PROJECT, _OWN_PROJECT, ""),
    ("extraction_runs", "extraction_runs_update", "UPDATE", _OWN_PROJECT, _OWN_PROJECT, None, ""),
    (
        "article_authors",
        "article_authors_update",
        "UPDATE",
        _AUTHOR_OF,
        _AUTHOR_OF,
        None,
        "TO authenticated",
    ),
]

# article_author_links differs between the two directions: the baseline used the
# raw join, the new policy asks the helper. Baseline roles: TO authenticated.
_LINK_NEW = _ARTICLE_OF.replace("{table}", "article_author_links")
_LINK_POLICIES = [
    ("article_author_links_insert", "INSERT", None, "check"),
    ("article_author_links_update", "UPDATE", "using", "check"),
    ("article_author_links_delete", "DELETE", "using", None),
]

# Expected policy count per (table, command), the touched tables only. DELETE on
# articles / extraction_instances / article_authors is a manager policy that
# stays; extraction_runs has none; article_authors has no INSERT policy.
_EXPECTED = {
    **{(t, c): 1 for t in _PDF_MARKS for c in ("INSERT", "UPDATE", "DELETE")},
    **{("article_author_links", c): 1 for c in ("INSERT", "UPDATE", "DELETE")},
    ("article_authors", "INSERT"): 0,
    ("article_authors", "UPDATE"): 1,
    ("article_authors", "DELETE"): 1,
    ("articles", "INSERT"): 1,
    ("articles", "UPDATE"): 1,
    ("articles", "DELETE"): 1,
    ("extraction_instances", "INSERT"): 1,
    ("extraction_instances", "UPDATE"): 1,
    ("extraction_instances", "DELETE"): 1,
    ("extraction_runs", "INSERT"): 1,
    ("extraction_runs", "UPDATE"): 1,
    ("extraction_runs", "DELETE"): 0,
}


def _postcondition() -> str:
    expected = ", ".join(f"('{t}', '{c}', {n})" for (t, c), n in sorted(_EXPECTED.items()))
    return f"""
DO $$
DECLARE
  r record;
  n integer;
BEGIN
  FOR r IN SELECT * FROM (VALUES {expected}) AS e(tbl, cmd_name, want) LOOP
    SELECT count(*) INTO n FROM pg_policies
    WHERE schemaname = 'public' AND tablename = r.tbl
      AND cmd IN (r.cmd_name, 'ALL');
    IF n <> r.want THEN
      RAISE EXCEPTION 'public.%: % % policies, expected %', r.tbl, n, r.cmd_name, r.want;
    END IF;
  END LOOP;
  SELECT count(*) INTO n FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN (SELECT tbl FROM (VALUES {", ".join(f"('{t}')" for t in sorted({t for t, _ in _EXPECTED}))}) AS t(tbl))
    AND cmd <> 'SELECT'
    AND (coalesce(qual, '') || coalesce(with_check, '')) ~ 'is_project_member|project_members';
  IF n <> 0 THEN
    RAISE EXCEPTION 'article write policies still asking for plain membership: %', n;
  END IF;
  SELECT count(*) INTO n FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename IN ({", ".join(f"'{t}'" for t in sorted({t for t, _ in _EXPECTED}))})
    AND cmd IN ('INSERT', 'UPDATE')
    AND with_check IS NULL;
  IF n <> 0 THEN
    RAISE EXCEPTION 'article INSERT/UPDATE policies without a WITH CHECK: %', n;
  END IF;
END
$$;
"""


def _create(
    table: str,
    name: str,
    command: str,
    using: str | None,
    check: str | None,
    roles: str,
) -> None:
    op.execute(f'DROP POLICY IF EXISTS "{name}" ON public.{table}')
    clauses = []
    if using is not None:
        clauses.append(f"USING ({using})")
    if check is not None:
        clauses.append(f"WITH CHECK ({check})")
    op.execute(
        f'CREATE POLICY "{name}" ON public.{table} FOR {command} {roles} ' + " ".join(clauses)
    )


def _apply(pred: str, link_predicate: str, *, upgrading: bool) -> None:
    for table, name, command, using, up_check, down_check, roles in _POLICIES:
        check = up_check if upgrading else down_check
        _create(
            table,
            name,
            command,
            using.replace("{pred}", pred) if using else None,
            check.replace("{pred}", pred) if check else None,
            roles,
        )
    for name, command, using, check in _LINK_POLICIES:
        _create(
            "article_author_links",
            name,
            command,
            link_predicate if using else None,
            link_predicate if check else None,
            "TO authenticated",
        )


def upgrade() -> None:
    _apply(
        "is_project_reviewer",
        _LINK_NEW.replace("{pred}", "is_project_reviewer"),
        upgrading=True,
    )
    op.execute(_postcondition())


def downgrade() -> None:
    _apply("is_project_member", _LINK_RAW_MEMBER, upgrading=False)
