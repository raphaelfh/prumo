/** An answer that arrives after the account changed is nobody's: not cached, not said, not followed. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, renderHook, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import type {ReactNode} from 'react';
import {toast} from 'sonner';
import {beforeEach, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn()}}));

import {refusalSentence} from '@/components/protocol/draftCopy';
import {useProtocolDocument} from '@/hooks/protocol/useProtocolDocument';
import {useStartDraft} from '@/hooks/protocol/useProtocolDraft';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {clearAllStartText, keepStartText, startTextOf} from '@/stores/protocolStartText';
import {aDraft, draftState} from '@/test/helpers/protocolDraft';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const PROTOCOL = '*/api/v1/projects/p1/protocol';
const DRAFT = `${PROTOCOL}/draft`;
const broken = () => HttpResponse.json({ok: false, error: {code: 'X', message: 'x'}}, {status: 500});

beforeEach(() => {
  clearAllStartText();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

function mount() {
  const page = createProtocolServer({review_title: 'Private of A'});
  const read = page.read();
  server.use(...page.handlers);
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), read);
  const wrapper = ({children}: {children: ReactNode}) => <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>;
  const hook = renderHook(() => ({doc: useProtocolDocument('p1', read), start: useStartDraft('p1')}), {wrapper});
  return {hook, queryClient, read};
}
type View = ReturnType<typeof mount>;

/** `method path` is asked by A, and answered once B is signed in. */
async function answeredToTheNext(view: View, method: 'get' | 'post' | 'patch', path: string, answer: () => Response, run: (view: View) => unknown, unmounts = true) {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let asked = false;
  server.use(
    http[method](path, async () => {
      asked = true;
      await held;
      return answer() as HttpResponse<null>;
    }),
  );
  act(() => void run(view));
  await waitFor(() => expect(asked).toBe(true));
  // What AuthContext does for another account.
  if (unmounts) view.hook.unmount();
  act(() => {
    view.queryClient.clear();
    clearAllStartText();
  });
  release();
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
}

const edit = ({hook}: View) => hook.result.current.doc.form.setValue('review_title', 'Mine');
const save = (view: View) => {
  edit(view);
  return view.hook.result.current.doc.save('');
};
const restore = ({hook}: View) => hook.result.current.doc.restore(1, 3);
const loadLatest = ({hook}: View) => hook.result.current.doc.loadLatest();
const draft = ({hook}: View) => {
  keepStartText('p1', 'PRIVATE of A');
  hook.result.current.start.mutate(undefined, {
    // As the notice does.
    onError: (error) => {
      const sentence = refusalSentence(error);
      if (sentence) toast.error(sentence);
    },
  });
};
const okRead = (view: View) => () => HttpResponse.json({ok: true, data: {...view.read, version: 4, base_version: 4}});
const okDraft = () =>
  HttpResponse.json({ok: true, data: draftState({draft: aDraft({status: 'failed', error_code: 'TIMEOUT', input_text: 'PRIVATE of A'})})});

it.each([
  ['a save', 'patch', PROTOCOL, okRead, save],
  ['a failed save', 'patch', PROTOCOL, () => broken, save],
  ['a restore', 'post', `${PROTOCOL}/versions/1/restore`, okRead, restore],
  ['a failed restore', 'post', `${PROTOCOL}/versions/1/restore`, () => broken, restore],
  ['Load latest', 'get', PROTOCOL, okRead, loadLatest],
  ['a failed Load latest', 'get', PROTOCOL, () => broken, loadLatest],
  ['the start of a draft', 'post', DRAFT, () => okDraft, draft],
] as const)('%s answered after the account changed leaves nothing and says nothing', async (_name, method, path, answer, run) => {
  const view = mount();
  await answeredToTheNext(view, method, path, answer(view), run);
  expect(view.queryClient.getQueryData(protocolKeys.document('p1'))).toBeUndefined();
  expect(view.queryClient.getQueryData(protocolKeys.draft('p1'))).toBeUndefined();
  expect(startTextOf('p1')).toBe('');
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

it('a refused start of a draft reads nothing for the next account', async () => {
  const view = mount();
  const reads = vi.fn(okDraft);
  server.use(http.get(DRAFT, reads));
  await answeredToTheNext(view, 'post', DRAFT, broken, draft);
  expect(reads).not.toHaveBeenCalled();
  expect(toast.error).not.toHaveBeenCalled();
});

it('the look after a refused start says nothing to the next account', async () => {
  const view = mount();
  server.use(http.post(DRAFT, broken));
  // The page stays mounted: an unmounted one would call nothing back anyway.
  await answeredToTheNext(view, 'get', DRAFT, okDraft, draft, false);
  expect(startTextOf('p1')).toBe('');
  expect(toast.error).not.toHaveBeenCalled();
});
