/**
 * The reading screen of the full-text queue: the PDF, the reason of an Exclude, and where the focus is
 * after each. Real copy, queues, panel, viewer and header; the API and the PDF engine are mocked.
 */
import {act, cleanup, fireEvent, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/hooks/useProjectMemberRole', () => ({useProjectMemberRole: () => ({role: 'reviewer'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('@/services/articlesService', async (original) => ({
  ...(await original<typeof import('@/services/articlesService')>()),
  fetchArticle: vi.fn(async () => ({ok: true, data: {doi: null}})),
  fetchMainFileInfo: vi.fn(async () => ({ok: true, data: null})),
  uploadArticleFile: vi.fn(),
}));
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), warning: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));

const cover = vi.hoisted(() => ({value: false}));
vi.mock('@/hooks/use-mobile', async (original) => ({
  ...(await original<typeof import('@/hooks/use-mobile')>()),
  useIsPanelCover: () => cover.value,
}));

vi.mock('@/pdf-viewer/engines/pdfjs', async () => (await import('@/test/helpers/pdfEngineMock')).pdfEngineMock());

import {fail} from '@/components/screening/__tests__/screening.fixtures';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import {setSingleKeys} from '@/lib/singleKeys';
import {mockViewport} from '@/pdf-viewer/__tests__/mockViewport';
import {quiet, stopAnswerClock} from '@/test/helpers/answerClock';
import {
  ABSTRACT,
  address,
  ask,
  backend,
  button,
  client,
  file,
  held,
  key,
  live,
  mount,
  noQuestion,
  offline,
  panel,
  pdfBox,
  QUESTION,
  question,
  reading,
  stored,
  title,
} from '@/test/helpers/fullTextQueue';
import {pdf} from '@/test/helpers/pdfEngineMock';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();

beforeEach(() => {
  cover.value = false;
  pdf.loads = [];
  pdf.error = null;
  pdf.held = null;
  localStorage.clear();
  setSingleKeys(true);
  mockViewport(300);
});
afterEach(() => {
  cleanup();
  clearAnswerQueues();
});

describe('Full text: the reason of an Exclude', () => {
  it('E, then a digit stores Exclude with that reason and opens the next record, its title focused', async () => {
    const state = backend();
    mount();
    expect(await reading('Barros')).toHaveFocus();
    ask();
    expect(stored(state)).toEqual([]);
    key('2');
    const next = await title('Costa');
    await waitFor(() => expect(next).toHaveFocus());
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Animal study']));
    noQuestion();
    expect(screen.getByText('You: Exclude,')).toBeInTheDocument();
    await waitFor(() => expect(live()).toHaveTextContent('Barros 2020: Exclude, Animal study saved'));
  });

  it('the line of the last answer keeps its own row on a wider bar, because it holds a reason', async () => {
    backend();
    mount();
    await reading('Barros');
    ask();
    key('2');
    await title('Costa');
    const bar = screen.getByText('You: Exclude,').closest('.flex-wrap');
    expect(bar).toHaveClass('@[64rem]/answerbar:flex-nowrap');
    expect(bar).not.toHaveClass('@[50rem]/answerbar:flex-nowrap');
    // On a phone the reason has a line of its own under the name.
    expect(screen.getByText('You: Exclude,').closest('p')).toHaveClass('flex-col', '@[35rem]/answerbar:flex-row');
  });

  it.each([
    ['the panel open on Criteria: asked there', false, true],
    ['the panel closed: the list rises above the bar', false, false],
    ['at 390: the list rises above the bar', true, false],
  ])('%s, under one heading', async (_where, covers, inPanel) => {
    cover.value = covers;
    backend();
    mount();
    await reading('Barros');
    if (!covers && !inPanel) await userEvent.click(button('Toggle side panel'));
    (await title('Barros')).focus();
    ask();
    const main = screen.getByRole('main');
    expect(main.contains(question())).toBe(!inPanel);
    if (inPanel) expect(panel()).toContainElement(question());
    else expect(question().closest('section')).toHaveClass('max-h-[60%]');
    expect(screen.getByText(inPanel ? 'Choose one in the panel.' : 'Choose one above.')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', QUESTION)).toHaveLength(1);
    // A panel that closes is there until it has slid away.
    await waitFor(() => expect(screen.queryByRole('heading', {name: 'Criteria'})).toBeNull());
    expect(within(question()).getAllByRole('button').map((one) => one.textContent)).toHaveLength(3);
  });

  it('Setup open: a click on Exclude ends the visit and asks, a digit answers', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Setup'));
    expect(await screen.findByText('Who decides here')).toBeVisible();
    await userEvent.click(button('Exclude'));
    expect(screen.getByText('Who decides here')).not.toBeVisible();
    expect(panel()).toContainElement(question());
    expect(screen.getByRole('heading', QUESTION)).toHaveFocus();
    quiet();
    key('1');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Not met: Adults']));
  });

  it('Setup open: Esc then cancels only the question', async () => {
    backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Setup'));
    await userEvent.click(button('Exclude'));
    quiet();
    key('Escape');
    noQuestion();
    expect(address()).toContain('read=1');
    expect(panel()).toBeInTheDocument();
    expect(button('Exclude')).toHaveFocus();
  });

  it('the criteria are numbered before E, from the record itself', async () => {
    const state = backend();
    state.reasons = ['Not met: Adults', 'A reason of the record', 'Other'];
    mount();
    await reading('Barros');
    expect(within(panel()).getAllByRole('listitem').map((one) => one.textContent!.trim())).toEqual([
      '1 Adults',
      '2 A reason of the record',
      '3 Other',
    ].map((text) => expect.stringMatching(text.replace(' ', '\\s+'))));
    expect(within(panel()).queryByRole('button', {name: /Adults/})).toBeNull();
  });
});

