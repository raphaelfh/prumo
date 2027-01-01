// frontend/services/articlesService.ts
/**
 * Articles service — IO for article CRUD, file management, storage
 * operations, and project-scoped article list queries.
 *
 * Service-layer contract (zero-bailouts spec): exported functions never
 * throw across the boundary; they return ErrorResult<T>. try/catch and
 * throw are free here — module-level functions are not compiled by the
 * React Compiler. Supabase calls relocated verbatim from article
 * components (no new reads); the data-path consolidation owns the
 * typed-client swap.
 */
import {supabase} from '@/integrations/supabase/client';
import {sendRepeatable} from '@/integrations/api/repeat';
import {ApiError} from '@/integrations/api/client';
import {sameValue, type ArticleColumns, type ArticleField} from '@/lib/articleColumns';
import {isNoConnection, toResult, type ErrorResult} from '@/lib/error-utils';
import {deleteOne} from '@/lib/supabase/baseRepository';
import {getProjectMemberRole} from '@/services/projectSettingsService';
import {uploadProblem} from '@/lib/supabase/uploadProblem';
import {detectFileFormat, generateStorageKey} from '@/lib/file-validation';
import {FILE_ROLES, type FileRole} from '@/lib/file-constants';
import {t} from '@/lib/copy';
import type {components} from '@/types/api/schema';

// ---------------------------------------------------------------------------
// confirmArticleFileUpload: register a storage object via the backend endpoint
// ---------------------------------------------------------------------------

interface ConfirmUploadParams {
  articleId: string;
  storageKey: string;
  originalFilename: string;
  contentType: string;
  bytes: number;
  fileRole: FileRole;
}

type ArticleFileResponse = components['schemas']['ArticleFileResponse'];

function confirmArticleFileUpload(p: ConfirmUploadParams): Promise<ArticleFileResponse> {
  // One stored object is one file, however often it is registered.
  return sendRepeatable<ArticleFileResponse>(`/api/v1/articles/${p.articleId}/files`, {
    method: 'POST',
    body: {
      articleId: p.articleId,
      storageKey: p.storageKey,
      originalFilename: p.originalFilename,
      contentType: p.contentType,
      bytes: p.bytes,
      fileRole: p.fileRole,
    },
  });
}

// ---------------------------------------------------------------------------
// ArticleForm: save article (insert or update)
// ---------------------------------------------------------------------------

/** Where a record came from is set once, when it is added (migration 0126). */
const ADDED_BY_HAND = {ingestion_source: 'MANUAL', source_lineage: 'manual', sync_state: 'active'};

/** The article that a try without an answer did add: added by hand, and the same in every field. */
async function addedBefore(projectId: string, columns: ArticleColumns): Promise<string | null> {
  const {title} = columns;
  const {ingestion_source} = ADDED_BY_HAND;
  const rows = await selectAllProjectArticles<ArticleColumns & {id: string}>(projectId, '*', {title, ingestion_source});
  const fields = Object.keys(columns) as ArticleField[];
  const twin = rows.find((row) => fields.every((field) => sameValue(row[field], columns[field])));
  return twin?.id ?? null;
}

/**
 * Adds an article and returns its id, which is what lets the form attach its files right after.
 *
 * `unanswered` is what each earlier try sent without hearing back: those articles are looked for first, so
 * that trying again never makes a second one. The caller then saves what was changed since.
 */
export function insertArticle(
  projectId: string,
  columns: ArticleColumns,
  unanswered: readonly ArticleColumns[],
): Promise<ErrorResult<{id: string; stored: ArticleColumns}>> {
  return toResult(async () => {
    for (const stored of unanswered) {
      const id = await addedBefore(projectId, stored);
      if (id) return {id, stored};
    }
    try {
      const {data, error} = await supabase
        .from('articles')
        .insert([{...columns, project_id: projectId, ...ADDED_BY_HAND}])
        .select('id')
        .single();
      if (error) throw error;
      // PostgREST can answer {data: null, error: null}.
      if (!data) throw new Error('Article was created but its id was not returned');
      return {id: data.id, stored: columns};
    } catch (error) {
      if (!isNoConnection(error)) throw error;
      const id = await addedBefore(projectId, columns).catch(() => null);
      if (id === null) throw error;
      return {id, stored: columns};
    }
  }, 'articlesService.insertArticle');
}

/** How often a save starts over because the row changed between its read and its write. */
const SAVE_TRIES = 3;

/** `clash`: fields that hold neither what the form saw nor what it sends. Nothing was saved then. */
export interface ArticleSaved {
  clash: ArticleField[];
  now: ArticleColumns;
}

/**
 * Saves `changes`, and nothing else, over an article whose values were `seen`. A field that somebody else
 * changed since is not overwritten: it comes back as a clash. The write names the version it read, so a save
 * that lands in between is read again and never lost. Where nothing can be written any more, the error says
 * why: the article is gone, or the person is a viewer now, or no longer in the project.
 */
