/** What the look of the strategy asks of it: room between targets, and what a press opens or refuses is in sight. */
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {Toaster} from '@/components/ui/sonner';
import {COARSE_HIT} from '@/components/ui/touch';
import {ThemeProvider} from '@/contexts/ThemeContext';
import {
  blocksStrategy,
  refusal,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  word,
} from '@/test/helpers/searchHarness';

const LATER = {timeout: 3000};

function start(setUp?: (pubmed: ReturnType<typeof servePubmed>) => void) {
  serveSearches(() => []);
  serveStrategy(strategyRead(blocksStrategy(word('asthma'))));
  const pubmed = servePubmed();
  setUp?.(pubmed);
  renderSearch(STRATEGY_PATH);
}
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  toast.dismiss();
});

describe('the form of a peer review', () => {
  const box = (name: string) => screen.getByRole('textbox', {name});

  it('says in each box what goes in it', async () => {
    start();
    await press('Record a review');
    expect(box('Reviewer')).toHaveAttribute('placeholder', 'Name of the person who read it');
    expect(box('Note (optional)')).toHaveAttribute('placeholder', 'What they asked to change');
  });

  it('a refused Save takes the focus to the first box to put right', async () => {
    start();
    await press('Record a review');
    await userEvent.clear(screen.getByLabelText('Reviewed on'));
    const form = screen.getByRole('form', {name: 'Peer review'});
    await userEvent.click(within(form).getByRole('button', {name: 'Save'}));
    expect(box('Reviewer')).toHaveFocus();
    await userEvent.type(box('Reviewer'), 'Ana');
    await userEvent.click(within(form).getByRole('button', {name: 'Save'}));
    expect(screen.getByLabelText('Reviewed on')).toHaveFocus();
  });

  it('opens whole inside the pane', async () => {
    start();
    await screen.findByRole('button', {name: 'Record a review'});
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    await press('Record a review');
    expect(scrolled.mock.contexts).toEqual([screen.getByRole('region', {name: 'Peer review'})]);
    expect(scrolled).toHaveBeenCalledWith({block: 'nearest'});
  });
});

it('a record that is opened is brought into the pane, and one that is closed moves nothing', async () => {
  start();
  await press('Best match');
  const [row] = await within(screen.getByRole('region', {name: 'Records'})).findAllByRole('button', {name: /^Record 1\b/});
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
  await userEvent.click(row);
  expect(scrolled.mock.contexts).toEqual([row.closest('li')]);
  expect(scrolled).toHaveBeenCalledWith({block: 'nearest'});
  await userEvent.click(row);
  expect(scrolled).toHaveBeenCalledTimes(1);
});

it('the spent quota is said only while the counts can be asked for again', async () => {
  const quota = 'Too many counts. Wait a minute, then press Count again.';
  start((pubmed) => (pubmed.conceptCount = () => refusal(429, 'RATE_LIMIT_EXCEEDED')));
  await screen.findByText(quota);
  expect(screen.getByRole('button', {name: 'Count again'})).toBeVisible();
  await userEvent.type(screen.getByRole('textbox', {name: 'Add a term'}), 'wheeze{Enter}');
  expect(screen.queryByRole('button', {name: 'Count again'})).toBeNull();
  expect(screen.queryByText(quota)).toBeNull();
});

it('a text box that the keyboard would cover stays in the pane as that shrinks', async () => {
  const observed = new Map<Element, (height: number) => void>();
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(element: Element) {
        observed.set(element, (height) =>
          this.callback(
            [{target: element, contentRect: new DOMRect(0, 0, 300, height)} as unknown as ResizeObserverEntry],
            this as unknown as ResizeObserver,
          ),
        );
      }
      unobserve() {}
      disconnect() {}
    },
  );
  start();
  const box = await screen.findByRole('textbox', {name: 'Add a term'});
  const pane = box.closest('.\\[container-type\\:size\\]')!;
  const resize = (height: number) => act(() => observed.get(pane)?.(height));
  resize(700);
  const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
  // Nothing is being written.
  resize(600);
  expect(scrolled).not.toHaveBeenCalled();
  await userEvent.click(box);
  resize(300);
  expect(scrolled.mock.contexts).toEqual([box.closest('[data-term-box]')]);
  expect(scrolled).toHaveBeenCalledWith({block: 'nearest'});
  // The keyboard goes: there is more room, and nothing to do.
  resize(600);
  expect(scrolled).toHaveBeenCalledTimes(1);
});

it('the buttons of a message have the touch hit area', async () => {
  render(
    <ThemeProvider>
      <Toaster />
    </ThemeProvider>,
  );
  act(() => void toast('Concept removed', {action: {label: 'Undo', onClick: () => undefined}}));
  expect(await screen.findByRole('button', {name: 'Undo'})).toHaveClass('relative', ...COARSE_HIT.split(' '));
  expect(screen.getByRole('button', {name: 'Close toast'})).toHaveClass(...COARSE_HIT.split(' '));
});

it('a section with nothing in it stands on one line with its button', async () => {
  start();
  const section = await screen.findByRole('region', {name: 'Reused strategy or published filter'}, LATER);
  expect(section).toHaveClass('flex');
  await press('Add a source');
  expect(within(section).getByRole('textbox', {name: 'Reference'})).toBeVisible();
  await waitFor(() => expect(section.querySelector('form')).toHaveClass('basis-full'));
});