describe.each([
  ['the panel', false],
  ['the raised list', true],
])('Full text: the focus, from %s', (_from, covers) => {
  beforeEach(() => {
    cover.value = covers;
  });

  it('E goes to the heading of the question, and Enter there picks nothing', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    ask();
    expect(screen.getByRole('heading', QUESTION)).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(question()).toBeInTheDocument();
    expect(stored(state)).toEqual([]);
  });

  it.each(['Esc', 'Cancel'])('%s goes to Exclude', async (how) => {
    backend();
    mount();
    await reading('Barros');
    ask();
    if (how === 'Esc') key('Escape');
    else await userEvent.click(button('Cancel'));
    noQuestion();
    expect(button('Exclude')).toHaveFocus();
  });

  it.each(['mouse', 'touch'])('a reason by %s goes to the title of the next record', async (pointer) => {
    const user = userEvent.setup();
    const state = backend();
    mount();
    await reading('Barros');
    const press = (target: Element) =>
      pointer === 'mouse' ? user.click(target) : user.pointer({keys: '[TouchA]', target});
    await press(button('Exclude'));
    quiet();
    await press(within(question()).getByRole('button', {name: /Other/}));
    const next = await title('Costa');
    await waitFor(() => expect(next).toHaveFocus());
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Other']));
  });

  it('Skip goes to the title of the next record', async () => {
    backend();
    mount();
    await reading('Barros');
    await userEvent.click(button('Skip'));
    const next = await title('Costa');
    await waitFor(() => expect(next).toHaveFocus());
  });

  it('a refusal of another answer closes the question and goes to the title', async () => {
    const state = backend();
    const {hold, release} = held();
    state.hold = hold;
    state.refusals = [() => fail(409, 'SCREENING_REVIEWER_CAP')];
    mount();
    await reading('Barros');
    key('i');
    const next = await reading('Costa');
    ask();
    expect(question()).toBeInTheDocument();
    release();
    await waitFor(noQuestion);
    expect(next).toHaveFocus();
    expect(stored(state)).toEqual([]);
  });

  it('an answer that did not save goes to Retry, which stores it with its reason', async () => {
    const state = backend();
    state.refusals = [offline];
    mount();
    await reading('Barros');
    ask();
    key('2');
    await waitFor(() => expect(button('Retry')).toHaveFocus());
    expect(await title('Barros')).toBeInTheDocument();
    expect(screen.getByText('Not saved.')).toBeInTheDocument();
    expect(screen.getByText('Your answer: Exclude,').parentElement).toHaveTextContent('Animal study');
    noQuestion();
    quiet();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Animal study']));
    await title('Costa');
  });

  it('a reason that left the protocol: not saved, the new list, no Retry, and the title', async () => {
    const state = backend();
    const {hold, release} = held();
    state.hold = hold;
    state.refusals = [
      () => {
        state.reasons = ['Not met: Adults', 'Other'];
        return fail(409, 'SCREENING_UNKNOWN_EXCLUSION_REASON');
      },
    ];
    mount();
    await reading('Barros');
    ask();
    key('2');
    await title('Costa');
    release();
    const back = await title('Barros');
    await waitFor(() => expect(back).toHaveFocus());
    expect(screen.getByText("The protocol's exclusion reasons changed. Pick again.")).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Retry'})).toBeNull();
    quiet();
    ask();
    await waitFor(() => expect(within(question()).getAllByRole('button')).toHaveLength(2));
    key('2');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Other']));
    // The next one was read before the list changed.
    await reading('Costa');
    ask();
    await waitFor(() => expect(within(question()).getAllByRole('button')).toHaveLength(2));
  });
});

