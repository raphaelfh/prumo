/**
 * Opens (or resumes) the article's form in either run screen: the server makes
 * sure the run and its instances exist. Its reply carries the run view, which
 * replaces the cached one, so an article opened again shows what is stored now
 * and not what was read the first time.
 */
import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import { runsKeys } from '@/hooks/runs/types';
import { t } from '@/lib/copy';
import { noFormReason, type NoForm, type OpenFailure } from '@/lib/runs/openFailure';
import { openRunSession, type OpenRunSessionBody } from '@/services/runLifecycleService';

interface RunSession {
  runId: string;
  projectTemplateId: string;
  instancesByEntityType: Record<string, string>;
}

interface UseRunSessionArgs {
  kind: OpenRunSessionBody['kind'];
  projectId: string | undefined;
  articleId: string | undefined;
  /** The project's own template, or a global one that the first open copies. None yet: nothing is opened. */
  projectTemplateId?: string;
  globalTemplateId?: string;
}

interface UseRunSessionResult {
  session: RunSession | null;
  loading: boolean;
  error: string | null;
  /** There is no form to show, which is no error: ``error`` is set too. */
  noForm: NoForm | null;
  /** Opens it again: a reopened article is another run. */
  refetch: () => Promise<void>;
}

export function useRunSession({ kind, projectId, articleId, projectTemplateId, globalTemplateId }: UseRunSessionArgs): UseRunSessionResult {
  const queryClient = useQueryClient();
  const key = projectId && articleId && (projectTemplateId || globalTemplateId)
    ? JSON.stringify([kind, projectId, articleId, projectTemplateId, globalTemplateId])
    : null;
  const [session, setSession] = useState<RunSession | null>(null);
  const [loading, setLoading] = useState(false);
  const [failure, setFailure] = useState<OpenFailure | null>(null);

  // The pagers change the article in place. The session of the article left is
  // dropped in the same render, so nothing reads or writes its run meanwhile,
  // also when the next open fails.
  const [openedKey, setOpenedKey] = useState<string | null>(null);
  if (key !== openedKey) {
    setOpenedKey(key);
    setSession(null);
    setFailure(null);
    setLoading(key !== null);
  }

  // Only the latest open commits: a slow reply for the article left would send
  // the answers of this one to the wrong run.
  const generationRef = useRef(0);
  const open = async () => {
    if (!projectId || !articleId || !(projectTemplateId || globalTemplateId)) return;
    const mine = ++generationRef.current;
    const result = await openRunSession({
      kind,
      project_id: projectId,
      article_id: articleId,
      ...(projectTemplateId ? { project_template_id: projectTemplateId } : { global_template_id: globalTemplateId }),
    });
    if (mine !== generationRef.current) return;
    setLoading(false);
    if (!result.ok) {
      console.error('[useRunSession] open failed:', result.error);
      setFailure({ message: result.error.message || t('extraction', 'errors_loadExtractionData'), noForm: noFormReason(result.error) });
      return;
    }
    const { run_id, run_view, project_template_id, instances_by_entity_type } = result.data;
    if (run_view) queryClient.setQueryData(runsKeys.detail(run_id), run_view);
    setSession({ runId: run_id, projectTemplateId: project_template_id, instancesByEntityType: instances_by_entity_type });
  };

  const openRef = useRef(open);
  useEffect(() => {
    openRef.current = open;
  });
  useEffect(() => {
    void openRef.current();
    return () => {
      generationRef.current += 1;
    };
  }, [key]);

  const refetch = async () => {
    if (key === null) return;
    setLoading(true);
    setFailure(null);
    await openRef.current();
  };

  return { session, loading, error: failure?.message ?? null, noForm: failure?.noForm ?? null, refetch };
}
