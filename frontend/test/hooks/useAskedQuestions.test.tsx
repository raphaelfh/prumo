/** Which questions are on offer to this person, and when the page's own version ends them. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {renderHook, waitFor} from '@testing-library/react';
import type {ReactNode} from 'react';
import {describe, expect, it, vi} from 'vitest';

import {useAskedQuestions} from '@/hooks/protocol/useAskedQuestions';
import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';
import {aDraft, draftState, previousDraftState} from '@/test/helpers/protocolDraft';

const questions = (over: Partial<ProtocolDraft> = {}, version = 0) => {
  const draft = aDraft({status: 'asked', input_text: 'an idea', ...over});
  return {...draft, ask: {draft_id: draft.id, version, candidates: []}};
};

function mount(state: ProtocolDraftState | undefined, version: number | null | undefined = null) {
  const queryClient = new QueryClient();
  const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const hook = renderHook((props) => useAskedQuestions('p1', props.state, props.version), {wrapper, initialProps: {state, version}});
  return {invalidate, ...hook};
}

describe('useAskedQuestions', () => {
  it('mine, latest or kept; never a colleague\'s', () => {
    const latest = questions();
    expect(mount(draftState({draft: latest})).result.current).toEqual({ask: latest.ask, idea: 'an idea', draft: latest});
    const kept = questions();
    const beside = draftState({draft: aDraft({mine: false}), kept});
    expect(mount(beside).result.current?.draft).toBe(kept);
    expect(mount(draftState({draft: questions({mine: false})})).result.current).toBeNull();
    expect(mount(undefined).result.current).toBeNull();
    expect(mount(previousDraftState({draft: aDraft()})).result.current).toBeNull();
  });

  it('goes when the page reads a newer version, and asks for the state once', async () => {
    const state = draftState({draft: questions({}, 3)});
    const {result, rerender, invalidate} = mount(state, 3);
    expect(result.current).not.toBeNull();
    expect(invalidate).not.toHaveBeenCalled();
    rerender({state, version: 4});
    expect(result.current).toBeNull();
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({queryKey: protocolKeys.draft('p1')}));
    rerender({state: {...state}, version: 5});
    // Another screen over the same questions asks nothing more.
    const other = mount(state, 5);
    expect(other.result.current).toBeNull();
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(other.invalidate).not.toHaveBeenCalled();
  });

  it('questions come back when the state is read at the newer version', async () => {
    const {result, rerender, invalidate} = mount(draftState({draft: questions({}, 1)}), 2);
    expect(result.current).toBeNull();
    await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
    // The search part alone was saved: the read gives the same questions at the newer version.
    const read = questions({}, 2);
    rerender({state: draftState({draft: read}), version: 2});
    expect(result.current?.ask).toBe(read.ask);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });

  it('comes back with a failed choice', () => {
    const failed = aDraft({status: 'failed', error_code: 'TIMEOUT', input_text: 'an idea', ask: {draft_id: 'a1', version: 0, candidates: []}});
    const {result, rerender} = mount(draftState({draft: aDraft()}));
    expect(result.current).toBeNull();
    rerender({state: draftState({draft: failed}), version: null});
    expect(result.current).toEqual({ask: failed.ask, idea: 'an idea', draft: failed});
  });
});
