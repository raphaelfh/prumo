/** The browser's side of a run of suggested terms: reading, starting and deciding. */
import {act, renderHook, waitFor} from '@testing-library/react';
import {focusManager, QueryClient, QueryClientProvider} from '@tanstack/react-query';
import type {ReactNode} from 'react';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {useSuggestions} from '@/hooks/search/useSuggestions';
import {t} from '@/lib/copy';
import {clearAllStartText} from '@/stores/protocolStartText';
import {lostAnswer, refusal, serveSuggestions, suggestionRun} from '@/test/helpers/searchHarness';

const running = () => suggestionRun({status: 'running', candidates: []});

function mount({client = new QueryClient({defaultOptions: {queries: {retry: false}}}), onChanged = () => {}} = {}) {
  const hook = renderHook(({enabled}) => useSuggestions('p1', enabled, onChanged), {
    initialProps: {enabled: true},
    wrapper: ({children}: {children: ReactNode}) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  return {...hook, client};
}

type Hook = ReturnType<typeof mount>;

async function ready(api: ReturnType<typeof serveSuggestions>, options?: Parameters<typeof mount>[0]) {
  const hook = mount(options);
  await waitFor(() => expect(hook.result.current.state).toBeDefined());
  expect(api.reads).toBeGreaterThan(0);
  return hook;
}

const start = (hook: Hook, concept = 'c1') => act(async () => void hook.result.current.start(concept, 3));
const decide = (hook: Hook, index: number, verdict: 'accepted' | 'dismissed' = 'accepted', concept = 'c1') =>
  act(async () => hook.result.current.decide(hook.result.current.runOf(concept)!, index, verdict));
const decided = (hook: Hook, index: number) => hook.result.current.decided(hook.result.current.runOf('c1')!, index);
/** Lets whatever is on its way arrive. */
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const LOST = `${t('strategy', 'leftNoAnswer')} ${t('suggest', 'askAgain')}`;

afterEach(() => {
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('useSuggestions', () => {
  it('polls every two seconds only while a run is under way', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const api = serveSuggestions({runs: [running()]});
    const hook = await ready(api);
    expect(api.reads).toBe(1);
    await wait(2100);
    expect(api.reads).toBe(2);
    // A failed poll keeps the last answer, and polling goes on.
    api.fail.read = lostAnswer;
    await wait(2100);
    expect(api.reads).toBe(3);
    expect(hook.result.current.runOf('c1')?.status).toBe('running');
    expect(hook.result.current.loadError).toBeNull();
    delete api.fail.read;
    api.state = {...api.state, runs: [suggestionRun()]};
    await wait(2100);
    await waitFor(() => expect(hook.result.current.runOf('c1')?.status).toBe('done'));
    const reads = api.reads;
    await wait(10_000);
    expect(api.reads).toBe(reads);
  });

  it('polling ends when the read is refused, which is told, and goes on after a good one', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const api = serveSuggestions({runs: [running()]});
    const hook = await ready(api);
    api.fail.read = () => refusal(403, 'FORBIDDEN');
    await wait(2100);
    await waitFor(() => expect(hook.result.current.loadError).not.toBeNull());
    expect(hook.result.current.state).toBeDefined();
    const {reads} = api;
    await wait(10_000);
    expect(api.reads).toBe(reads);
    delete api.fail.read;
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.loadError).toBeNull());
    await wait(2100);
    expect(api.reads).toBe(reads + 2);
  });

  it.each([
    ['no answer', lostAnswer],
    ['a server error', () => refusal(500, 'INTERNAL_ERROR')],
  ])('three polls in a row that fail with %s are told, until one is good', async (_name, fails) => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const api = serveSuggestions({runs: [running()]});
    const hook = await ready(api);
    const poll = async (reads: number) => {
      await wait(2100);
      await waitFor(() => expect(api.reads).toBe(reads));
      await wait(100);
    };
    // Two that fail, a good one and two more: never three in a row.
    api.fail.read = fails;
    await poll(2);
    await poll(3);
    expect(hook.result.current.lostSight('c1')).toBe(false);
    delete api.fail.read;
    await poll(4);
    api.fail.read = fails;
    await poll(5);
    await poll(6);
    expect(hook.result.current.lostSight('c1')).toBe(false);
    expect(hook.result.current.loadError).toBeNull();

    await poll(7);
    expect(hook.result.current.lostSight('c1')).toBe(true);
    expect(hook.result.current.runOf('c1')?.status).toBe('running');
    // It goes on asking, and stays told while it does.
    await poll(8);
    expect(hook.result.current.lostSight('c1')).toBe(true);

    delete api.fail.read;
    await poll(9);
    expect(hook.result.current.lostSight('c1')).toBe(false);
    expect(hook.result.current.loadError).toBeNull();
  });

  it('reads that fail on coming back to the window are not told while no run is open', async () => {
    const api = serveSuggestions({runs: [suggestionRun()]});
    const hook = await ready(api);
    api.fail.read = lostAnswer;
    for (const reads of [2, 3, 4, 5]) {
      act(() => focusManager.setFocused(false));
      act(() => focusManager.setFocused(true));
      await waitFor(() => expect(api.reads).toBe(reads));
      await waitFor(() => expect(hook.client.isFetching()).toBe(0));
    }
    expect(hook.result.current.loadError).toBeNull();
  });

  it('a read that was asked for and fails is told, until a later one answers', async () => {
    const api = serveSuggestions();
    const hook = await ready(api);
    api.fail.read = lostAnswer;
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.loadError).not.toBeNull());
    expect(hook.result.current.state).toBeDefined();
    delete api.fail.read;
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.loadError).toBeNull());
  });

  it('coming back to the window reads again', async () => {
    const api = serveSuggestions();
    const hook = await ready(api, {
      client: new QueryClient({defaultOptions: {queries: {retry: false, refetchOnWindowFocus: false}}}),
    });
    api.state = {...api.state, model: 'Model B', engine: 'engine-b'};
    act(() => focusManager.setFocused(false));
    act(() => focusManager.setFocused(true));
    await waitFor(() => expect(hook.result.current.state?.model).toBe('Model B'));
  });

  it('a run that ended while the view was away is there on return', async () => {
    const api = serveSuggestions({runs: [running()]});
    const hook = await ready(api);
    hook.rerender({enabled: false});
    api.state = {...api.state, runs: [suggestionRun()]};
    hook.rerender({enabled: true});
    await waitFor(() => expect(hook.result.current.runOf('c1')?.status).toBe('done'));
  });

  it('a lost answer keeps the request id, and a refusal makes a new one', async () => {
    const api = serveSuggestions();
    const hook = await ready(api);
    api.fail.start = lostAnswer;
    await start(hook);
    await waitFor(() => expect(hook.result.current.refusal?.message).toBe(LOST));
    api.fail.start = () => refusal(429, 'RATE_LIMITED');
    await start(hook);
    await waitFor(() => expect(hook.result.current.refusal?.message).toBe(t('protocolStart', 'draftTooMany')));
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(3));
    const [first, second, third] = api.starts.map((sent) => sent.request_id);
    expect(second).toBe(first);
    expect(third).not.toBe(second);
  });

  it('a refusal is taken back when the state shows the run', async () => {
    const api = serveSuggestions();
    const hook = await ready(api);
    api.fail.start = lostAnswer;
    api.stores = true;
    const release = api.hold('read');
    await start(hook);
    await waitFor(() =>
      expect(hook.result.current.refusal).toEqual({conceptId: 'c1', message: LOST}),
    );
    release();
    await waitFor(() => expect(hook.result.current.refusal).toBeNull());
    expect(hook.result.current.runOf('c1')?.status).toBe('running');
    // The answer is known now: the next press is a new request.
    delete api.fail.start;
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(2));
    expect(api.starts[1].request_id).not.toBe(api.starts[0].request_id);
  });

  it("a press after a colleague's newer run is a new request, once the lost one was seen", async () => {
    const api = serveSuggestions();
    const hook = await ready(api);
    api.fail.start = lostAnswer;
    api.stores = true;
    await start(hook);
    await waitFor(() => expect(hook.result.current.runOf('c1')?.status).toBe('running'));
    api.state = {...api.state, runs: [suggestionRun({id: 'run-9', request_id: 'of-a-colleague'})]};
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.runOf('c1')?.id).toBe('run-9'));
    delete api.fail.start;
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(2));
    expect(api.starts[1].request_id).not.toBe(api.starts[0].request_id);
  });

  it('polling begins from the answer of the start', async () => {
    vi.useFakeTimers({shouldAdvanceTime: true});
    const api = serveSuggestions();
    const hook = await ready(api);
    await start(hook);
    await waitFor(() => expect(hook.result.current.runOf('c1')?.status).toBe('running'));
    expect(api.reads).toBe(1);
    await wait(2100);
    expect(api.reads).toBe(2);
  });

  it('an older poll undoes neither a start nor a decision', async () => {
    const api = serveSuggestions({runs: [suggestionRun({id: 'run-9', concept_id: 'c2'})]});
    const hook = await ready(api);

    let release = api.hold('read');
    act(() => hook.result.current.reload());
    await waitFor(() => expect(api.reads).toBe(2));
    await start(hook);
    await waitFor(() => expect(hook.result.current.runOf('c1')?.status).toBe('running'));
    release();
    await settle();
    expect(hook.result.current.runOf('c1')?.status).toBe('running');

    release = api.hold('read');
    // The start stopped a read, which was made again: count from here.
    const before = api.reads;
    act(() => hook.result.current.reload());
    await waitFor(() => expect(api.reads).toBe(before + 1));
    await decide(hook, 0, 'accepted', 'c2');
    await waitFor(() => expect(hook.result.current.runOf('c2')?.candidates[0].decision).toBe('accepted'));
    release();
    await settle();
    expect(hook.result.current.runOf('c2')?.candidates[0].decision).toBe('accepted');

    // The answer of a start made before a decision, and arriving after it.
    release = api.hold('start');
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(2));
    await decide(hook, 1, 'dismissed', 'c2');
    await waitFor(() => expect(hook.result.current.runOf('c2')?.candidates[1].decision).toBe('dismissed'));
    release();
    await waitFor(() => expect(hook.result.current.starting).toBeNull());
    const other = hook.result.current.runOf('c2')!;
    expect(other.candidates[1].decision).toBeNull();
    expect(hook.result.current.decided(other, 1)).toBe(true);
  });

  it('a lost start that stored its run is read again after a decision made meanwhile', async () => {
    const api = serveSuggestions({runs: [suggestionRun({id: 'run-9', concept_id: 'c2'})]});
    const hook = await ready(api);
    api.fail.start = lostAnswer;
    api.stores = true;
    const release = api.hold('read');
    await start(hook);
    await waitFor(() => expect(api.reads).toBe(2));
    await decide(hook, 0, 'accepted', 'c2');
    await waitFor(() => expect(hook.result.current.runOf('c2')?.candidates[0].decision).toBe('accepted'));
    release();
    await waitFor(() => expect(hook.result.current.runOf('c1')?.status).toBe('running'));
    expect(hook.result.current.refusal).toBeNull();
  });

  it('the read a failed batch asked for is made when the batches after it are sent', async () => {
    const api = serveSuggestions({runs: [suggestionRun(), suggestionRun({id: 'run-9', concept_id: 'c2'})]});
    const hook = await ready(api);
    api.fail.decide = () => {
      delete api.fail.decide;
      return lostAnswer();
    };
    const release = api.hold('decide');
    await decide(hook, 0);
    await decide(hook, 0, 'accepted', 'c2');
    await waitFor(() => expect(api.decisions).toHaveLength(1));
    api.state = {...api.state, runs: [...api.state.runs, suggestionRun({id: 'run-3', concept_id: 'c3'})]};
    release();
    await waitFor(() => expect(hook.result.current.runOf('c3')).toBeDefined());
    expect(api.decisions).toHaveLength(2);
    expect(api.reads).toBe(2);
    expect(hook.result.current.unrecorded('c1')).toBe(true);
    expect(hook.result.current.runOf('c2')?.candidates[0].decision).toBe('accepted');
  });

  it('a read that an overlapping start cancels is made after the start', async () => {
    const api = serveSuggestions({runs: [suggestionRun({id: 'run-9', concept_id: 'c2'})]});
    const hook = await ready(api);
    const releaseRead = api.hold('read');
    act(() => hook.result.current.reload());
    await waitFor(() => expect(api.reads).toBe(2));
    const releaseStart = api.hold('start');
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(1));
    // The decision ends first and reads again; the start cancels that read, with an older answer in hand.
    await decide(hook, 0, 'accepted', 'c2');
    await waitFor(() => expect(api.reads).toBe(3));
    releaseStart();
    await waitFor(() => expect(hook.result.current.starting).toBeNull());
    releaseRead();
    await waitFor(() => expect(hook.result.current.runOf('c2')?.candidates[0].decision).toBe('accepted'));
    expect(hook.result.current.runOf('c1')?.status).toBe('running');
  });

  it('a recorded decision stays after leaving and coming back', async () => {
    const api = serveSuggestions({runs: [suggestionRun()]});
    const hook = await ready(api);
    await decide(hook, 0);
    await waitFor(() => expect(hook.result.current.runOf('c1')?.candidates[0].decision).toBe('accepted'));
    hook.unmount();
    api.hold('read');
    const back = mount({client: hook.client});
    await waitFor(() => expect(api.reads).toBe(2));
    expect(decided(back, 0)).toBe(true);
    expect(decided(back, 1)).toBe(false);
  });

  it('a start carries the engine the page named, and another one now is told and read', async () => {
    const api = serveSuggestions();
    const hook = await ready(api);
    api.fail.start = () => refusal(409, 'ENGINE_CHANGED');
    api.state = {...api.state, model: 'Model B', engine: 'engine-b'};
    await start(hook);
    await waitFor(() => expect(hook.result.current.refusal?.message).toBe(t('suggest', 'engineChanged')));
    await waitFor(() => expect(hook.result.current.state?.model).toBe('Model B'));
    delete api.fail.start;
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(2));
    expect(api.starts.map((sent) => sent.engine)).toEqual(['engine-a', 'engine-b']);
    expect(api.starts[1].request_id).not.toBe(api.starts[0].request_id);
  });

  it('nothing starts while no engine can be used', async () => {
    const api = serveSuggestions({model: null, engine: null, engine_problem: 'MISSING_API_KEY'});
    const hook = await ready(api);
    let taken = true;
    act(() => {
      taken = hook.result.current.start('c1', 3);
    });
    expect(taken).toBe(false);
    await settle();
    expect(api.starts).toHaveLength(0);
  });

  it('a start carries what the page said about the question', async () => {
    const api = serveSuggestions({sends_question: true});
    const hook = await ready(api);
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(1));
    expect(api.starts[0]).toMatchObject({concept_id: 'c1', strategy_version: 3, sends_question: true});
  });

  it('a changed strategy is read again', async () => {
    const api = serveSuggestions();
    const onChanged = vi.fn();
    const hook = await ready(api, {onChanged});
    api.fail.start = () => refusal(409, 'STRATEGY_CHANGED');
    await start(hook);
    await waitFor(() => expect(hook.result.current.refusal?.message).toBe(t('suggest', 'changed')));
    expect(onChanged).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.reads).toBe(2));
  });

  it('a first read that fails has an error, and nothing starts without a state', async () => {
    const api = serveSuggestions();
    api.fail.read = lostAnswer;
    const hook = mount();
    await waitFor(() => expect(hook.result.current.loadError).not.toBeNull());
    expect(hook.result.current.available).toBe(true);
    let taken = true;
    act(() => {
      taken = hook.result.current.start('c1', 3);
    });
    expect(taken).toBe(false);
    await settle();
    expect(api.starts).toHaveLength(0);
    delete api.fail.read;
    act(() => hook.result.current.reload());
    await waitFor(() => expect(hook.result.current.state).toBeDefined());
    expect(hook.result.current.loadError).toBeNull();
  });

  it('pressing twice sends one request', async () => {
    const api = serveSuggestions();
    const hook = await ready(api);
    const release = api.hold('start');
    const taken: boolean[] = [];
    await act(async () => {
      taken.push(hook.result.current.start('c1', 3), hook.result.current.start('c1', 3));
    });
    expect(taken).toEqual([true, false]);
    await waitFor(() => expect(hook.result.current.starting).toBe('c1'));
    release();
    await waitFor(() => expect(hook.result.current.starting).toBeNull());
    expect(api.starts).toHaveLength(1);
  });

  it('three quick decisions all arrive, one request at a time', async () => {
    const three = ['a', 'b', 'c'].map((text, index) => ({
      ...suggestionRun().candidates[0],
      index,
      term: {kind: 'word' as const, text},
    }));
    const api = serveSuggestions({runs: [suggestionRun({candidates: three})]});
    const hook = await ready(api);
    const release = api.hold('decide');
    await decide(hook, 0);
    await decide(hook, 1, 'dismissed');
    await decide(hook, 2);
    expect([0, 1, 2].map((index) => decided(hook, index))).toEqual([true, true, true]);
    release();
    await waitFor(() => expect(api.decisions).toHaveLength(2));
    await settle();
    expect(api.decidingAtOnce).toBe(1);
    expect(api.decisions.map((sent) => sent.decisions.map((one) => one.candidate))).toEqual([[0], [1, 2]]);
    expect(hook.result.current.runOf('c1')?.candidates.map((one) => one.decision)).toEqual([
      'accepted',
      'dismissed',
      'accepted',
    ]);
  });

  it('a failed decision is kept and sent again with the next', async () => {
    const api = serveSuggestions({runs: [suggestionRun()]});
    const hook = await ready(api);
    api.fail.decide = lostAnswer;
    await decide(hook, 0);
    await waitFor(() => expect(hook.result.current.unrecorded('c1')).toBe(true));
    expect(hook.result.current.unrecorded('c2')).toBe(false);
    expect(decided(hook, 0)).toBe(true);
    // The failed write read the state again.
    await waitFor(() => expect(api.reads).toBe(2));
    await act(async () => hook.result.current.recordAgain());
    await waitFor(() => expect(api.decisions).toHaveLength(2));
    await waitFor(() => expect(hook.result.current.unrecorded('c1')).toBe(true));
    delete api.fail.decide;
    await decide(hook, 1, 'dismissed');
    await waitFor(() => expect(api.decisions).toHaveLength(3));
    expect(api.decisions[2].decisions).toEqual([
      {candidate: 0, verdict: 'accepted'},
      {candidate: 1, verdict: 'dismissed'},
    ]);
    await waitFor(() => expect(hook.result.current.runOf('c1')?.candidates[1].decision).toBe('dismissed'));
    expect(hook.result.current.unrecorded('c1')).toBe(false);
  });

  it('a decision pressed while a batch that fails was open is sent by itself', async () => {
    const api = serveSuggestions({runs: [suggestionRun()]});
    const hook = await ready(api);
    api.fail.decide = () => {
      delete api.fail.decide;
      return lostAnswer();
    };
    const release = api.hold('decide');
    await decide(hook, 0);
    await waitFor(() => expect(api.decisions).toHaveLength(1));
    await decide(hook, 1, 'dismissed');
    release();
    await waitFor(() => expect(api.decisions).toHaveLength(2));
    expect(api.decisions[1].decisions).toEqual([{candidate: 1, verdict: 'dismissed'}]);
    await waitFor(() => expect(hook.result.current.runOf('c1')?.candidates[1].decision).toBe('dismissed'));
    // Only the one that was sent and failed waits for *Try again*.
    expect(hook.result.current.unrecorded('c1')).toBe(true);
    await act(async () => hook.result.current.recordAgain());
    await waitFor(() => expect(api.decisions).toHaveLength(3));
    expect(api.decisions[2].decisions).toEqual([{candidate: 0, verdict: 'accepted'}]);
  });

  it('a failed decision goes with its account', async () => {
    const api = serveSuggestions({runs: [suggestionRun()]});
    const hook = await ready(api);
    api.fail.decide = lostAnswer;
    await decide(hook, 0);
    await waitFor(() => expect(hook.result.current.unrecorded('c1')).toBe(true));
    delete api.fail.decide;
    act(() => clearAllStartText());
    expect(hook.result.current.unrecorded('c1')).toBe(false);
    expect(decided(hook, 0)).toBe(false);
    await decide(hook, 1, 'dismissed');
    await waitFor(() => expect(api.decisions).toHaveLength(2));
    await settle();
    expect(api.decisions[1].decisions).toEqual([{candidate: 1, verdict: 'dismissed'}]);
    expect(api.decisions).toHaveLength(2);
  });

  it('a change of account before the request leaves sends nothing, and the next account still can', async () => {
    const api = serveSuggestions({runs: [suggestionRun()]});
    const hook = await ready(api);
    let open = () => {};
    const cancelled = new Promise<void>((resolve) => (open = resolve));
    vi.spyOn(hook.client, 'cancelQueries').mockImplementationOnce(() => cancelled);
    await decide(hook, 0);
    act(() => clearAllStartText());
    // Pressed by the next account while the loop of the earlier one is still there.
    await decide(hook, 1, 'dismissed');
    await act(async () => open());
    await waitFor(() => expect(api.decisions).toHaveLength(1));
    await settle();
    expect(api.decisions).toEqual([{runId: 'run-1', decisions: [{candidate: 1, verdict: 'dismissed'}]}]);
  });

  it('a server without the route is not available', async () => {
    const api = serveSuggestions();
    api.fail.read = () => new Response(JSON.stringify({detail: 'Not Found'}), {status: 404});
    const hook = mount();
    await waitFor(() => expect(hook.result.current.available).toBe(false));
    expect(hook.result.current.state).toBeUndefined();
  });

  it('an answer after a change of account is dropped', async () => {
    const api = serveSuggestions({runs: [suggestionRun({id: 'run-9', concept_id: 'c2'})]});
    const hook = await ready(api);
    let release = api.hold('start');
    await start(hook);
    await waitFor(() => expect(api.starts).toHaveLength(1));
    act(() => clearAllStartText());
    release();
    await waitFor(() => expect(hook.result.current.starting).toBeNull());
    expect(hook.result.current.runOf('c1')).toBeUndefined();
    expect(hook.result.current.refusal).toBeNull();

    release = api.hold('decide');
    await decide(hook, 0, 'accepted', 'c2');
    await decide(hook, 1, 'accepted', 'c2');
    await waitFor(() => expect(api.decisions).toHaveLength(1));
    act(() => clearAllStartText());
    release();
    await settle();
    const other = hook.result.current.runOf('c2')!;
    expect(other.candidates[0].decision).toBeNull();
    // Nothing of the earlier account is sent for this one.
    await act(async () => hook.result.current.recordAgain());
    await settle();
    expect(api.decisions).toHaveLength(1);
  });

  it('nothing goes to storage or to the console', async () => {
    const written = vi.spyOn(Storage.prototype, 'setItem');
    const consoles = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => {}),
    );
    const api = serveSuggestions({runs: [suggestionRun()]});
    const hook = await ready(api);
    api.fail.start = () => refusal(409, 'STRATEGY_CHANGED');
    await start(hook);
    await waitFor(() => expect(hook.result.current.refusal).not.toBeNull());
    api.fail.decide = () => refusal(422, 'VALIDATION_ERROR');
    await decide(hook, 0);
    await waitFor(() => expect(hook.result.current.unrecorded('c1')).toBe(true));
    expect(written).not.toHaveBeenCalled();
    const said = consoles.flatMap((spy) => spy.mock.calls).map((call) => call.map(String).join(' '));
    expect(said.filter((line) => /wheeze|bronchial|STRATEGY_CHANGED|VALIDATION_ERROR/.test(line))).toEqual([]);
  });
});
