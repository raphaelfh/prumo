/**
 * *Save and leave*: the page saves first, and the exit runs once nothing would be lost. A save that does
 * not go through keeps the person on the page, at the reason.
 */
import {useState} from 'react';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter, useLocation} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({supabase: {}}));
vi.mock('@/components/layout/SidebarFooter', () => ({SidebarFooter: () => null}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {MobileSidebar} from '@/components/layout/MobileSidebar';
import {useGuardedAction, useGuardedNavigate, useLeaveGuard} from '@/hooks/useLeaveGuard';
import {layout} from '@/lib/copy/layout';
import {useLeaveGuardStore, type SaveOutcome} from '@/stores/leaveGuard';
import {clearAllStartText, keepStartText} from '@/stores/protocolStartText';

/** The test answers for the server, one save at a time. */
const server = {saves: 0, answer: (_outcome: SaveOutcome): void => undefined};
const save = () => {
  server.saves += 1;
  return new Promise<SaveOutcome>((resolve) => {
    server.answer = resolve;
  });
};
const signOut = vi.fn();
const page = {
  edit: (_dirty: boolean): void => undefined,
  editAside: (_dirty: boolean): void => undefined,
  savesItself: (_itself: boolean): void => undefined,
};

/** Two parts of one page, each with a guard of its own, and a list whose rows are moves inside it. */
function Page() {
  'use no memo'; // kept: hands its setters to the test
  const [dirty, setDirty] = useState(false);
  const [dirtyAside, setDirtyAside] = useState(false);
  const [row, setRow] = useState(1);
  const [savesItself, setSavesItself] = useState(false);
  const [drawer, setDrawer] = useState(false);
  Object.assign(page, {edit: setDirty, editAside: setDirtyAside, savesItself: setSavesItself});
  const move = useLeaveGuard(dirty, () => false, {save, savesItself});
  useLeaveGuard(dirtyAside, () => false, {save});
  const go = useGuardedNavigate();
  const guarded = useGuardedAction();
  return (
    <>
      <button onClick={() => go('/elsewhere')}>leave</button>
      <button onClick={() => guarded(signOut)}>sign out</button>
      <button onClick={() => move(() => setRow(row + 1))}>{`row ${row}`}</button>
      <button>the reason</button>
      <button onClick={() => setDrawer(true)}>menu</button>
      <MobileSidebar open={drawer} onOpenChange={setDrawer} projectId="p1" activeTab="protocol" />
      <output data-testid="where">{useLocation().pathname}</output>
    </>
  );
}

const question = () => screen.queryByRole('alertdialog');
const button = (name: string) => within(screen.getByRole('alertdialog')).getByRole('button', {name});
const press = (name: string) => userEvent.click(screen.getByRole('button', {name}));
const goTo = () => screen.getByRole('button', {name: 'the reason', hidden: true}).focus();
const where = () => screen.getByTestId('where').textContent;
const gone = () => waitFor(() => expect(question()).toBeNull());
/** What a page does on a save that went through: it holds nothing any more, and says so. */
const saved = (edit: (dirty: boolean) => void) =>
  act(async () => {
    edit(false);
    server.answer('saved');
  });

beforeEach(() => {
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  clearAllStartText();
  signOut.mockClear();
  server.saves = 0;
  render(
    <MemoryRouter initialEntries={['/page']}>
      <Page />
      <LeaveGuardDialog />
    </MemoryRouter>,
  );
  act(() => page.edit(true));
});

describe('leave guard: a page that can save', () => {
  it.each([
    ['leave', '/elsewhere', 0],
    ['sign out', '/page', 1],
  ])('%s: Save and leave saves first, and leaves once it is saved', async (exit, lands, signOuts) => {
    await press(exit);
    await press(layout.leaveSave);

    // On its way: the question stands, and a second press sends no other save.
    expect(button(layout.leaveSaving)).toBeDisabled();
    expect(button(layout.leaveConfirm)).toBeDisabled();
    expect(server.saves).toBe(1);
    expect(where()).toBe('/page');
    expect(signOut).not.toHaveBeenCalled();

    await saved(page.edit);
    await gone();
    expect(where()).toBe(lands);
    expect(signOut).toHaveBeenCalledTimes(signOuts);
  });

  it('a save that does not go through keeps the person here, at the reason, with the edits still guarded', async () => {
    await press('leave');
    await press(layout.leaveSave);
    await act(async () => server.answer({goTo}));

    await gone();
    await waitFor(() => expect(screen.getByRole('button', {name: 'the reason'})).toHaveFocus());
    expect(where()).toBe('/page');

    // It is asked anew, and may leave without saving then.
    await press('leave');
    await press(layout.leaveConfirm);
    expect(where()).toBe('/elsewhere');
  });

  it('asked from the phone drawer, a refused save closes it: the reason is behind it', async () => {
    await press('menu');
    await press('Articles');
    await press(layout.leaveSave);
    await act(async () => server.answer({goTo}));

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await gone();
    // The drawer gives focus back a moment after it is gone; it may not take it from the reason.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.getByRole('button', {name: 'the reason'})).toHaveFocus();
  });

  it('Keep editing while it saves: the save lands, and nobody is moved', async () => {
    await press('leave');
    await press(layout.leaveSave);
    await press(layout.leaveStay);
    await saved(page.edit);
    await gone();
    expect(where()).toBe('/page');
  });

  it('start text that signing out would lose too is asked about after the save', async () => {
    act(() => keepStartText('p1', 'Do statins help?'));
    await press('sign out');
    await press(layout.leaveSave);
    await saved(page.edit);

    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent(layout.leaveLosesText));
    expect(screen.queryByRole('button', {name: layout.leaveSave})).toBeNull();
    expect(button(layout.leaveConfirm)).toBeEnabled();
    expect(signOut).not.toHaveBeenCalled();
  });

  it('two parts of a page hold edits: both are saved before it leaves', async () => {
    act(() => page.editAside(true));
    await press('leave');
    await press(layout.leaveSave);
    await saved(page.edit);
    expect([server.saves, where()]).toEqual([2, '/page']);
    await saved(page.editAside);
    await waitFor(() => expect(where()).toBe('/elsewhere'));
  });

  it('a move inside the page asks about its own edits, and runs at once without any', async () => {
    await press('row 1');
    await press(layout.leaveStay);
    await waitFor(() => expect(screen.getByRole('button', {name: 'row 1'})).toHaveFocus());

    await press('row 1');
    await press(layout.leaveSave);
    await saved(page.edit);
    await gone();
    await press('row 2');
    expect(question()).toBeNull();
    expect(screen.getByRole('button', {name: 'row 3'})).toBeInTheDocument();
  });
});

describe('leave guard: a page that saves itself in a moment', () => {
  beforeEach(() => act(() => page.savesItself(true)));
  const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

  it.each([
    ['leave', '/elsewhere', 0],
    ['sign out', '/page', 1],
  ])('%s waits for the save, and asks nothing', async (exit, lands, signOuts) => {
    await press(exit);
    expect(server.saves).toBe(1);
    expect(where()).toBe('/page');
    expect(signOut).not.toHaveBeenCalled();
    await saved(page.edit);
    expect(question()).toBeNull();
    expect(where()).toBe(lands);
    expect(signOut).toHaveBeenCalledTimes(signOuts);
  });

  it('a save that fails asks, and the person may leave without it', async () => {
    await press('leave');
    await act(async () => server.answer('failed'));
    expect(button(layout.leaveSave)).toBeEnabled();
    expect(where()).toBe('/page');
    await press(layout.leaveConfirm);
    expect(where()).toBe('/elsewhere');
  });

  it('a save that takes long says so, and the person may stay', async () => {
    await press('leave');
    await wait(200);
    expect(question()).toBeNull();
    await wait(600);
    expect(button(layout.leaveSaving)).toBeDisabled();
    await press(layout.leaveStay);
    await saved(page.edit);
    await gone();
    expect(where()).toBe('/page');
  });

  it('with a part beside it that does not, it asks at once', async () => {
    act(() => page.editAside(true));
    await press('leave');
    expect(button(layout.leaveSave)).toBeEnabled();
    expect(server.saves).toBe(0);
  });

  it('closing the tab asks nothing: what it holds is sent then', async () => {
    const closing = () => {
      const event = new Event('beforeunload', {cancelable: true});
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    act(() => page.savesItself(false));
    expect(closing()).toBe(true);
  });
});
