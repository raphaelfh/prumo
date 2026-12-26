/** The final mark in the page's header: the label, the button, the two dialogs and where focus goes. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {act, fireEvent, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {ProtocolPage} from '@/components/protocol/ProtocolPage';
import {HeaderActionsProvider, useHeaderActions} from '@/contexts/HeaderActionsContext';
import {protocolFinal} from '@/lib/copy/protocolFinal';
import {fieldId, type ProtocolFieldKey, type ProtocolRead} from '@/lib/protocol/fields';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {createProtocolServer, previousRead, protocolReadWith, sampleValue} from '@/test/helpers/protocolFixtures';
import {server} from '@/test/mocks/server';

const ROUTE = '*/api/v1/projects/p1/protocol';
const MARK = 'Mark as final';

function Slot() {
  return <div data-testid="slot">{useHeaderActions()}</div>;
}
const slot = () => within(screen.getByTestId('slot'));

type Values = NonNullable<Parameters<typeof createProtocolServer>[0]>;
type Need = ProtocolRead['needs'][number];
type Fake = ReturnType<typeof createProtocolServer>;

/** Every needed field written but those `open` picks. */
function written(open: (need: Need) => boolean = () => false): Values {
  const needs = protocolReadWith({}).needs.filter((need) => !open(need));
  return Object.fromEntries(needs.map((need) => [need.key, sampleValue(need.key as ProtocolFieldKey)]));
}
/** Two of the protocol and one of registration open. */
const twoOpen = () => written((need) => ['review_rationale', 'search_strategy', 'protocol_metadata.funding'].includes(need.key));

async function mount({
  values = written(),
  read,
  waitFor: label = 'Title',
}: {values?: Values; read?: (stored: ProtocolRead) => ProtocolRead; waitFor?: string | null} = {}) {
  const fake = createProtocolServer(values);
  server.use(...fake.handlers, fake.versionRead);
  if (read) server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: read(fake.read())})));
  const queryClient = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects/p1?tab=protocol']}>
        <HeaderActionsProvider>
          <Slot />
          <ProtocolPage projectId="p1" projectName="Heart study" />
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
  return {fake, queryClient, reread};
}

/** jsdom has no container queries: this stands for the width at which the bar folds its controls away. */
const hideFolded = () => {
  const style = document.createElement('style');
  style.textContent = '.hidden { display: none; }';
  document.head.append(style);
  onTestFinished(() => style.remove());
};
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const more = () => slot().getByRole('button', {name: 'More actions'});
const versions = () => slot().getByRole('button', {name: /^Versions/});
const openMenu = async () => {
  await userEvent.click(more());
  await screen.findByRole('menuitem', {name: 'Copy for PROSPERO'});
};
const closeMenu = async () => {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};
const markButton = () => slot().queryByRole('button', {name: MARK});
const dialog = () => screen.getByRole('dialog');
const openMark = async () => {
  await userEvent.click(slot().getByRole('button', {name: MARK}));
  return dialog();
};
const confirmName = /^Mark as final( with \d+ open)?$/;
const confirm = () => userEvent.click(within(dialog()).getByRole('button', {name: confirmName}));
const closed = () => waitFor(() => expect(screen.queryByRole('dialog') ?? screen.queryByRole('alertdialog')).toBeNull());
const openWithdraw = async () => {
  await openMenu();
  await userEvent.click(screen.getByRole('menuitem', {name: 'Withdraw final mark'}));
  return screen.findByRole('alertdialog');
};
const withdraw = () => userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name: 'Withdraw'}));
/** Marked by a colleague before the page is read. */
async function mountMarked(over: {read?: (stored: ProtocolRead) => ProtocolRead} = {}) {
  const view = await mount(over);
  view.fake.externalMark('final');
  await view.reread();
  return view;
}

