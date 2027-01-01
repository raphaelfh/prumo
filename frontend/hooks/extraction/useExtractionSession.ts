/**
 * Hook that opens (or resumes) a Data-Extraction session via
 * POST `/api/v1/hitl/sessions` with `kind=extraction`.
 *
 * Mirrors `useQAAssessmentSession` for the extraction surface so
 * autosave, AI re-extraction, and the read path can share a Run that
 * the backend has already parked in `PROPOSAL` (the writable stage for
 * `human` proposals).
 *
 * The previous Supabase-direct `findActiveRun` lookup is replaced by
 * this session open — the backend ensures a Run exists, has instances
 * seeded for every top-level entity type, and is in PROPOSAL stage.
 */

import { useEffect, useRef, useState } from "react";

import { useQueryClient } from "@tanstack/react-query";

import { runsKeys, type RunViewResponse } from "@/hooks/runs/types";
import { t } from '@/lib/copy';
import { isNotStarted, type OpenFailure } from "@/lib/runs/notStarted";
import { openExtractionSession } from "@/services/extractionRunService";

// Monotonically-increasing generation token. Each effect-driven call to
// `open()` reads the next value and only commits state when it still
// matches `generationRef.current`. A shared `cancelledRef` toggle can't
// solve this: React runs cleanup *then* the new effect body
// synchronously, so the cancelled=true flag is reset to false before any
// pending in-flight Promise observes it (#23).

interface ExtractionSession {
  runId: string;
  projectTemplateId: string;
  instancesByEntityType: Record<string, string>;
}

interface UseExtractionSessionProps {
  projectId: string | undefined;
  articleId: string | undefined;
  projectTemplateId: string | undefined;
  enabled?: boolean;
}

interface UseExtractionSessionResult {
  session: ExtractionSession | null;
  loading: boolean;
  error: string | null;
  /** Nobody has started the article, and this person can only read: ``error`` is set too. */
  notStarted: boolean;
  refetch: () => Promise<void>;
}

export function useExtractionSession({
  projectId,
  articleId,
  projectTemplateId,
  enabled = true,
}: UseExtractionSessionProps): UseExtractionSessionResult {
  const [session, setSession] = useState<ExtractionSession | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [failure, setFailure] = useState<OpenFailure | null>(null);
  const generationRef = useRef(0);
  const queryClient = useQueryClient();

  const willOpen = Boolean(enabled && projectId && articleId && projectTemplateId);

  // Show the loader for effect-triggered opens during render, so openCore
  // performs no synchronous setState when the effect kicks it off (the POST
  // itself still starts synchronously — autosave relies on the generation
  // bump ordering). The null sentinel covers the mount load.
  const [prevOpenKey, setPrevOpenKey] = useState<{
    enabled: boolean;
    projectId: string | undefined;
    articleId: string | undefined;
    projectTemplateId: string | undefined;
  } | null>(null);
  if (
    !prevOpenKey ||
    enabled !== prevOpenKey.enabled ||
    projectId !== prevOpenKey.projectId ||
    articleId !== prevOpenKey.articleId ||
    projectTemplateId !== prevOpenKey.projectTemplateId
  ) {
    // A session describes exactly ONE (project, article, template) triple, so
    // when that identity changes the session in state belongs to the article
    // we just navigated away from. Drop it: the article pagers navigate
    // in place (#657/#671), and keeping the old session left ``activeRunId``
    // — and every read keyed on it — silently addressing the PREVIOUS run
    // until the new open() committed. On a failed open it never committed at
    // all, so the page rendered the previous article's form and swallowed the
    // error. Clearing makes that state unrepresentable instead of asking each
    // consumer to defend against it. ``enabled`` alone is NOT identity (it
    // toggles while the template resolves), so it must not clear the session.
    const identityChanged =
      !!prevOpenKey &&
      (projectId !== prevOpenKey.projectId ||
        articleId !== prevOpenKey.articleId ||
        projectTemplateId !== prevOpenKey.projectTemplateId);
    setPrevOpenKey({ enabled, projectId, articleId, projectTemplateId });
    if (identityChanged) {
      setSession(null);
    }
    if (willOpen) {
      setLoading(true);
      setFailure(null);
    }
  }

  const openCore = async () => {
    if (!enabled || !projectId || !articleId || !projectTemplateId) return;
    const myGeneration = ++generationRef.current;

    const result = await openExtractionSession({projectId, articleId, projectTemplateId});

    // Only the most-recent open() may commit. If a new effect fired
    // while we were in flight (article navigation, prop change), this
    // generation is stale and the response belongs to a previous
    // article — discarding it prevents autosave from routing
    // proposals to the wrong run (#23).
    if (myGeneration !== generationRef.current) return;

    if (!result.ok) {
      // Surface the failure to the console — the page only renders
      // ``error`` inline if the form is already mounted, but the
      // extraction route renders its loader until the session resolves. Without this log a silent backend rejection
      // (BOLA, 401, 404) is invisible to support.
      console.error("[useExtractionSession] open() failed:", result.error);
      setFailure({ message: result.error.message || t('extraction', 'errors_loadExtractionData'), notStarted: isNotStarted(result.error) });
      setLoading(false);
      return;
    }

    const data = result.data;
    // Pre-seed the run-detail cache from the embedded view so useRun reads
    // from cache on first paint — collapsing the session -> GET /runs/{id} ->
    // values serial waterfall. Inside the generation guard so a stale
    // article's view can never poison the new article's run cache.
    if (data.run_view) {
      queryClient.setQueryData(runsKeys.detail(data.run_id), data.run_view as RunViewResponse);
    }
    setSession({
      runId: data.run_id,
      projectTemplateId: data.project_template_id,
      instancesByEntityType: data.instances_by_entity_type,
    });
    setLoading(false);
  };

  // Manual refetch (event-handler context): show the loader, then reopen.
  const refetch = async () => {
    if (!enabled || !projectId || !articleId || !projectTemplateId) return;
    setLoading(true);
    setFailure(null);
    await openCore();
  };

  const openCoreRef = useRef(openCore);
  useEffect(() => {
    openCoreRef.current = openCore;
  }, [openCore]);

  useEffect(() => {
    // The POST must start synchronously (in-flight generation ordering);
    // openCore's setState calls all happen after its first await, and the
    // loader reset happens during render above.
    void openCoreRef.current();
    return () => {
      // Bump the generation so any in-flight open() resolves into a
      // no-op when this effect tears down (component unmount or
      // dependency change).
      generationRef.current += 1;
    };
  }, [openCore]);

  return { session, loading, error: failure?.message ?? null, notStarted: failure?.notStarted ?? false, refetch };
}