export function updateArticle(
  projectId: string,
  articleId: string,
  changes: Partial<ArticleColumns>,
  seen: ArticleColumns,
): Promise<ErrorResult<ArticleSaved>> {
  return toResult(async () => {
    const fields = Object.keys(changes) as ArticleField[];
    let refusedAt: string | null = null;
    for (let tries = 0; tries < SAVE_TRIES; tries += 1) {
      const now = await readArticle(articleId);
      if (now === null) throw new Error(await whyUnreadable(projectId));
      // Nobody changed it, and the write still met no row: only a viewer reads an article they may not change.
      if (now.updated_at === refusedAt) throw new Error(t('articles', 'articleViewerNow'));
      const columns: ArticleColumns = now;
      const open = fields.filter((field) => !sameValue(columns[field], changes[field]));
      const clash = open.filter((field) => !sameValue(columns[field], seen[field]));
      if (clash.length > 0 || open.length === 0) return {clash, now: columns};
      const {data: saved, error: refused} = await supabase
        .from('articles')
        .update(changes)
        .eq('id', articleId)
        .eq('updated_at', now.updated_at)
        .select('*')
        .maybeSingle();
      if (refused) throw refused;
      if (saved) return {clash: [], now: saved};
      refusedAt = now.updated_at;
    }
    throw new Error(t('articles', 'articleNotSaved'));
  }, 'articlesService.updateArticle');
}

// ---------------------------------------------------------------------------
// ArticleDetailDialog / ArticleForm: load single article
// ---------------------------------------------------------------------------

/** Null where the article is gone, or not the person's to see. */
async function readArticle(articleId: string) {
  const {data, error} = await supabase.from('articles').select('*').eq('id', articleId).maybeSingle();
  if (error) throw error;
  return data;
}

/** Why an article of the project cannot be read: a member sees every one there is. */
async function whyUnreadable(projectId: string): Promise<string> {
  const {data: {user}, error} = await supabase.auth.getUser();
  if (!user) throw error ?? new Error(t('common', 'errors_userNotAuthenticated'));
  const role = await getProjectMemberRole(projectId, user.id);
  if (!role.ok) throw role.error;
  return role.data === null ? t('articles', 'articleNotMember') : t('extraction', 'goneTitle');
}

/**
 * Fetches a single article by ID.
 */
export const fetchArticle = (articleId: string): Promise<ErrorResult<Record<string, unknown>>> =>
  toResult(async () => {
    const article = await readArticle(articleId);
    if (article === null) throw new Error(t('extraction', 'goneTitle'));
    return article;
  }, 'articlesService.fetchArticle');

// ---------------------------------------------------------------------------
// ArticleDetailDialog / ArticleForm: load article files
// ---------------------------------------------------------------------------

export interface ArticleFileRecord {
  id: string;
  file_type: string;
  file_role?: string | null;
  storage_key: string;
  original_filename: string | null;
  bytes: number | null;
}

/**
 * Fetches all files for a given article, newest first.
 */
export function fetchArticleFiles(articleId: string): Promise<ErrorResult<ArticleFileRecord[]>> {
  return toResult(async () => {
    const {data, error} = await supabase
      .from('article_files')
      .select('*')
      .eq('article_id', articleId)
      .order('created_at', {ascending: false});
    if (error) throw error;
    return (data ?? []) as ArticleFileRecord[];
  }, 'articlesService.fetchArticleFiles');
}

// ---------------------------------------------------------------------------
// ArticleDetailDialog / ArticleForm: file download (blob)
// ---------------------------------------------------------------------------

/**
 * Downloads a file blob from storage.
 */
export function downloadFileBlob(storageKey: string): Promise<ErrorResult<Blob>> {
  return toResult(async () => {
    const {data, error} = await supabase.storage
      .from('articles')
      .download(storageKey);
    if (error) throw error;
    return data;
  }, 'articlesService.downloadFileBlob');
}

// ---------------------------------------------------------------------------
// ArticleDetailDialog / ArticleForm: delete article file
// ---------------------------------------------------------------------------

/**
 * Deletes an article_files record and its corresponding storage object.
 * Storage deletion is best-effort (non-fatal warning on failure). A caller RLS
 * hides the row from (a viewer) gets `ok: false`, never a silent success.
 */
export function deleteArticleFile(
  fileId: string,
  storageKey: string,
): Promise<ErrorResult<void>> {
  return toResult(async () => {
    // Best-effort: remove from storage first
    const {error: storageError} = await supabase.storage
      .from('articles')
      .remove([storageKey]);
    if (storageError) {
      // Non-fatal: continue to DB delete
      console.warn('articlesService.deleteArticleFile: storage removal warning:', storageError);
    }

    // deleteOne fails on zero rows: RLS lets only a reviewer-capable role delete,
    // and a filtered delete would otherwise come back as a silent success.
    await deleteOne('article_files', fileId, 'articlesService.deleteArticleFile');
  }, 'articlesService.deleteArticleFile');
}

