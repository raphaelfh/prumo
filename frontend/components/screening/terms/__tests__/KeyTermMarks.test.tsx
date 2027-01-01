/** The key terms underlined in a record, in both phases, with the real screens around them. */
import {screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
const person = vi.hoisted(() => ({id: 'u1'}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: person.id}})}));
vi.mock('@/hooks/useCurrentUser', () => ({useCurrentUser: () => ({userId: 'u1'})}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock([], 'configured'),
);
vi.mock('sonner', () => ({toast: Object.assign(vi.fn(), {success: vi.fn(), error: vi.fn(), dismiss: vi.fn()})}));
vi.mock('@/components/runs/RunPdfContent', () => ({RunPdfContent: () => <p>The PDF</p>}));

import {assignmentFor} from '@/components/screening/__tests__/screening.fixtures';
import {screeningKeys} from '@/lib/query-keys/screening';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {KeyTermsRead} from '@/services/keyTermsService';
import type {ScreeningAssignmentRead} from '@/services/screeningService';
import {stopAnswerClock} from '@/test/helpers/answerClock';
import {marked, PROTOCOL, serveTerms, term} from '@/test/helpers/keyTerms';
import {backend, client, CHANGEABLE, key, listRow, mount, ONE, reading} from '@/test/helpers/openedRecord';
import {settleRequestsBetweenTests} from '@/test/helpers/settleRequests';

settleRequestsBetweenTests();
stopAnswerClock();
beforeEach(() => {
  clearAnswerQueues();
  person.id = 'u1';
});

const CFG = {...ONE, exclusion_reasons: ['Animal study']};
const PROTOCOL_LISTS = {inclusion: ['Adults', 'Home care']};
const recordOf = (n: number, article: Partial<ScreeningAssignmentRead['article']> = {}) => {
  const read = assignmentFor(listRow(n));
  return {...read, article: {...read.article, ...article}};
};
const ABSTRACT = 'METHODS: Adults had home-based care or usual care.\n\nRESULTS: Rats, home care and MRI <img src=x onerror=alert(1)> were used.';
const text = {title: 'Barros title', abstract: ABSTRACT, mesh_terms: ['Adults'], keywords: ['Home care']};
const MARKS = [
  'Adults: pico-population',
  'usual care: pico-comparator',
  'Rats: muted-foreground dashed',
  'home care: pico-index',
  'MRI: muted-foreground',
];

describe('key terms in the text of a record', () => {
  it('underlines them in title and abstract by their element, and nowhere else', async () => {
    serveTerms();
    backend({1: {article: recordOf(1, {...text, title: 'Barros title'}).article}}, PROTOCOL_LISTS);
    mount(CFG, 'title_abstract&read=1');
    await reading('Barros');
    await waitFor(() => expect(marked()).toEqual(MARKS));
    expect(marked(screen.getByRole('complementary', {name: 'About this article'}))).toEqual([]);
  });

  it('leaves the text as it is: the same letters, no markup from it, nothing for a screen reader', async () => {
    serveTerms();
    backend({1: {article: recordOf(1, text).article}}, PROTOCOL_LISTS);
    mount(CFG, 'title_abstract&read=1');
    await reading('Barros');
    await waitFor(() => expect(marked()).toEqual(MARKS));
    const results = screen.getByRole('heading', {name: 'RESULTS'}).nextElementSibling!;
    expect(results).toHaveTextContent('Rats, home care and MRI <img src=x onerror=alert(1)> were used.');
    expect(document.querySelector('main img, main mark')).toBeNull();
    for (const mark of document.querySelectorAll('[data-key-term]')) {
      expect(mark.tagName).toBe('SPAN');
      expect(mark.getAttributeNames().filter((name) => /^(role|title|aria-.*)$/.test(name))).toEqual([]);
    }
  });

  it('at full text marks the title over the PDF and the folded abstract', async () => {
    serveTerms();
    backend({}, {texts: {1: {article: recordOf(1, {title: 'Barros title', abstract: 'Adults at home.'}).article}}});
    serveTerms({...PROTOCOL, terms: [...PROTOCOL.terms, term('title')]});
    mount(CFG, 'full_text&read=1');
    const heading = await reading('Barros');
    await screen.findByText('The PDF');
    await waitFor(() => expect(marked(heading)).toEqual(['title: muted-foreground']));
    await userEvent.click(screen.getByRole('button', {name: 'Abstract and details'}));
    expect(marked()).toEqual(['title: muted-foreground', 'Adults: pico-population']);
  });

  it('hides and shows the lines with H, once for a held key, and remembers it for the person', async () => {
    serveTerms();
    backend({1: {article: recordOf(1, text).article}}, PROTOCOL_LISTS);
    const {unmount} = mount(CFG, 'title_abstract&read=1');
    const heading = await reading('Barros');
    await waitFor(() => expect(marked()).toHaveLength(5));
    key('h');
    expect(marked()).toEqual([]);
    heading.dispatchEvent(new KeyboardEvent('keydown', {key: 'h', repeat: true, bubbles: true, cancelable: true}));
    expect(marked()).toEqual([]);
    expect(localStorage.getItem('prumo:key-term-marks:u1')).toBe('off');
    unmount();

    const again = mount(CFG, 'title_abstract&read=1');
    await reading('Barros');
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(marked()).toEqual([]);
    key('h');
    expect(marked()).toHaveLength(5);
    key('h');
    again.unmount();

    person.id = 'u2';
    mount(CFG, 'title_abstract&read=1');
    await reading('Barros');
    await waitFor(() => expect(marked()).toHaveLength(5));
  });

  it('says nothing when the terms do not load, and I still answers', async () => {
    const {asked} = serveTerms(() => null);
    const {state} = backend({1: {article: recordOf(1, text).article}, 2: {}}, PROTOCOL_LISTS);
    mount(CFG, 'title_abstract&read=1');
    const heading = await reading('Barros');
    await waitFor(() => expect(asked).toContain('a1'));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect(marked()).toEqual([]);
    expect(within(heading.closest('main')!).queryByText(/key term/i)).toBeNull();
    key('i');
    await waitFor(() => expect(state.decisions).toHaveLength(1));
  });

  it('never shows a record with the terms of another one', async () => {
    const of: Record<string, KeyTermsRead> = {
      a1: {...PROTOCOL, terms: [term('Barros')]},
      a2: {...PROTOCOL, terms: [term('title')]},
    };
    const {asked} = serveTerms((id) => of[id]);
    backend({1: {}, 2: {}}, PROTOCOL_LISTS);
    mount(CFG, 'title_abstract&read=1');
    await reading('Barros');
    await waitFor(() => expect(marked()).toEqual(['Barros: muted-foreground']));
    // Asked for with the record, before it opens.
    await waitFor(() => expect(asked).toContain('a2'));
    const seen: string[][] = [];
    const watch = new MutationObserver(() => {
      if (screen.queryByRole('heading', {name: 'Costa title'})) seen.push(marked());
    });
    watch.observe(document.body, {childList: true, subtree: true, characterData: true});
    key('j');
    await reading('Costa');
    await waitFor(() => expect(marked()).toEqual(['title: muted-foreground']));
    watch.disconnect();
    expect(seen.filter((marks) => marks.join().includes('Barros'))).toEqual([]);
  });

  it('reads the terms again after an answer and after a change of who decides', async () => {
    const {asked} = serveTerms();
    backend({1: {...CHANGEABLE}, 2: {}}, PROTOCOL_LISTS);
    mount(CFG, 'title_abstract&article=art1');
    await reading('Barros');
    await waitFor(() => expect(asked).toEqual(['a1']));
    // What `useScreeningPolicy` does once the choice is stored.
    await client.invalidateQueries({queryKey: screeningKeys.project('p1')});
    await waitFor(() => expect(asked).toEqual(['a1', 'a1']));
    key('i');
    await waitFor(() => expect(asked.length).toBeGreaterThan(2));
    expect(asked.at(-1)).toBe('a1');
  });
});