/** The button shows its icon alone under `rem` of bar, and its words from there. */
const wordsFrom = (rem: string, names: (string | RegExp)[]) => {
  for (const name of names) {
    const button = slot().getByRole('button', {name});
    expect(button.querySelector('span')).toHaveClass('sr-only', `@[${rem}]/headerbar:not-sr-only`);
    expect(button.querySelector('svg')).toHaveClass(`@[${rem}]/headerbar:mr-1.5`);
  }
};
beforeEach(() => {
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.success).mockClear();
});

describe('the final mark in the header', () => {
  it('the previous API: nothing new in the bar or the menu', async () => {
    hideFolded();
    await mount({read: (stored) => previousRead({document: stored.document})});
    expect(markButton()).toBeNull();
    expect(slot().queryByText(/Final/)).toBeNull();
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: /final/i})).toBeNull();
  });

  it('an empty protocol, and the start box: nothing', async () => {
    hideFolded();
    await mount({values: {}, read: (stored) => ({...stored, is_empty: true, version: null}), waitFor: null});
    const byHand = await screen.findByRole('button', {name: 'Fill it in myself'});
    expect(markButton()).toBeNull();
    await userEvent.click(byHand);
    await screen.findByLabelText('Title');
    expect(markButton()).toBeNull();
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: /final/i})).toBeNull();
  });

  it('text with no saved version can be marked', async () => {
    const bodies: unknown[] = [];
    const unsaved = (stored: ProtocolRead): ProtocolRead => ({...stored, version: null, base_version: 1});
    const {fake} = await mount({read: unsaved});
    server.use(
      http.post(`${ROUTE}/marks`, async ({request}) => {
        bodies.push(await request.json());
        return HttpResponse.json({ok: true, data: unsaved(fake.read())});
      }),
    );
    await openMark();
    await confirm();
    await closed();
    expect(bodies).toEqual([{kind: 'final', base_version: 1, last_mark: null}]);
  });

  it('lists the open fields of the saved text, registration folded', async () => {
    await mount({values: twoOpen()});
    // Typed and not saved: the mark covers the saved text, which still has it open.
    await userEvent.type(screen.getByLabelText('Rationale'), 'Because.');
    const inside = within(await openMark());
    expect(inside.getByText('Mark the protocol as final')).toBeInTheDocument();
    expect(inside.getByText('You can keep editing. Later changes are listed as amendments.')).toBeInTheDocument();
    expect(inside.getByRole('heading', {name: 'Still open'})).toBeInTheDocument();
    const rows = () => inside.getAllByRole('listitem').map((row) => row.textContent);
    expect(rows()).toEqual(['RationaleGo to field', 'Search strategyGo to field']);
    expect(inside.queryByText('Funding')).toBeNull();
    await userEvent.click(inside.getByRole('button', {name: 'Registration fields still open (1)'}));
    expect(rows()).toHaveLength(3);
    expect(inside.getByText('Funding')).toBeInTheDocument();
  });

  it('the button counts the open fields without registration; with none it says so and has no number', async () => {
    const {fake, reread} = await mount({values: twoOpen()});
    expect(within(await openMark()).getByRole('button', {name: 'Mark as final with 2 open'})).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await closed();
    fake.externalWrite(written((need) => need.section === 'registration'));
    await reread();
    const inside = within(await openMark());
    expect(inside.getByText('No field of the protocol is open.')).toBeInTheDocument();
    expect(inside.queryByRole('listitem')).toBeNull();
    expect(inside.getByRole('button', {name: MARK})).toBeInTheDocument();
  });

  it('Go to field closes the dialog and the field has the focus', async () => {
    await mount({values: twoOpen()});
    const inside = within(await openMark());
    // Each row's button says which field it goes to.
    expect(inside.getByRole('button', {name: 'Go to field Rationale'})).toBeInTheDocument();
    await userEvent.click(inside.getByRole('button', {name: 'Go to field Search strategy'}));
    await closed();
    await settle();
    expect(document.activeElement?.id).toBe(fieldId('search_strategy'));
  });

  it('says that unsaved edits are not covered, and when screening has already begun', async () => {
    const unsaved = 'You have unsaved edits. This covers the saved text, not those edits.';
    const begun = 'Screening has already begun. The record will say so.';
    const {fake, reread} = await mount();
    await openMark();
    expect(screen.queryByText(unsaved)).toBeNull();
    expect(screen.queryByText(begun)).toBeNull();
    await userEvent.keyboard('{Escape}');
    await closed();
    fake.beginScreening();
    await reread();
    await userEvent.type(screen.getByLabelText('Title'), ' typed');
    await openMark();
    expect(screen.getByText(unsaved)).toBeInTheDocument();
    expect(screen.getByText(begun)).toBeInTheDocument();
  });

  it('then shows Final, the version and the date, and later no, one or two changes', async () => {
    const {fake, reread} = await mount();
    await openMark();
    await confirm();
    await closed();
    expect(toast.success).toHaveBeenCalledWith('The protocol is marked as final.');
    expect(slot().getByText('Final · v3 · Dec 24, 2026')).toBeInTheDocument();
    expect(markButton()).toBeNull();
    // The button went: focus is on Versions.
    await waitFor(() => expect(versions()).toHaveFocus());
    fake.externalWrite({review_title: 'Another'});
    await reread();
    expect(slot().getByText('Final · v3 · Dec 24, 2026 · 1 change since')).toBeInTheDocument();
    fake.externalWrite({review_rationale: 'Another', 'protocol_metadata.funding': 'not counted'});
    await reread();
    expect(slot().getByText('Final · v3 · Dec 24, 2026 · 2 changes since')).toBeInTheDocument();
    fake.externalMark('amendment');
    await reread();
    expect(slot().getByText('Amendment 1 · v5')).toBeInTheDocument();
  });

  it('a cancelled mark dialog gives focus back to its button, or to More actions when folded', async () => {
    await mount();
    await openMark();
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}));
    await closed();
    await waitFor(() => expect(slot().getByRole('button', {name: MARK})).toHaveFocus());
    hideFolded();
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', {name: MARK}));
    await userEvent.keyboard('{Escape}');
    await closed();
    await waitFor(() => expect(more()).toHaveFocus());
  });

  it('refused over an unsaved edit of the same field: focus goes to the choice the clash asks for', async () => {
    const {fake} = await mount();
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    await openMark();
    fake.externalWrite({review_title: 'theirs'});
    await confirm();
    await closed();
    await settle();
    expect(screen.getByRole('button', {name: 'Load latest'})).toHaveFocus();
    expect(markButton()).toBeDisabled();
  });

  it.each(['Escape', 'Cancel'])('closed by %s while the mark is on its way: Mark is off, so focus goes to Versions', async (how) => {
    const {fake} = await mount();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.post(`${ROUTE}/marks`, async () => {
        await held;
        return HttpResponse.json({ok: true, data: fake.read()});
      }),
    );
    await openMark();
    await confirm();
    if (how === 'Escape') await userEvent.keyboard('{Escape}');
    else await userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}));
    await closed();
    await waitFor(() => expect(versions()).toHaveFocus());
    await act(async () => release());
  });

  /** The dialog is gone by itself, nothing is said, and the focus is where it goes after any close. */
  const closedByTheRead = async (focused: () => HTMLElement) => {
    await closed();
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(focused()).toHaveFocus());
  };

  it('a colleague marks it under the open mark dialog: it closes, and does not come back', async () => {
    const {fake, reread} = await mount();
    await openMark();
    fake.externalMark('final');
    await reread();
    await closedByTheRead(versions);
    fake.externalMark('withdrawn');
    await reread();
    expect(markButton()).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the answer of my own mark was lost: the read that shows it closes the dialog', async () => {
    const {fake, reread} = await mount();
    await openMark();
    fake.loseNextMarkAnswer();
    await confirm();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not record this. Try again.'));
    vi.mocked(toast.error).mockClear();
    await reread();
    await closedByTheRead(versions);
  });

  it.each([
    ['may no longer edit', (stored: ProtocolRead): ProtocolRead => ({...stored, can_edit: false})],
    ['the protocol was emptied', (stored: ProtocolRead): ProtocolRead => ({...stored, is_empty: true})],
  ])('under the open mark dialog, %s: it closes', async (_why, change) => {
    const {fake, reread} = await mount();
    await openMark();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: change(fake.read())})));
    await reread();
    await closedByTheRead(versions);
  });

  it.each([
    ['a colleague amends', (fake: Fake) => (fake.externalWrite({review_title: 'Amended'}), fake.externalMark('amendment'))],
    ['a colleague withdraws', (fake: Fake) => fake.externalMark('withdrawn')],
    ['screening begins', (fake: Fake) => fake.beginScreening()],
  ])('under the open withdraw dialog, %s: it closes', async (_why, happen) => {
    const {fake, reread} = await mountMarked();
    await openWithdraw();
    happen(fake);
    await reread();
    await closedByTheRead(more);
  });

  it('under the open withdraw dialog, the member may no longer edit: it closes', async () => {
    const {fake, reread} = await mountMarked();
    await openWithdraw();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: {...fake.read(), can_edit: false}})));
    await reread();
    await closedByTheRead(more);
  });

  it('a member who cannot edit sees the label and no button, in the bar and folded', async () => {
    await mountMarked({read: (stored) => ({...stored, can_edit: false})});
    const label = 'Final · v3 · Dec 24, 2026';
    expect(slot().getByText(label)).toBeInTheDocument();
    expect(markButton()).toBeNull();
    hideFolded();
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: MARK})).toBeNull();
    expect(screen.queryByRole('menuitem', {name: 'Withdraw final mark'})).toBeNull();
    const item = screen.getByRole('menuitem', {name: label});
    await userEvent.click(item);
    expect(screen.getByRole('menu')).toBeInTheDocument();
  });

  it('a reader of a protocol that is not final has no button either', async () => {
    await mount({read: (stored) => ({...stored, can_edit: false})});
    expect(markButton()).toBeNull();
    hideFolded();
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: /final/i})).toBeNull();
  });

  it('Withdraw is in the menu only when the server allows it, and asks first; then Mark as final is back', async () => {
    const {fake, reread} = await mount();
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: 'Withdraw final mark'})).toBeNull();
    await closeMenu();
    fake.externalMark('final');
    await reread();
    const asked = within(await openWithdraw());
    expect(asked.getByText('Withdraw the final mark?')).toBeInTheDocument();
    expect(
      asked.getByText('The protocol goes back to not final. The withdrawal is recorded and stays in the versions. The text does not change.'),
    ).toBeInTheDocument();
    await waitFor(() => expect(asked.getByRole('button', {name: 'Cancel'})).toHaveFocus());
    await userEvent.click(asked.getByRole('button', {name: 'Cancel'}));
    await closed();
    await waitFor(() => expect(more()).toHaveFocus());
    expect(fake.marks()).toEqual(['final']);
    await openWithdraw();
    await withdraw();
    await closed();
    expect(fake.marks()).toEqual(['final', 'withdrawn']);
    expect(toast.success).toHaveBeenCalledWith('The final mark was withdrawn.');
    expect(slot().getByRole('button', {name: MARK})).toBeInTheDocument();
    expect(slot().queryByText(/^Final/)).toBeNull();
    await waitFor(() => expect(more()).toHaveFocus());
  });

  it('Withdraw is not offered once screening has begun', async () => {
    const {fake, reread} = await mount();
    fake.beginScreening();
    fake.externalMark('final');
    await reread();
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: 'Withdraw final mark'})).toBeNull();
  });

  it('a failed write keeps the mark dialog, and the withdraw dialog, open as they were', async () => {
    const {fake} = await mount({values: twoOpen()});
    fake.failSaves('network');
    const inside = within(await openMark());
    await userEvent.click(inside.getByRole('button', {name: 'Registration fields still open (1)'}));
    await confirm();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not record this. Try again.'));
    expect(inside.getByText('Funding')).toBeInTheDocument();
    await waitFor(() => expect(inside.getByRole('button', {name: confirmName})).not.toHaveAttribute('aria-disabled', 'true'));
    fake.failSaves(null);
    await confirm();
    await closed();

    vi.mocked(toast.error).mockClear();
    await openWithdraw();
    fake.failSaves('network');
    await withdraw();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not record this. Try again.'));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(fake.marks()).toEqual(['final']);
  });

  it.each([
    ['changed', 'Someone changed the protocol or its mark meanwhile, so nothing was recorded. The page now shows the latest.'],
    ['begun', 'Screening has begun, so the mark stays.'],
    ['not possible', 'This is no longer possible. The page now shows the latest.'],
  ])('refused: %s, in its words', async (which, sentence) => {
    const {fake} = which === 'begun' ? await mountMarked() : await mount();
    if (which === 'begun') {
      await openWithdraw();
      fake.beginScreening();
      await withdraw();
    } else {
      await openMark();
      if (which === 'changed') fake.externalWrite({review_title: 'By a colleague'});
      else {
        server.use(
          http.post(`${ROUTE}/marks`, () =>
            HttpResponse.json({ok: false, error: {code: 'PROTOCOL_MARK_NOT_POSSIBLE', message: 'no'}}, {status: 409}),
          ),
        );
      }
      await confirm();
    }
    await closed();
    expect(toast.error).toHaveBeenCalledWith(sentence);
    expect(toast.success).not.toHaveBeenCalled();
    const target = which === 'begun' ? more() : slot().getByRole('button', {name: MARK});
    await waitFor(() => expect(target).toHaveFocus());
  });

  it('is off while a field waits for a choice', async () => {
    hideFolded();
    const {fake, reread} = await mount();
    fake.externalMark('final');
    await reread();
    fake.externalWrite({review_title: 'theirs'});
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Save'}));
    await closed();
    await screen.findByRole('button', {name: 'Keep mine'});
    await openMenu();
    expect(screen.getByRole('menuitem', {name: 'Withdraw final mark'})).toHaveAttribute('aria-disabled', 'true');
  });

  it('is off while a field waits for a choice, the button too', async () => {
    const {fake} = await mount();
    fake.externalWrite({review_title: 'theirs'});
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    expect(slot().getByRole('button', {name: MARK})).toBeEnabled();
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Save'}));
    await closed();
    await screen.findByRole('button', {name: 'Keep mine'});
    expect(slot().getByRole('button', {name: MARK})).toBeDisabled();
  });

  it('is off while a save is on its way', async () => {
    const {fake} = await mount();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.patch(ROUTE, async () => {
        await held;
        return HttpResponse.json({ok: true, data: fake.read()});
      }),
    );
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    fireEvent.click(within(dialog()).getByRole('button', {name: 'Save'}));
    // The save dialog stays over the page until the answer: the button behind it is off.
    await waitFor(() => expect(screen.getByTestId('slot').querySelector('#protocol-mark-button')).toBeDisabled());
    await act(async () => release());
  });

  it('folds and unfolds with the bar, offered once', async () => {
    const label = 'Final · v3 · Dec 24, 2026';
    const {fake, reread} = await mount();
    expect(slot().getByRole('button', {name: MARK})).toHaveClass('hidden', '@[24rem]/headerbar:inline-flex');
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: MARK})).toBeNull();
    await closeMenu();
    fake.externalMark('final');
    await reread();
    // One line, from the width where the whole bar holds it.
    expect(slot().getByText(label)).toHaveClass('hidden', 'whitespace-nowrap', '@[61.75rem]/headerbar:inline');
    expect(slot().getByText(label)).not.toHaveAttribute('role');
    expect(slot().getByText(label)).not.toHaveAttribute('aria-live');
    await openMenu();
    expect(screen.queryByRole('menuitem', {name: label})).toBeNull();
    await closeMenu();
    hideFolded();
    await openMenu();
    expect(screen.getAllByRole('menuitem', {name: label})).toHaveLength(1);
    expect(screen.getAllByRole('menuitem', {name: 'Withdraw final mark'})).toHaveLength(1);
  });

  const shared = ['Connect AI agent', /^Versions/];

  it('beside Mark as final, the words come later', async () => {
    await mount();
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    wordsFrom('56.25rem', shared);
    wordsFrom('62rem', [MARK]);
    wordsFrom('46.25rem', ['Save']);
  });

  it('beside the final label, they come later still', async () => {
    await mountMarked();
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    wordsFrom('84rem', shared);
    // The primary action keeps its word in every state.
    wordsFrom('46.25rem', ['Save']);
  });

  it('who cannot edit has less in the bar, so the word comes sooner', async () => {
    await mountMarked({read: (stored) => ({...stored, can_edit: false})});
    wordsFrom('56.25rem', [/^Versions/]);
  });

  it('never says approved, validated or locked', () => {
    for (const sentence of Object.values(protocolFinal)) expect(sentence).not.toMatch(/approv|validat|lock/i);
  });
});

