/**
 * The protocol page with its header slot over the fake server, for the tests of the final mark and of
 * amendments. Each test file mocks the Supabase client, the account and the toasts itself.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {expect, onTestFinished} from 'vitest';

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import type {ProtocolFieldKey, ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

export const ROUTE = '*/api/v1/projects/p1/protocol';

const MARK = 'Mark as final';
type Need = ProtocolRead['needs'][number];

function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}

export const slot = () => within(screen.getByTestId('slot'));

export type Values = NonNullable<Parameters<typeof createProtocolServer>[0]>;

export type Fake = ReturnType<typeof createProtocolServer>;

/** Every needed field written but those `open` picks. */
export function written(open: (need: Need) => boolean = () => false): Values {
  const needs = protocolReadWith({}).needs.filter((need) => !open(need));
  return Object.fromEntries(needs.map((need) => [need.key, sampleValue(need.key as ProtocolFieldKey)]));
}

export async function mount({
  values = written(),
  read,
  waitFor: label = 'Title',
  projectName = 'Heart study',
}: {values?: Values; read?: (stored: ProtocolRead) => ProtocolRead; waitFor?: string | null; projectName?: string} = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers, fake.versionRead);
  if (read) server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: read(fake.read())})));
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  const {unmount} = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage projectId="p1" projectName={projectName} />
        </HeaderActionsProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  if (label) await screen.findByLabelText(label);
  else await screen.findByTestId('slot');
  /** A colleague's write reaching this page. */
  const reread = () =>
    act(async () => {
      await queryClient.refetchQueries({queryKey: protocolKeys.document('p1')});
      // TanStack tells its observers on a timeout.
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return {fake, queryClient, reread, unmount};
}

/** jsdom has no container queries: this stands for the width at which the bar folds its controls away. */
export const hideFolded = () => {
  const style = document.createElement('style');
  style.textContent = '.hidden { display: none; }';
  document.head.append(style);
  onTestFinished(() => style.remove());
};

export const more = () => slot().getByRole('button', {name: 'More actions'});

export const versions = () => slot().getByRole('button', {name: /^Versions/});

export const openMenu = async () => {
  await userEvent.click(more());
  await screen.findByRole('menu');
};

export const markButton = () => slot().queryByRole('button', {name: MARK});

export const dialog = () => screen.getByRole('dialog');

export const closed = () => waitFor(() => expect(screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog')).toBeNull());

/** Marked by a colleague before the page is read. */
export async function mountMarked(over: {read?: (stored: ProtocolRead) => ProtocolRead} = {}) {
  const view = await mount(over);
  view.fake.externalMark('final');
  await view.reread();
  return view;
}

/** The button shows its icon alone under `rem` of bar, and its words from there. */
export const wordsFrom = (rem: string, names: (string | RegExp)[]) => {
  for (const name of names) {
    const button = slot().getByRole('button', {name});
    expect(button.querySelector('span')).toHaveClass('sr-only', `@[${rem}]/headerbar:not-sr-only`);
    expect(button.querySelector('svg')).toHaveClass(`@[${rem}]/headerbar:mr-1.5`);
  }
};
