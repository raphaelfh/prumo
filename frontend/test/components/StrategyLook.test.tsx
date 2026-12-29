/** What the look of the strategy asks of it: room between targets, and what a press opens or refuses is in sight. */
import {act, cleanup, render, screen, within} from '@testing-library/react';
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
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {
  blocksStrategy,
  openNote,
  refusal,
  renderSearch,
  REVIEW_NOTE,
  servePubmed,
  serveSearches,
  serveStrategy,
  serveSuggestions,
  STRATEGY_PATH,
  strategyRead,
  textStrategy,
  word,
} from '@/test/helpers/searchHarness';

const LATER = {timeout: 3000};

function start(
  setUp?: (pubmed: ReturnType<typeof servePubmed>) => void,
  document: StrategyDocument = blocksStrategy(word('asthma')),
  canReview = true,
) {
  serveSearches(() => [], canReview);
  serveStrategy(strategyRead(document), {canReview});
  const pubmed = servePubmed();
  setUp?.(pubmed);
  renderSearch(STRATEGY_PATH);
}
const press = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', {name}));

const record = async () => {
  await openNote(REVIEW_NOTE);
  await press('Record a review');
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  toast.dismiss();
});

describe('the form of a peer review', () => {
  const box = (name: string) => screen.getByRole('textbox', {name});

  it('says in each box what goes in it', async () => {
    start();
    await record();
    expect(box('Reviewer')).toHaveAttribute('placeholder', 'Name of the person who read it');
    expect(box('Note (optional)')).toHaveAttribute('placeholder', 'What they asked to change, and the checklist used');
  });

  it('a refused Save takes the focus to the first box to put right', async () => {
    start();
    await record();
    await userEvent.clear(screen.getByLabelText('Reviewed on'));
    const form = screen.getByRole('form', {name: REVIEW_NOTE});
    await userEvent.click(within(form).getByRole('button', {name: 'Save'}));
    expect(box('Reviewer')).toHaveFocus();
    await userEvent.type(box('Reviewer'), 'Ana');
    await userEvent.click(within(form).getByRole('button', {name: 'Save'}));
    expect(screen.getByLabelText('Reviewed on')).toHaveFocus();
  });

  it('opens whole inside the pane', async () => {
    start();
    await openNote(REVIEW_NOTE);
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    await record();
    expect(scrolled).toHaveBeenCalledOnce();
    expect(scrolled.mock.contexts[0]).toContainElement(screen.getByRole('form', {name: REVIEW_NOTE}));
    expect(scrolled).toHaveBeenCalledWith({block: 'nearest'});
  });
});

it('a record that is opened is brought into the pane, and one that is closed moves nothing', async () => {
  start();
  await press('Best match');
  const [row] = await within(screen.getByRole('region', {name: 'Look at some records'})).findAllByRole('button', {name: /^Record 1\b/});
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
});

it('the touch box of Close begins at the corner of the message, and does not reach out of it', async () => {
  render(
    <ThemeProvider>
      <Toaster />
    </ThemeProvider>,
  );
  act(() => void toast('Concept removed'));
  const close = await screen.findByRole('button', {name: 'Close toast'});
  const coarse = (name: string) => `[@media(pointer:coarse)]:after:${name}`;
  // The library draws the button 7px out of the corner: 1px of border and 6px bring the box back.
  expect(close).toHaveClass(...['absolute', 'left-1.5', 'top-1.5', 'size-11'].map(coarse));
  expect(close).not.toHaveClass(coarse('-translate-x-1/2'));
});

it('a section with no limit is one line, and says what it is for once it has one', async () => {
  start();
  const section = await screen.findByRole('region', {name: 'More limits'}, LATER);
  await screen.findByText('Saved');
  expect(section).toHaveClass('flex');
  expect(section).toHaveTextContent('More limitsNoneAdd a limit');
  cleanup();
  start(undefined, {
    ...blocksStrategy(word('asthma')),
    limits: {dates: null, languages: null, types: null, humans: {reason: 'Clinical question'}},
  } as StrategyDocument);
  const filled = within(await screen.findByRole('region', {name: 'More limits'}, LATER));
  expect(filled.getByText('A limit can lose studies, so each one needs a reason.')).toBeVisible();
});

describe('what is sent', () => {
  it('one sentence stays in view, and the rest is one press away', async () => {
    start(() => void serveSuggestions({sends_question: true}));
    const suggest = await screen.findByRole('button', {name: 'Suggest terms for Population'});
    expect(suggest).toHaveAccessibleDescription(
      'Sends to Model A: concept names, these terms, review question, criteria and study designs.',
    );
    const whole =
      /^Sends to Model A, on your key or the key of the project: .* and study designs\. The answers go to PubMed or MeSH to be checked\. Nothing is added by itself\.$/;
    expect(screen.queryByText(whole)).toBeNull();
    const more = screen.getByRole('button', {name: 'What is sent, in full'});
    expect(more).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(more);
    expect(screen.getByText(whole)).toBeVisible();
  });

  const about = /National Library of Medicine/;

  it('beside the concepts, one notice speaks of PubMed and MeSH', async () => {
    start();
    const notice = await screen.findAllByText(about);
    for (const line of notice) expect(screen.getByRole('complementary')).toContainElement(line);
    expect(notice.map((line) => line.textContent)).toEqual([
      expect.stringMatching(/to PubMed, .* to MeSH, both at/),
      expect.stringMatching(/^Data from PubMed and subject headings from MeSH, /),
    ]);
  });

  it('a pasted query has nothing to say of MeSH, and a viewer reads the credit alone', async () => {
    start(undefined, textStrategy('asthma'));
    expect((await screen.findAllByText(about)).map((line) => line.textContent).join()).not.toContain('MeSH');
    cleanup();
    start(undefined, undefined, false);
    expect((await screen.findAllByText(about)).map((line) => line.textContent)).toEqual([
      'Subject headings from MeSH, U.S. National Library of Medicine.',
    ]);
  });
});

it.each([
  ['with the bar', true],
  ['for a viewer, who has no bar', false],
])('the results fill the pane only %s', async (_, canReview) => {
  start(undefined, undefined, canReview);
  const pane = await screen.findByRole('complementary');
  expect(screen.queryAllByTestId('total-bar')).toHaveLength(canReview ? 1 : 0);
  expect(pane.classList.contains('min-h-[100cqh]')).toBe(canReview);
});