const RECORD = 'Record amendment';
const REASON = 'Why did the plan change?';
const CHANGED = 'Someone changed the protocol or its mark meanwhile, so nothing was recorded. The page now shows the latest.';
const recordButton = () => slot().queryByRole('button', {name: RECORD});
const reasonField = () => within(dialog()).getByRole('textbox', {name: REASON});
const confirmRecord = () => within(dialog()).getByRole('button', {name: RECORD});
const recordNow = () => userEvent.click(confirmRecord());
/** The list of changes in the dialog: the label of each field. */
const listed = () =>
  Array.from(within(dialog()).getByRole('list', {name: 'Changes since the mark'}).children).map((row) => row.querySelector('p')?.textContent);
const openAmend = async () => {
  await userEvent.click(slot().getByRole('button', {name: RECORD}));
  await within(dialog()).findByRole('list', {name: 'Changes since the mark'});
  return within(dialog());
};
const markBodies = (fake: Fake) => fake.requests.filter((entry) => entry.path === 'marks').map((entry) => entry.body);
/** Marked, and then changed: there is something to amend. */
async function mountAmendable(over: Values = {review_title: 'A new title'}) {
  const view = await mount();
  view.fake.externalMark('final');
  view.fake.externalWrite(over);
  await view.reread();
  return view;
}

