/** The strategy where the results stand under the concepts: the bar that keeps the total, and what must not cover it. */
import {act, render, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {toast} from 'sonner';
import {afterEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {PubmedCredit} from '@/components/search/PubmedCredit';
import {TotalBar} from '@/components/search/strategy/TotalBar';
import {Toaster} from '@/components/ui/sonner';
import {COARSE_HIT} from '@/components/ui/touch';
import {ThemeProvider} from '@/contexts/ThemeContext';
import type {StrategyCheck} from '@/hooks/search/useStrategyCheck';
import {
  blocksStrategy,
  checkRead,
  refusal,
  renderSearch,
  servePubmed,
  serveSearches,
  serveStrategy,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';

type Pubmed = ReturnType<typeof servePubmed>;
type Api = ReturnType<typeof serveStrategy>;

function start(document = textStrategy(), setUp?: (pubmed: Pubmed) => void) {
  serveSearches(() => []);
  const api = serveStrategy(strategyRead(document));
  const pubmed = servePubmed();
  setUp?.(pubmed);
  renderSearch(STRATEGY_PATH);
  return {api, pubmed};
}

const SEE = {name: 'See them'};
const pane = () => screen.getByRole('complementary');
const findBar = async () => (await screen.findByRole('button', SEE)).parentElement!;
const follows = (first: Element, second: Element) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);

describe('the strategy in one column', () => {
  it('the results follow the concepts at every width', async () => {
    start(blocksStrategy(word('asthma')));
    const box = await screen.findByRole('textbox', {name: 'Add a term'});
    expect(follows(box, pane())).toBe(true);
    expect(pane().className).not.toContain('order-');
  });

  it('the bar stands outside what scrolls', async () => {
    start();
    const bar = await findBar();
    expect(bar.closest('.overflow-y-auto')).toBeNull();
    const scroller = pane().closest('.\\[container-type\\:size\\]')!;
    expect(scroller).toHaveClass('overflow-y-auto');
    expect(follows(scroller, bar)).toBe(true);
    // One box is asked for the width of both.
    expect(bar.closest('.\\@container\\/strategy')).toBe(scroller.closest('.\\@container\\/strategy'));
  });

  const edit = async (api: Api) => {
    await within(await findBar()).findByText('812 records');
    api.hold();
    await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), ' more');
  };
  it.each<[string, string, boolean, ReturnType<typeof textStrategy>, ((pubmed: Pubmed) => void)?, ((api: Api) => Promise<void>)?]>([
    ['a total', '812 records', false, textStrategy()],
    ['one record', '1 record', false, textStrategy(), (p) => (p.answer = () => checkRead({count: 1}))],
    ['an unsaved edit', '812 records · earlier', true, textStrategy(), undefined, edit],
    ['the first check', 'Checking PubMed', false, textStrategy(), (p) => void p.hold('check')],
    [
      'failed with nothing before',
      'Not checked: PubMed did not answer',
      false,
      textStrategy(),
      (p) => (p.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR')),
    ],
    [
      'the quota spent',
      'Too many requests. Try again in a minute.',
      false,
      textStrategy(),
      (p) => (p.answer = () => refusal(429, 'RATE_LIMIT_EXCEEDED')),
    ],
    ['no term', 'No total yet', false, blocksStrategy()],
  ])('the bar: %s', async (_, says, dimmed, document, setUp, then) => {
    const {api} = start(document, setUp);
    await then?.(api);
    const text = await within(await findBar()).findByText(says);
    // Ink, not opacity: an earlier total still reads.
    expect(text.classList.contains('text-muted-foreground')).toBe(dimmed);
    expect(text.className).not.toContain('opacity');
    expect(within(await findBar()).queryByRole('status')).toBeNull();
  });

  const checked: StrategyCheck = {
    result: checkRead(),
    askedAt: 1,
    askedText: 'asthma',
    checking: false,
    failed: null,
    checkAgain: () => undefined,
  };

  it('a check that fails keeps the last total in the bar too', async () => {
    const {pubmed} = start();
    const bar = within(await findBar());
    expect(await bar.findByText('812 records')).not.toHaveClass('text-muted-foreground');
    pubmed.answer = () => refusal(502, 'EXTERNAL_SERVICE_ERROR');
    await userEvent.type(screen.getByRole('textbox', {name: 'PubMed query'}), ' more');
    await within(pane()).findByText('Not checked: PubMed did not answer', {}, {timeout: 3000});
    expect(bar.getByText('812 records · earlier')).toHaveClass('text-muted-foreground');
  });

  it('See them focuses the results', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    start();
    await userEvent.click(await screen.findByRole('button', SEE));
    expect(pane()).toHaveFocus();
    // Nothing overflows in jsdom, so `scrollIntoPane` calls the browser's own.
    expect(scrolled.mock.contexts).toEqual([pane()]);
    expect(scrolled).toHaveBeenCalledWith({block: 'start'});
    scrolled.mockRestore();
  });

  it.each([
    ['a viewer', strategyRead(), false],
    ['the start screen', null, true],
  ])('%s has no bar', async (_, strategy, canReview) => {
    serveSearches(() => []);
    servePubmed();
    serveStrategy(strategy, {canReview});
    renderSearch(STRATEGY_PATH);
    await (strategy ? screen.findByRole('complementary') : screen.findByText('Build your PubMed search'));
    expect(screen.queryByRole('button', {...SEE, hidden: true})).toBeNull();
  });

  it('hidden, the bar is not in the page\'s tree', async () => {
    start();
    await findBar();
    await userEvent.click(screen.getByRole('button', {name: 'Document view'}));
    await waitFor(() => expect(screen.queryByRole('button', SEE)).toBeNull());
    expect(screen.getByRole('button', {...SEE, hidden: true})).toBeInTheDocument();
  });

  it('the items of Add a limit are 44 px high on touch', async () => {
    start(blocksStrategy(word('asthma')));
    await userEvent.click(await screen.findByRole('button', {name: 'Add a limit'}));
    const items = await screen.findAllByRole('menuitem');
    expect(items).toHaveLength(2);
    for (const item of items) expect(item).toHaveClass('[@media(pointer:coarse)]:min-h-11');
  });

  it('the link of the PubMed notice has the touch hit area', () => {
    render(<PubmedCredit />);
    expect(screen.getByRole('link', {name: 'NCBI disclaimer and copyright notice'})).toHaveClass(
      'relative',
      'inline-block',
      ...COARSE_HIT.split(' '),
    );
  });

  describe('messages', () => {
    const lifted = () => document.documentElement.style.getPropertyValue('--message-floor');
    afterEach(() => {
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      toast.dismiss();
    });

    it('messages stand above the bar while it shows', () => {
      let report = () => undefined as void;
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(callback: ResizeObserverCallback) {
            report = () => callback([], this as unknown as ResizeObserver);
          }
          observe() {}
          unobserve() {}
          disconnect() {}
        },
      );
      const box = vi.spyOn(Element.prototype, 'getBoundingClientRect');
      const drawn = (height: number) => {
        box.mockReturnValue(new DOMRect(0, height && window.innerHeight - height, 300, height));
        act(report);
      };
      const {unmount} = render(<TotalBar check={checked} outdated={false} onSee={() => undefined} />);
      drawn(52);
      expect(lifted()).toBe('52px');
      // A wide view, or a hidden one.
      drawn(0);
      expect(lifted()).toBe('');
      drawn(60);
      expect(lifted()).toBe('60px');
      unmount();
      expect(lifted()).toBe('');
    });

    it('messages start from what the bar takes, on wide windows and on phones', async () => {
      render(
        <ThemeProvider>
          <Toaster />
        </ThemeProvider>,
      );
      act(() => void toast('Concept removed'));
      const list = (await screen.findByText('Concept removed')).closest('ol')!;
      expect(list.style.getPropertyValue('--offset-bottom')).toBe('calc(24px + var(--message-floor, 0px))');
      expect(list.style.getPropertyValue('--mobile-offset-bottom')).toBe('calc(16px + var(--message-floor, 0px))');
    });
  });
});