describe('Full text: the PDF', () => {
  it('says that the AI kept the record at title and abstract, and names no answer of mine', async () => {
    const state = backend();
    state.rows[0] = {...state.rows[0], ta_outcome: 'include', ta_outcome_kind: 'ai'};
    mount();
    await reading('Barros');
    expect(screen.getByText('Kept at title and abstract by the AI')).toBeInTheDocument();
    expect(screen.queryByText(/you answered/)).toBeNull();
  });

  it('a title cut to one line, the authors and my own earlier answer; the whole title on a click', async () => {
    backend();
    mount();
    const heading = await reading('Barros');
    expect(heading).toHaveClass('truncate', 'text-base');
    expect(screen.getByText('Barros X, Silva Y')).toBeInTheDocument();
    expect(screen.getByText('Title & abstract: you answered Include')).toBeInTheDocument();
    await userEvent.click(heading);
    expect(heading).not.toHaveClass('truncate');
    key('i');
    expect(await title('Costa')).toHaveClass('truncate');
  });

  it('the line about title/abstract is absent without an answer of mine', async () => {
    const state = backend();
    state.rows = state.rows.slice(2);
    mount();
    await reading('Dias');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(screen.queryByText(/you answered/)).toBeNull();
  });

  it('its box and that of the parsed text show the focus: outline-hidden alone would leave the style at none', async () => {
    const shown = ['focus-visible:outline-solid', 'focus-visible:outline-2'];
    backend();
    mount();
    await reading('Barros');
    expect(await pdfBox()).toHaveClass(...shown);
    await userEvent.click(button(/parsed text/i));
    expect(await screen.findByRole('region', {name: 'Parsed text'})).toHaveClass(...shown);
  });

  it('the scroll keys move the PDF from the title, also with single keys off, and on the next record', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    setSingleKeys(false);
    const box = await pdfBox();
    expect(box).toHaveAttribute('tabindex', '0');
    key('PageDown');
    const page = box.scrollTop;
    expect(page).toBeGreaterThan(0);
    key('PageUp');
    expect(box.scrollTop).toBe(0);
    key(' ');
    expect(box.scrollTop).toBe(page);
    key(' ', {shiftKey: true});
    expect(box.scrollTop).toBe(0);
    key('ArrowDown');
    expect(box.scrollTop).toBeGreaterThan(0);
    expect(box.scrollTop).toBeLessThan(page);
    key('ArrowUp');
    expect(box.scrollTop).toBe(0);

    setSingleKeys(true);
    key('i');
    const next = await reading('Costa');
    await waitFor(() => expect(next).toHaveFocus());
    const second = await pdfBox();
    expect(second).not.toBe(box);
    key('PageDown');
    expect(second.scrollTop).toBe(page);
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include']));
  });

  it('they leave a field, a button, the panel and the question alone', async () => {
    backend();
    mount();
    await reading('Barros');
    const box = await pdfBox();
    const stays = (target: HTMLElement) => {
      target.focus();
      expect(target).toHaveFocus();
      // Not taken: the browser does what it does with the key there.
      expect(key('PageDown')).toBe(true);
      expect(box.scrollTop).toBe(0);
    };
    stays(button('Include'));
    stays(within(panel()).getByRole('button', {name: 'Abstract and details'}));
    await userEvent.click(button('Note'));
    stays(screen.getByLabelText('Note (optional)'));
    (await title('Barros')).focus();
    ask();
    stays(screen.getByRole('heading', QUESTION));
  });

  it('they move the parsed text when that is what shows', async () => {
    backend();
    mount();
    const heading = await reading('Barros');
    await pdfBox();
    await userEvent.click(button('Parsed text view'));
    const text = await screen.findByRole('region', {name: 'Parsed text'});
    heading.focus();
    key('PageDown');
    expect(text.scrollTop).toBeGreaterThan(0);
  });

  it.each([false, true])('Abstract and details opens under the criteria and pauses no key (phone: %s)', async (covers) => {
    cover.value = covers;
    const state = backend();
    mount();
    const heading = await reading('Barros');
    if (covers) {
      expect(screen.queryByText(/you answered/)).toBeNull();
      await userEvent.click(button('Criteria'));
    }
    const fold = button('Abstract and details');
    expect(fold).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(ABSTRACT)).toBeNull();
    await userEvent.click(fold);
    expect(screen.getByText(ABSTRACT)).toBeInTheDocument();
    expect(screen.getByRole('link', {name: '123'})).toBeInTheDocument();
    if (covers) expect(screen.getByText('Title & abstract: you answered Include')).toBeInTheDocument();
    expect(screen.queryByText(/Answer keys wait/)).toBeNull();
    heading.focus();
    ask();
    expect(screen.queryByRole('button', {name: 'Abstract and details'})).toBeNull();
    key('3');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:exclude, Other']));
  });

  it('on a phone the title is out of sight while the question is asked, and still there to be read', async () => {
    cover.value = true;
    backend();
    mount();
    const heading = await reading('Barros');
    expect(heading.closest('.sr-only')).toBeNull();
    ask();
    expect(heading.closest('.sr-only')).not.toBeNull();
    key('Escape');
    expect(heading.closest('.sr-only')).toBeNull();
  });

  it('a file that does not load: our sentence, no raw message, Retry loads it, and I stores', async () => {
    const state = backend();
    pdf.error = new Error('XHR 403 https://storage.example/secret');
    mount();
    const heading = await reading('Barros');
    expect(await screen.findByText('This PDF did not load.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/XHR|storage\.example/);
    pdf.error = null;
    await userEvent.click(within(screen.getByRole('main')).getByRole('button', {name: 'Retry'}));
    expect(heading).toHaveFocus();
    expect(await pdfBox()).toBeInTheDocument();
    expect(pdf.loads).toHaveLength(2);
    expect(pdf.loads[1]).toBe(pdf.loads[0]);
    key('i');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include']));
  });

  it('the viewer announces nothing with each record, and names the state of a file in the menu', async () => {
    let release = () => {};
    pdf.held = new Promise((resolve) => (release = resolve));
    const announced = () => screen.queryAllByRole('status').map((status) => status.textContent).join();
    backend();
    mount();
    await title('Barros');
    expect(await screen.findByText('Loading PDF...')).toBeInTheDocument();
    expect(announced()).not.toContain('Loading PDF');
    release();
    await pdfBox();
    expect(announced()).not.toContain('Parsed text ready');
    fireEvent.keyDown(screen.getByRole('combobox', {name: 'Select document'}), {key: 'Enter'});
    expect(await screen.findByRole('option', {name: /Parsed text ready.*main-1\.pdf/})).toBeInTheDocument();
  });

  it('Abstract and details comes to the top of its pane when it opens', async () => {
    backend();
    mount();
    await reading('Barros');
    const fold = button('Abstract and details');
    const box = fold.parentElement!.parentElement!;
    box.style.overflowY = 'auto';
    vi.spyOn(box, 'scrollHeight', 'get').mockReturnValue(900);
    vi.spyOn(box, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 300, 400));
    vi.spyOn(fold, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 460, 300, 40));
    await userEvent.click(fold);
    expect(box.scrollTop).toBe(344);
    // Closing it moves nothing.
    await userEvent.click(fold);
    expect(box.scrollTop).toBe(344);
  });

  it('while the server reads the text there is no notice', async () => {
    const state = backend();
    state.files.set('art1', [file(1, {extractionStatus: 'pending'})]);
    mount();
    await reading('Barros');
    await pdfBox();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  it('a text that cannot be read: the notice, with its Retry, and I stores', async () => {
    const state = backend();
    state.files.set('art1', [file(1, {extractionStatus: 'parse_failed'})]);
    mount();
    await reading('Barros');
    const said = 'The text of this PDF could not be read. You can still read the PDF and answer.';
    expect(await screen.findByText(said)).toBeInTheDocument();
    expect(button('Try again')).toBeInTheDocument();
    key('i');
    await waitFor(() => expect(stored(state)).toEqual(['ft1:include']));
  });

  it('two files: the main one first; another one answers nothing, gives the focus to the title, and E asks', async () => {
    const state = backend();
    state.files.set('art1', [file(1), file(9, {fileRole: 'SUPPLEMENT', originalFilename: 'tables.pdf'})]);
    mount();
    const heading = await reading('Barros');
    await pdfBox();
    const switcher = screen.getByRole('combobox', {name: 'Select document'});
    expect(switcher).toHaveTextContent('main-1.pdf');
    fireEvent.keyDown(switcher, {key: 'Enter'});
    fireEvent.keyDown(await screen.findByRole('option', {name: /tables\.pdf/}), {key: 'Enter'});
    await waitFor(() => expect(switcher).toHaveTextContent('tables.pdf'));
    await waitFor(() => expect(heading).toHaveFocus());
    expect(stored(state)).toEqual([]);
    ask();
    expect(question()).toBeInTheDocument();
  });

  it('no AI is asked for or shown', async () => {
    const state = backend();
    mount();
    await reading('Barros');
    await pdfBox();
    expect(state.ai).toEqual([]);
    expect(document.body.textContent).not.toMatch(/\bAI\b/);
  });
});

