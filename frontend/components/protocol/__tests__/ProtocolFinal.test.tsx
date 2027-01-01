/** The final mark in the page's header: the label, the button, the two dialogs and where focus goes. */
import {act, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {getResponse, http, HttpResponse} from 'msw';
import {toast} from 'sonner';
import {beforeEach, describe, expect, it, onTestFinished, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: vi.fn(async () => ({data: {session: {access_token: 'test-token'}}}))}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('sonner', () => ({toast: {success: vi.fn(), error: vi.fn(), info: vi.fn()}}));

import {protocolFinal} from '@/lib/copy/protocolFinal';
import {fieldId, fieldLabel, type ProtocolRead} from '@/lib/protocol/fields';
import {previousRead} from '@/test/helpers/protocolFixtures';
import {serveStrategy} from '@/test/helpers/searchHarness';
import {server} from '@/test/mocks/server';
import {type Fake, ROUTE, closed, dialog, hideFolded, markButton, more, mount, mountMarked, openMenu, slot, versions, wordsFrom, written} from '@/test/helpers/protocolPage';

const MARK = 'Mark as final';

/** Two of the protocol and one of registration open. */
const twoOpen = () => written((need) => ['review_rationale', 'search_strategy', 'protocol_metadata.funding'].includes(need.key));

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
const closeMenu = async () => {
  await userEvent.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull());
};
const openMark = async () => {
  await userEvent.click(slot().getByRole('button', {name: MARK}));
  return dialog();
};
const confirmName = /^Mark as final( with \d+ open)?$/;
const confirm = () => userEvent.click(within(dialog()).getByRole('button', {name: confirmName}));
const openWithdraw = async () => {
  await openMenu();
  await userEvent.click(screen.getByRole('menuitem', {name: 'Withdraw final mark'}));
  return screen.findByRole('alertdialog');
};
const withdraw = () => userEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', {name: 'Withdraw'}));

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

  describe('a final protocol whose text was emptied', () => {
    const more = () => slot().getByRole('button', {name: 'More actions'});
    const startBox = () => screen.getByRole('button', {name: 'Fill it in myself'});
    async function mountEmptied() {
      const view = await mount({read: (stored) => ({...stored, is_empty: true}), waitFor: null});
      await screen.findByRole('button', {name: 'Fill it in myself'});
      // A mark answers with the same emptied protocol.
      server.use(
        http.post(`${ROUTE}/marks`, async ({request}) => {
          const answer = await (await getResponse(view.fake.handlers, request))!.json();
          return HttpResponse.json({...answer, data: {...answer.data, is_empty: true}});
        }),
      );
      view.fake.externalMark('final');
      view.fake.externalWrite({review_title: 'Changed since'});
      await view.reread();
      return view;
    }
    /** The bar at a width where a More actions with nothing in it is not drawn. */
    const wideBar = () => {
      const style = document.createElement('style');
      style.textContent = '[class*="headerbar:hidden"] { display: none; }';
      document.head.append(style);
      onTestFinished(() => style.remove());
    };

    it('the start box says it is final, what changed, and offers Record amendment and Withdraw', async () => {
      await mountEmptied();
      expect(startBox()).toBeInTheDocument();
      expect(slot().getByText('Final · v3 · Dec 24, 2026 · 1 change since')).toBeInTheDocument();
      expect(slot().getByRole('button', {name: 'Record amendment'})).toBeEnabled();
      expect(more().className).not.toContain('headerbar:hidden');
      await userEvent.click(more());
      expect(screen.getByRole('menuitem', {name: 'Withdraw final mark'})).toBeInTheDocument();
      expect(screen.queryByRole('menuitem', {name: /PROSPERO/})).toBeNull();
    });

    it('an amendment recorded there: the focus goes to Versions, and More goes once the label is drawn', async () => {
      await mountEmptied();
      await userEvent.click(slot().getByRole('button', {name: 'Record amendment'}));
      await within(dialog()).findByRole('list', {name: 'Changes since the mark'});
      await userEvent.click(within(dialog()).getByRole('button', {name: 'Record amendment'}));
      await closed();
      expect(slot().getByText('Amendment 1 · v4')).toBeInTheDocument();
      await waitFor(() => expect(versions()).toHaveFocus());
      // The label is all that is left to fold.
      expect(more()).toHaveClass('@[61.75rem]/headerbar:hidden');
    });

    it('withdrawn there: nothing final is left, and the focus stays in the bar', async () => {
      wideBar();
      await mountEmptied();
      await userEvent.click(more());
      await userEvent.click(screen.getByRole('menuitem', {name: 'Withdraw final mark'}));
      await userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name: 'Withdraw'}));
      await closed();
      expect(slot().queryByText(/Final/)).toBeNull();
      expect(slot().queryByRole('button', {name: 'Record amendment'})).toBeNull();
      await waitFor(() => expect(versions()).toHaveFocus());
    });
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

  it('names a field that still holds a blank of a starting text, and goes to the blank', async () => {
    const plan = 'protocol_metadata.screening_plan';
    await mount({values: {...written((need) => need.section === 'registration'), [plan]: 'Two reviewers, or [a third reviewer].'}});
    const inside = within(await openMark());
    expect(inside.getAllByRole('listitem').map((row) => row.textContent)).toEqual([
      `${fieldLabel(plan, {})}Fill in the [brackets] of the starting textGo to field`,
    ]);
    await userEvent.click(inside.getByRole('button', {name: /^Go to field/}));
    await closed();
    await waitFor(() => expect(document.activeElement?.id).toBe(fieldId(plan)));
    const area = document.activeElement as HTMLTextAreaElement;
    expect(area.value.slice(area.selectionStart, area.selectionEnd)).toBe('[a third reviewer]');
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
    // With no strategy in Search the text is the document's.
    serveStrategy(null);
    await mount({values: twoOpen()});
    const inside = within(await openMark());
    // Each row's button says which field it goes to.
    expect(inside.getByRole('button', {name: 'Go to field Rationale'})).toBeInTheDocument();
    await userEvent.click(inside.getByRole('button', {name: 'Go to field Search strategy'}));
    await closed();
    await settle();
    await waitFor(() => expect(document.activeElement?.id).toBe(fieldId('search_strategy')));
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
    expect(slot().getByRole('button', {name: MARK})).toHaveClass('hidden', '@[30.75rem]/headerbar:inline-flex');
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
    wordsFrom('59.75rem', shared);
    wordsFrom('65.5rem', [MARK]);
    wordsFrom('46.25rem', ['Save']);
  });

  it('beside the final label, they come later still', async () => {
    await mountMarked();
    await userEvent.type(screen.getByLabelText('Title'), ' mine');
    wordsFrom('90rem', shared);
    // The primary action keeps its word in every state.
    wordsFrom('46.25rem', ['Save']);
  });

  it('who cannot edit has less in the bar, so the word comes sooner', async () => {
    await mountMarked({read: (stored) => ({...stored, can_edit: false})});
    wordsFrom('59.75rem', [/^Versions/]);
  });

  it('never says approved, validated or locked', () => {
    for (const sentence of Object.values(protocolFinal)) expect(sentence).not.toMatch(/approv|validat|lock/i);
  });
});