// ---------------------------------------------------------------------------
// ArticleFileUploadDialogNew: check if MAIN file already exists
// ---------------------------------------------------------------------------

export interface MainFileInfo {
  filename: string | null;
}

/**
 * Returns the MAIN file info for an article, or null if none exists.
 */
export function fetchMainFileInfo(articleId: string): Promise<ErrorResult<MainFileInfo | null>> {
  return toResult(async () => {
    const {data, error} = await supabase
      .from('article_files')
      .select('id, original_filename, file_role')
      .eq('article_id', articleId)
      .eq('file_role', FILE_ROLES.MAIN)
      .maybeSingle();

    if (error && error.code !== 'PGRST116') throw error;
    if (!data) return null;
    return {filename: (data as {original_filename?: string | null}).original_filename ?? null};
  }, 'articlesService.fetchMainFileInfo');
}

// ---------------------------------------------------------------------------
// ArticleFileUploadDialogNew: upload a single file
// ---------------------------------------------------------------------------

export interface UploadFileParams {
  projectId: string;
  articleId: string;
  storageKey: string;
  file: File;
  role: FileRole;
}

/** Files whose bytes are in storage but whose registration has not succeeded yet. */
const landedUploads = new WeakMap<File, {articleId: string; storageKey: string}>();

/**
 * What a successful upload tells the caller: the file is saved either way, and
 * `parseQueued` is false when the server could not schedule its parse (the row
 * is `parse_failed`, retriable through the reparse route).
 */
export interface UploadedFile {
  parseQueued: boolean;
}

/**
 * Uploads a file to storage and registers it in article_files. A failure means
 * nothing was registered; success means the file exists, whatever its parse state.
 * NOTE: thrown messages surface in caller error state via error.message.
 */
export function uploadArticleFile(params: UploadFileParams): Promise<ErrorResult<UploadedFile>> {
  return toResult(async () => {
    const detectedFormat = detectFileFormat(params.file);

    // A retry of the same File re-sends only the register step under the key whose
    // bytes already landed; a new key would orphan that object (nothing can delete it).
    const landed = landedUploads.get(params.file);
    const storageKey = landed?.articleId === params.articleId ? landed.storageKey : params.storageKey;
    if (storageKey !== landed?.storageKey) {
      const {error: uploadError} = await supabase.storage
        .from('articles')
        .upload(storageKey, params.file);

      if (uploadError) throw uploadProblem(uploadError);
      landedUploads.set(params.file, {articleId: params.articleId, storageKey});
    }

    // No storage rollback on a failed registration: no row exists then, and the
    // storage DELETE policy requires a matching article_files row, so the delete
    // would be denied silently. A registered file whose parse could not be queued
    // answers 201 with `parse_failed`; its bytes are what reparse recovers.
    let registered: ArticleFileResponse;
    try {
      registered = await confirmArticleFileUpload({
        articleId: params.articleId,
        storageKey,
        originalFilename: params.file.name,
        contentType: detectedFormat,
        bytes: params.file.size,
        fileRole: params.role,
      });
    } catch (err) {
      // 4xx: the object itself was refused (missing, wrong size, bad key), so a retry
      // must upload afresh. Anything else (503, network) keeps the key for a re-register.
      if (err instanceof ApiError && err.status >= 400 && err.status < 500) landedUploads.delete(params.file);
      throw err;
    }
    landedUploads.delete(params.file);
    return {parseQueued: registered.extractionStatus !== 'parse_failed'};
  }, 'articlesService.uploadArticleFile');
}

/**
 * Another PDF in the place of a stored file, in the same role. The new one is in before the old one
 * goes, so a failure never leaves the article without a file.
 */
export function replaceArticleFile({projectId, articleId, old, file}: {
  projectId: string;
  articleId: string;
  old: {id: string; storageKey: string; fileRole: string};
  file: File;
}): Promise<ErrorResult<void>> {
  return toResult(async () => {
    const stored = await uploadArticleFile({
      projectId,
      articleId,
      storageKey: generateStorageKey(projectId, articleId, file.name),
      file,
      role: old.fileRole as FileRole,
    });
    if (!stored.ok) throw stored.error;
    const removed = await deleteArticleFile(old.id, old.storageKey);
    if (!removed.ok) throw new Error(t('pdf', 'replaceOldStays'), {cause: removed.error});
  }, 'articlesService.replaceArticleFile');
}

// ---------------------------------------------------------------------------
// ArticlesList: fetch articles with MAIN file (for PDF badge)
// ---------------------------------------------------------------------------