describe("Full text: the browser's Back", () => {
  const back = () => act(async () => window.history.back());

  it.each([
    ['the panel', false],
    ['the raised list', true],
  ])('closes the question in %s first, and keeps the note typed there', async (_where, covers) => {
    cover.value = covers;
    backend();
    mount(undefined, {browser: true});
    await reading('Barros');
    await userEvent.click(button('Note'));
    fireEvent.change(screen.getByRole('textbox', {name: /Note/}), {target: {value: 'Ask the authors'}});
    await userEvent.click(button('Exclude'));
    expect(question()).toBeInTheDocument();
    await back();
    await waitFor(noQuestion);
    await waitFor(() => expect(address()).toContain('read=1'));
    expect(screen.getByRole('textbox', {name: /Note/})).toHaveValue('Ask the authors');
    await back();
    await waitFor(() => expect(address()).not.toContain('read=1'));
  });

  it.each(['Back', 'Esc'])('closes Criteria over the page before %s leaves the article', async (how) => {
    cover.value = true;
    backend();
    mount(undefined, {browser: true});
    await reading('Barros');
    const leave = how === 'Back' ? back : async () => void key('Escape');
    await userEvent.click(button('Criteria'));
    // It gives up height before the answer bar does, and stands over what is under it.
    expect(screen.getByRole('region', {name: 'Criteria'})).toHaveClass('relative', 'min-h-0');
    await leave();
    await waitFor(() => expect(screen.queryByRole('region', {name: 'Criteria'})).toBeNull());
    expect(address()).toContain('read=1');
    await leave();
    await waitFor(() => expect(address()).not.toContain('read=1'));
  });
});