describe('recording an amendment', () => {
  it('shows each changed field, before and now, and no other', async () => {
    const {fake} = await mountAmendable({
      review_title: 'A new title',
      'study_design.types': ['cohort'],
      // Differs between the two texts, and the server does not count it.
      'protocol_metadata.funding': 'A grant',
    });
    const inside = await openAmend();
    expect(inside.getByText('Record an amendment')).toBeInTheDocument();
    expect(inside.getByText('What changed since v3:')).toBeInTheDocument();
    expect(inside.getByText('An amendment cannot be changed or withdrawn later.')).toBeInTheDocument();
    expect(listed()).toEqual(['Title', 'Study designs']);
    expect(inside.getByText(String(sampleValue('review_title'))).tagName).toBe('DEL');
    expect(inside.getByText('A new title').tagName).toBe('INS');
    expect(inside.getByText('cohort').tagName).toBe('INS');
    expect(inside.queryByText('A grant')).toBeNull();
    expect(markBodies(fake)).toEqual([]);
  });

  it.each([
    ['A reviewer found a gap.', 'A reviewer found a gap.'],
    ['   ', null],
  ])('sends the reason %j as %j, says it is recorded and moves the focus on', async (typed, sent) => {
    const {fake} = await mountAmendable();
    const inside = await openAmend();
    expect(inside.getByText('Optional. Left empty, it reads "Reason not given".')).toBeInTheDocument();
    await userEvent.type(reasonField(), typed);
    await recordNow();
    await closed();
    expect(markBodies(fake)).toEqual([{kind: 'amendment', reason: sent, base_version: 4, last_mark: 1}]);
    expect(toast.success).toHaveBeenCalledWith('The amendment is recorded.');
    await waitFor(() => expect(versions()).toHaveFocus());
  });

  it('a cancelled dialog records nothing and gives focus back to its button', async () => {
    const {fake} = await mountAmendable();
    await openAmend();
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Cancel'}));
    await closed();
    await waitFor(() => expect(recordButton()).toHaveFocus());
    expect(markBodies(fake)).toEqual([]);
  });

  it('then reads Amendment 1 and the version, with no changes; the second starts from the first', async () => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    await recordNow();
    await closed();
    expect(slot().getByText('Amendment 1 · v4')).toBeInTheDocument();
    expect(recordButton()).toBeNull();
    fake.externalWrite({review_title: 'A third title'});
    await reread();
    const inside = await openAmend();
    expect(inside.getByText('What changed since v4:')).toBeInTheDocument();
    expect(inside.getByText('A new title').tagName).toBe('DEL');
    expect(inside.getByText('A third title').tagName).toBe('INS');
  });

  it('says when screening has already begun, and that unsaved edits are not covered', async () => {
    const unsaved = 'You have unsaved edits. This covers the saved text, not those edits.';
    const begun = 'Screening has already begun. The record will say so.';
    const {fake, reread} = await mountAmendable();
    await openAmend();
    expect(screen.queryByText(unsaved)).toBeNull();
    expect(screen.queryByText(begun)).toBeNull();
    await userEvent.keyboard('{Escape}');
    await closed();
    fake.beginScreening();
    await reread();
    await userEvent.type(screen.getByLabelText('Rationale'), ' typed');
    await openAmend();
    expect(screen.getByText(unsaved)).toBeInTheDocument();
    expect(screen.getByText(begun)).toBeInTheDocument();
    // The list is of the saved text.
    expect(listed()).toEqual(['Title']);
  });

  it('loading, and failed with a retry; nothing can be recorded meanwhile', async () => {
    const {fake} = await mountAmendable();
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    server.use(
      http.get(`${ROUTE}/versions/:number`, async () => {
        await held;
        return HttpResponse.json({ok: false, error: {code: 'INTERNAL', message: 'no'}}, {status: 500});
      }),
    );
    await userEvent.click(slot().getByRole('button', {name: RECORD}));
    expect(within(dialog()).getByRole('status')).toHaveTextContent('Loading');
    expect(confirmRecord()).toBeDisabled();
    await act(async () => release());
    expect(await within(dialog()).findByText('The earlier text could not be loaded.')).toBeInTheDocument();
    expect(confirmRecord()).toBeDisabled();
    await userEvent.type(reasonField(), 'Why{Meta>}{Enter}{/Meta}');
    expect(markBodies(fake)).toEqual([]);
    server.use(fake.versionRead);
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Try again'}));
    await within(dialog()).findByRole('list', {name: 'Changes since the mark'});
    expect(confirmRecord()).toBeEnabled();
  });

  it('takes 2,000 characters, with the counter; Cmd+Enter records', async () => {
    const {fake} = await mountAmendable();
    const inside = await openAmend();
    expect(inside.getByText('0 / 2000')).toBeInTheDocument();
    await userEvent.click(reasonField());
    await userEvent.paste('x'.repeat(2001));
    expect(reasonField()).toHaveValue('x'.repeat(2000));
    expect(inside.getByText('2000 / 2000')).toBeInTheDocument();
    await userEvent.keyboard('{Meta>}{Enter}{/Meta}');
    await closed();
    expect(fake.marks()).toEqual(['final', 'amendment']);
  });

  it('failed, or refused with the new changes listed: the reason is still there', async () => {
    const {fake} = await mountAmendable();
    await openAmend();
    await userEvent.type(reasonField(), 'Kept words');
    fake.failSaves('network');
    await recordNow();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Could not record this. Try again.'));
    expect(reasonField()).toHaveValue('Kept words');
    fake.failSaves(null);
    fake.externalWrite({review_rationale: 'A colleague'});
    await waitFor(() => expect(confirmRecord()).not.toHaveAttribute('aria-disabled', 'true'));
    await recordNow();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
    await waitFor(() => expect(listed()).toEqual(['Title', 'Rationale']));
    expect(reasonField()).toHaveValue('Kept words');
    await recordNow();
    await closed();
    expect(fake.marks()).toEqual(['final', 'amendment']);
    expect(markBodies(fake).at(-1)).toMatchObject({reason: 'Kept words', base_version: 5});
  });

  it('refused and nothing left to record: it closes and says so', async () => {
    const {fake} = await mountAmendable();
    await openAmend();
    fake.externalMark('amendment');
    await recordNow();
    await closed();
    expect(toast.error).toHaveBeenCalledWith(CHANGED);
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a newer read while it is open: the list and the request follow', async () => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    fake.externalWrite({review_rationale: 'A colleague'});
    await reread();
    await waitFor(() => expect(listed()).toEqual(['Title', 'Rationale']));
    await recordNow();
    await closed();
    expect(markBodies(fake)).toEqual([{kind: 'amendment', reason: null, base_version: 5, last_mark: 1}]);
  });

  it('with unsaved edits the newer read waits, and the request names what is shown', async () => {
    const {fake, reread} = await mountAmendable();
    await userEvent.type(screen.getByLabelText('Keywords'), 'typed');
    await openAmend();
    fake.externalWrite({review_rationale: 'A colleague'});
    await reread();
    expect(listed()).toEqual(['Title']);
    await recordNow();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(CHANGED));
    expect(markBodies(fake)).toEqual([{kind: 'amendment', reason: null, base_version: 4, last_mark: 1}]);
  });

  it.each([
    ['the text is put back', (fake: Fake) => fake.externalWrite({review_title: sampleValue('review_title')})],
    ['a colleague amends', (fake: Fake) => fake.externalMark('amendment')],
    ['the member may no longer edit', (fake: Fake) => server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: {...fake.read(), can_edit: false}})))],
  ])('under the open dialog, %s: it closes', async (_why, happen) => {
    const {fake, reread} = await mountAmendable();
    await openAmend();
    happen(fake);
    await reread();
    await closed();
    expect(toast.error).not.toHaveBeenCalled();
    await waitFor(() => expect(versions()).toHaveFocus());
  });

  it('is off while a field waits for a choice', async () => {
    const {fake} = await mountAmendable();
    fake.externalWrite({review_title: 'theirs'});
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    expect(recordButton()).toBeEnabled();
    await userEvent.click(slot().getByRole('button', {name: 'Save'}));
    await userEvent.click(within(dialog()).getByRole('button', {name: 'Save'}));
    await closed();
    await screen.findByRole('button', {name: 'Keep mine'});
    expect(recordButton()).toBeDisabled();
  });

  it('takes the place of Mark as final, words from the wider bar, and folds into the menu', async () => {
    await mountAmendable();
    expect(markButton()).toBeNull();
    wordsFrom('70rem', [RECORD]);
    hideFolded();
    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', {name: RECORD}));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Record an amendment');
  });

  it('no changes, a reader, or the previous API: no button', async () => {
    const {reread, fake} = await mountMarked();
    expect(recordButton()).toBeNull();
    fake.externalWrite({review_title: 'Another'});
    await reread();
    expect(recordButton()).toBeInTheDocument();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: {...fake.read(), can_edit: false}})));
    await reread();
    expect(recordButton()).toBeNull();
    server.use(http.get(ROUTE, () => HttpResponse.json({ok: true, data: previousRead({document: fake.read().document})})));
    await reread();
    expect(recordButton()).toBeNull();
  });
});