/**
 * The ids of the project's articles that have a MAIN file. Read by project,
 * page by page: a list of ids in the URL is refused from about 200 ids, and an
 * unpaged read stops at 1,000 rows without saying so. `id` orders the pages
 * because it is unique.
 */
export function fetchArticleIdsWithMainFile(
  projectId: string,
): Promise<ErrorResult<string[]>> {
  return toResult(async () => {
    const ids: string[] = [];
    for (let from = 0; ; from += POSTGREST_PAGE) {
      const {data, error} = await supabase
        .from('article_files')
        .select('article_id')
        .eq('project_id', projectId)
        .eq('file_role', 'MAIN')
        .order('id')
        .range(from, from + POSTGREST_PAGE - 1);
      if (error) throw error;
      const page: {article_id: string}[] = data ?? [];
      ids.push(...page.map((file) => file.article_id));
      if (page.length < POSTGREST_PAGE) return ids;
    }
  }, 'articlesService.fetchArticleIdsWithMainFile');
}

// ---------------------------------------------------------------------------
// ArticlesList: open PDF via signed URL
// ---------------------------------------------------------------------------


/** Resolves to null when the article has no MAIN PDF (caller decides messaging). */
export function fetchArticlePdfSignedUrl(articleId: string): Promise<ErrorResult<string | null>> {
  return toResult(async () => {
    const {data: fileData, error: fileError} = await supabase
      .from('article_files')
      .select('storage_key, original_filename')
      .eq('article_id', articleId)
      .eq('file_role', 'MAIN')
      .maybeSingle();

    if (fileError || !fileData) return null;

    const {data: signedUrl, error: urlError} = await supabase.storage
      .from('articles')
      .createSignedUrl((fileData as {storage_key: string}).storage_key, 3600);

    if (urlError) throw new Error('Could not create signed URL');
    return (signedUrl as {signedUrl: string}).signedUrl;
  }, 'articlesService.fetchArticlePdfSignedUrl');
}

// ---------------------------------------------------------------------------
// ArticleDetailDialog: trigger a re-parse for a stuck article file
// ---------------------------------------------------------------------------

/**
 * Enqueues a re-parse job for the given article file.
 * Returns ok:true on success; ok:false with error.message on failure.
 */

// ---------------------------------------------------------------------------
// Project-wide article lists (worklist, dashboard stats, HITL)
// ---------------------------------------------------------------------------

/**
 * PostgREST hosted default max-rows. A short page is the last one; a project
 * cap below this would truncate at the cap again.
 */
const POSTGREST_PAGE = 1000;

/**
 * Read every article of a project, newest first.
 *
 * PostgREST caps a select at 1000 rows and says nothing about it, so an
 * unpaged read silently drops article 1001 onward — and the three surfaces
 * built on this list then disagree about how many articles a project has.
 *
 * `id` breaks ties on `created_at`: seeded or bulk-imported articles share a
 * timestamp, and equal keys have no stable order across requests, so a row
 * could repeat on one page and vanish from the next.
 *
 * Rows are deduped by id: a concurrent insert shifts later rows down one
 * offset, repeating a row at each page boundary. The helper owns the dedupe so
 * every caller gets the fix, not only the project view. `where` narrows the
 * list to the rows with these values.
 */
export async function selectAllProjectArticles<T extends {id: string}>(
  projectId: string,
  columns: string,
  where?: {title: string; ingestion_source: string},
): Promise<T[]> {
  const rows: T[] = [];
  const seen = new Set<string>();
  for (let from = 0; ; from += POSTGREST_PAGE) {
    const ofProject = supabase.from('articles').select(columns).eq('project_id', projectId);
    const {data, error} = await (where ? ofProject.match(where) : ofProject)
      .order('created_at', {ascending: false})
      .order('id')
      .range(from, from + POSTGREST_PAGE - 1);

    if (error) throw error;

    const page = (data ?? []) as unknown as T[];
    for (const row of page) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
    if (page.length < POSTGREST_PAGE) return rows;
  }
}

// ---------------------------------------------------------------------------
// HITLArticleTable: project-scoped article list
// ---------------------------------------------------------------------------

export interface ArticleListItem {
  id: string;
  title: string | null;
  authors: string[] | null;
  publication_year: number | null;
  created_at: string;
}

/**
 * Fetch all articles for a project, ordered newest first.
 * Used by HITLArticleTable for both extraction and QA HITL flows.
 *
 * NOTE: error messages are surfaced as toasts by the caller.
 */
export function fetchProjectArticles(
  projectId: string,
): Promise<ErrorResult<ArticleListItem[]>> {
  return toResult(
    () =>
      selectAllProjectArticles<ArticleListItem>(
        projectId,
        'id, title, authors, publication_year, created_at',
      ),
    'articlesService.fetchProjectArticles',
  );
}
