/**
 * The browser's Back and Forward: they ask like every other exit, and while the question is open the page
 * and its address stay. Nothing is added to the history, or lost from it.
 */
import {Suspense, use, useState} from 'react';
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {BrowserRouter, Route, Routes} from 'react-router';
import {beforeEach, describe, expect, it, vi} from 'vitest';

/** How many listened for Back before anything was on screen, the router included. */
const early = vi.hoisted(() => {
  const count = {popstate: 0};
  const add = window.addEventListener;
  window.addEventListener = function (this: Window, ...args: Parameters<typeof add>) {
    if (args[0] === 'popstate') count.popstate += 1;
    return add.apply(this, args);
  } as typeof add;
  return count;
});
vi.mock('@/integrations/supabase/client', () => ({supabase: {}}));

import {LeaveGuardDialog} from '@/components/layout/LeaveGuardDialog';
import {useGuardedNavigate, useLeaveGuard} from '@/hooks/useLeaveGuard';
import {layout} from '@/lib/copy/layout';
import {useLeaveGuardStore} from '@/stores/leaveGuard';

const listenersAtImport = early.popstate;
const page = {edit: (_dirty: boolean): void => undefined};
/** While set, the next page's code is still on its way. */
let code: Promise<void> | null = null;

function Links() {
  const go = useGuardedNavigate();
  return ['/first', '/second', '/page', '/page?view=2', '/next', '/slow'].map((to) => (
    <button key={to} onClick={() => go(to)}>{`go ${to}`}</button>
  ));
}
function Page() {
  'use no memo'; // kept: hands its setter to the test
  const [dirty, setDirty] = useState(false);
  Object.assign(page, {edit: setDirty});
  useLeaveGuard(dirty, (to) => to.startsWith('/page'));
  return <p>the page</p>;
}
function Slow() {
  if (code) use(code);
  return <p>slow page</p>;
}

const url = () => window.location.pathname + window.location.search;
const questions = () => screen.queryAllByRole('alertdialog');
const go = (to: string) => userEvent.click(screen.getByRole('button', {name: `go ${to}`}));
const answer = async (name: string) =>
  userEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', {name}));
const step = (move: () => void) =>
  act(async () => {
    move();
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
const back = () => step(() => window.history.back());
const forward = () => step(() => window.history.forward());
const asksAt = (address: string) =>
  waitFor(() => {
    expect(questions()).toHaveLength(1);
    expect(url()).toBe(address);
  });
const lands = async (address: string, text: string) => {
  expect(await screen.findByText(text)).toBeInTheDocument();
  await waitFor(() => expect(url()).toBe(address));
  expect(questions()).toHaveLength(0);
};

/** The page, two presses away from where the person began. */
async function arrive() {
  window.history.pushState(null, '', '/first');
  render(
    <BrowserRouter>
      <LeaveGuardDialog />
      <Links />
      <Suspense fallback={<p>loading</p>}>
        <Routes>
          <Route path="/first" element={<p>first page</p>} />
          <Route path="/second" element={<p>second page</p>} />
          <Route path="/page" element={<Page />} />
          <Route path="/next" element={<p>next page</p>} />
          <Route path="/slow" element={<Slow />} />
        </Routes>
      </Suspense>
    </BrowserRouter>,
  );
  await go('/second');
  await go('/page');
  await screen.findByText('the page');
}

beforeEach(() => {
  useLeaveGuardStore.setState(useLeaveGuardStore.getInitialState(), true);
  code = null;
});

describe("leave guard: the browser's Back and Forward", () => {
  it('hears them before the router does', () => {
    // Chromium calls a window's listeners in the order they were added, `capture` or not: one added as the
    // page mounts is too late.
    expect(listenersAtImport).toBe(1);
  });

  it('a question about something no page holds stays on Back, and so does the page', async () => {
    await arrive();
    act(() =>
      useLeaveGuardStore.setState({
        waiting: {run: vi.fn(), to: null, pages: [], canSave: false, saving: false, quiet: false, endsSession: true, refused: ['An answer was refused.']},
      }),
    );
    await asksAt('/page');
    await back();
    await asksAt('/page');
    await answer(layout.leaveStay);
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(url()).toBe('/page');
  });

  it.each([
    ['one Back', () => window.history.back(), '/second', 'second page'],
    [
      'two Backs in the same moment',
      () => {
        window.history.back();
        window.history.back();
      },
      '/second',
      'second page',
    ],
    ['a Back over two pages', () => window.history.go(-2), '/first', 'first page'],
  ] as const)('%s asks, and the page and its address stay', async (_name, move, to, text) => {
    await arrive();
    act(() => page.edit(true));
    await step(move);
    await asksAt('/page');
    await answer(layout.leaveStay);
    await waitFor(() => expect(questions()).toHaveLength(0));
    expect(url()).toBe('/page');
    expect(screen.getByText('the page')).toBeInTheDocument();

    // Asked anew; another Back over the question is no answer.
    await step(move);
    await asksAt('/page');
    await back();
    await asksAt('/page');
    await answer(layout.leaveConfirm);
    await lands(to, text);

    await step(() => window.history.go(to === '/first' ? 2 : 1));
    await lands('/page', 'the page');
  });

  it('runs by itself once the page saved its edits', async () => {
    await arrive();
    act(() => page.edit(true));
    await back();
    await asksAt('/page');
    act(() => page.edit(false));
    await lands('/second', 'second page');
  });

  it('a step back that the browser drops is made again', async () => {
    await arrive();
    act(() => page.edit(true));
    const dropped = vi.spyOn(window.history, 'go').mockImplementationOnce(() => undefined);
    await back();
    await asksAt('/page');
    expect(dropped).toHaveBeenCalledTimes(2);
    dropped.mockRestore();
  });

  it('asks on Forward too', async () => {
    await arrive();
    await go('/next');
    await back();
    await lands('/page', 'the page');
    act(() => page.edit(true));
    await forward();
    await asksAt('/page');
    await answer(layout.leaveConfirm);
    await lands('/next', 'next page');
  });

  it('asks nothing without edits, or when the page stays', async () => {
    await arrive();
    await back();
    await lands('/second', 'second page');
    await forward();
    await lands('/page', 'the page');
    act(() => page.edit(true));
    await go('/page?view=2');
    expect(url()).toBe('/page?view=2');
    await back();
    await lands('/page', 'the page');
    expect(useLeaveGuardStore.getState().pages).toHaveLength(1);
  });

  it('a second Back while the next page still loads does not ask again', async () => {
    await arrive();
    act(() => page.edit(true));
    await go('/slow');
    code = new Promise(() => undefined);
    await answer(layout.leaveConfirm);
    expect(url()).toBe('/slow');
    await back(); // to the page itself
    expect(questions()).toHaveLength(0);
    await back();
    await asksAt('/page');
  });
});
