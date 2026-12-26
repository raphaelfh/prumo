import {useQueryClient} from '@tanstack/react-query';
import {useEffect} from 'react';

import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraft, ProtocolDraftAsk, ProtocolDraftState} from '@/services/protocolDraftService';

/** The questions on offer to the caller, the idea they were made of, and the draft that carries them. */
export interface AskedQuestions {
  ask: ProtocolDraftAsk;
  idea: string;
  draft: ProtocolDraft;
}

/** The reads already asked for, one per draft and the version it was read at. */
const passed = new Set<string>();

/**
 * Whether the page's protocol has gone past the version `at` that `id` was read at. The state is
 * then read again, once, without waiting for a focus.
 */
export function useReadPast(projectId: string, id: string | null, at: number | undefined, version: number | null | undefined): boolean {
  const queryClient = useQueryClient();
  const gone = id !== null && at !== undefined && (version ?? 0) > at;
  const read = gone ? `${id}:${at}` : null;
  useEffect(() => {
    if (read === null || passed.has(read)) return;
    passed.add(read);
    void queryClient.invalidateQueries({queryKey: protocolKeys.draft(projectId)});
  }, [read, projectId, queryClient]);
  return gone;
}

/**
 * The caller's questions, on the latest draft or the one kept beside it. A save ends them: once the
 * page reads a version past theirs, there are none here, and the state is read again, so the idea
 * comes back without waiting for a focus.
 */
export function useAskedQuestions(
  projectId: string,
  state: ProtocolDraftState | undefined,
  version: number | null | undefined,
): AskedQuestions | null {
  const draft = [state?.draft, state?.kept].find((candidate) => candidate?.mine && candidate.ask);
  const ask = draft?.ask;
  const gone = useReadPast(projectId, ask?.draft_id ?? null, ask?.version, version);
  return draft && ask && !gone ? {ask, idea: draft.input_text ?? '', draft} : null;
}
