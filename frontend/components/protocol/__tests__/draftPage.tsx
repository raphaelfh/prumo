/** The protocol body and its notices over the real hooks, the fake protocol server and the fake draft routes. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen} from '@testing-library/react';
import {StrictMode, useState, type ReactNode} from 'react';
import {MemoryRouter, useLocation, useNavigationType} from 'react-router';
import {vi} from 'vitest';

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {ProtocolBody} from '@/components/protocol/ProtocolBody';
import {ProtocolNotices} from '@/components/protocol/ProtocolNotices';
import {useProtocolDocument} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useLeaveGuard} from '@/hooks/useLeaveGuard';
import type {ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {serveDraft} from '@/test/helpers/protocolDraft';
import {createProtocolServer} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';
import type {ProtocolDraftState} from '@/services/protocolDraftService';
import {queryDefaultOptions} from '@/lib/query-client';

function Body({initial}: {initial: ProtocolRead}) {
  const doc = useProtocolDocument('p1', initial);
  const location = useLocation();
  const navigation = useNavigationType();
  // Of ProtocolPage, only the closing-tab guard is mirrored: every exit counts as staying on the page,
  // so no move inside this harness asks about unsaved edits.
  useLeaveGuard(useProtocolFact(doc, isDirty), () => true);
  // The Board slice's two views of one page: another `protocolTab`, the box mounted again.
  const [shown, setShown] = useState(true);
  const tab = new URLSearchParams(location.search).get('protocolTab') ?? 'document';
  return (
    <>
      <ProtocolNotices doc={doc} readerNote={null} />
      {shown && <ProtocolBody key={tab} doc={doc} />}
      {/* The header's Save, for a test of what a save meets. */}
      <button type="button" onClick={() => void doc.save('')}>
        save page
      </button>
      {/* The header's two steps on the marks, with what the page shows. */}
      {(['final', 'withdrawn'] as const).map((kind) => (
        <button
          key={kind}
          type="button"
          onClick={() => void doc.mark({kind}, {base: doc.ledger.read.base_version, last: doc.ledger.read.marks.last})}>
          mark {kind}
        </button>
      ))}
      <button type="button" onClick={() => setShown(!shown)}>
        toggle body
      </button>
      <div data-testid="where">{location.search}</div>
      <div data-testid="navigation">{navigation}</div>
    </>
  );
}

export function mountDraft({
  values = {},
  empty = true,
  state = {},
  path = '/projects/p1?tab=protocol',
  prepare,
  strict = false,
  cachedState = false,
  beside,
  options,
}: {
  values?: Parameters<typeof createProtocolServer>[0];
  empty?: boolean;
  state?: Partial<ProtocolDraftState>;
  path?: string;
  prepare?: (fake: ReturnType<typeof serveDraft>) => void;
  strict?: boolean;
  /** The draft's state is already in the cache: the box mounts with it read. */
  cachedState?: boolean;
  /** What the shell shows beside the page. */
  beside?: ReactNode;
  /** Of the fake protocol server. */
  options?: Parameters<typeof createProtocolServer>[2];
} = {}) {
  const page = createProtocolServer(values, 'p1', options);
  server.use(...page.handlers);
  const fake = serveDraft(state);
  prepare?.(fake);
  const initial: ProtocolRead = empty ? {...page.read(), is_empty: true, is_unstarted: true, version: null} : page.read();
  const queryClient = new QueryClient({defaultOptions: {...queryDefaultOptions, queries: {networkMode: 'always', retry: false}}});
  queryClient.setQueryData(protocolKeys.document('p1'), initial);
  if (cachedState) queryClient.setQueryData(protocolKeys.draft('p1'), fake.state);
  const tree = (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[path]}>
        {beside}
        <Body initial={initial} />
        <LeaveGuardDialog />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(strict ? <StrictMode>{tree}</StrictMode> : tree);
  const reread = () => queryClient.refetchQueries({queryKey: protocolKeys.draft('p1')});
  return {page, fake, queryClient, reread, ...view};
}

export const box = () => screen.findByLabelText('Your question or idea');
export const draftButton = () => screen.getByRole('button', {name: 'Draft my protocol'});
export const fillButton = () => screen.getByRole('button', {name: 'Fill it in myself'});
export const typeIn = async (text: string) => fireEvent.change(await box(), {target: {value: text}});
export const closingAsks = () => {
  const event = new Event('beforeunload', {cancelable: true});
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

export const HOUR = 3_600_000;

/** Time runs as usual, and `pass` makes it jump: no test has to be quicker than a deadline. */
export async function onAMovableClock(run: (pass: (ms: number) => Promise<void>) => Promise<void>): Promise<void> {
  vi.useFakeTimers({shouldAdvanceTime: true});
  try {
    await run((ms) => act(async () => void (await vi.advanceTimersByTimeAsync(ms))));
  } finally {
    vi.useRealTimers();
  }
}
