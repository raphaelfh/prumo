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

/** The questions whose end the server was already asked about. */
const passed = new Set<string>();

/**
 * The caller's questions, on the latest draft or the one kept beside it. A save ends them: once the
 * page reads a version past theirs, there are none here, and the state is read again (once), so the
 * idea comes back without waiting for a focus.
 */
export function useAskedQuestions(
  projectId: string,
  state: ProtocolDraftState | undefined,
  version: number | null | undefined,
): AskedQuestions | null {
  const queryClient = useQueryClient();
  const draft = [state?.draft, state?.kept].find((candidate) => candidate?.mine && candidate.ask);
  const ask = draft?.ask;
  const gone = !!ask && (version ?? 0) > ask.version;
  const goneId = gone ? ask.draft_id : null;
  useEffect(() => {
    if (goneId === null || passed.has(goneId)) return;
    passed.add(goneId);
    void queryClient.invalidateQueries({queryKey: protocolKeys.draft(projectId)});
  }, [goneId, projectId, queryClient]);
  return draft && ask && !gone ? {ask, idea: draft.input_text ?? '', draft} : null;
}
