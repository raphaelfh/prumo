import {cleanup, screen, waitFor, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {http, HttpResponse} from 'msw';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {config, row, VIEWER} from '@/components/screening/__tests__/screening.fixtures';
import {SecondLook} from '@/components/screening/title/SecondLook';
import {clearAnswerQueues} from '@/lib/screening/answerQueues';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

import {address, fakeScrolling, renderList, serveLists, windowWidth} from './listHarness';

type SecondLookRead = NonNullable<ScreeningRecordRow['second_look']>;
type Given = SecondLookRead['answers'][number];

const mine = (decision: Given['decision']): Given => ({mine: true, reviewer_name: 'Me', decision});
const theirs = (decision: Given['decision'], name: string | null = 'Ana'): Given => ({
  mine: false,
  reviewer_name: name,
  decision,
});

function conflict(n: number, look: SecondLookRead | null, overrides: Partial<ScreeningRecordRow> = {}) {
  return row({
    article_id: `art${n}`,
    assignment_id: `a${n}`,
    queue_rank: n,
    title: `Record ${n}`,
    status: 'conflict',
    second_look: look,
    ...overrides,
  });
}

const differ: SecondLookRead = {why: 'people_differ', answers: [mine('exclude'), theirs('include')]};

const show = (overrides: Parameters<typeof config>[0] = {}) =>
  renderList(<SecondLook projectId="p1" config={config(overrides)} />, 'second_look');

let restoreScrolling: () => void;
let width: ReturnType<typeof windowWidth>;

beforeEach(() => {
  restoreScrolling = fakeScrolling();
  width = windowWidth(1280);
});

afterEach(() => {
  cleanup();
  clearAnswerQueues();
  restoreScrolling();
  width.restore();
});

describe('SecondLook', () => {
  it('says how many and lists article, why and answers', async () => {
    serveLists([conflict(1, differ), row({article_id: 'art9', assignment_id: 'a9', title: 'Decided', status: 'included'})]);
    show();
    expect(await screen.findByRole('heading', {name: '1 to resolve'})).toBeInTheDocument();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual([
      'Article',
      'Why',
      'Answers',
    ]);
    const [, only, ...rest] = within(table).getAllByRole('row');
    expect(rest).toEqual([]);
    expect(only).toHaveTextContent('You and Ana differ');
    expect(only).toHaveTextContent('You: Exclude');
    expect(only).toHaveTextContent('Ana: Include');
  });

  it('gives each reason its sentence', async () => {
    serveLists([
      conflict(1, differ),
      conflict(2, {why: 'people_differ', answers: [theirs('exclude', 'Ana'), theirs('include', 'Bo')]}),
      conflict(3, {why: 'people_differ', answers: [mine('exclude'), theirs('include', null)]}),
      conflict(4, {why: 'maybe', answers: [mine('maybe')]}),
      conflict(5, {why: 'maybe', answers: [mine('include'), theirs('maybe')]}),
      conflict(6, {why: 'copies_differ', answers: [mine('include')]}),
    ]);
    show();
    await screen.findByRole('heading', {name: '6 to resolve'});
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    const sentences = [
      'You and Ana differ',
      'Ana and Bo differ',
      'You and another reviewer differ',
      'Your maybe',
      'An answer was Maybe',
      'A removed copy was answered differently',
    ];
    rows.forEach((line, index) => expect(line).toHaveTextContent(sentences[index]));
  });

  it('a row without second_look (old API) has no sentence and still opens', async () => {
    const user = userEvent.setup();
    serveLists([conflict(1, null)]);
    show();
    await screen.findByRole('heading', {name: '1 to resolve'});
    const line = within(screen.getByRole('table')).getAllByRole('row')[1];
    expect(line).not.toHaveTextContent(/differ|maybe/i);
    await user.click(screen.getByRole('button', {name: 'Record 1'}));
    expect(address().get('article')).toBe('art1');
    expect(address().get('screeningTab')).toBe('second_look');
  });

  it('two reasons for one Exclude: says so, with each by name', async () => {
    const because = (given: Given, reason: string): Given => ({...given, exclusion_reason: reason});
    serveLists([], [
      conflict(1, {why: 'people_differ', answers: [because(mine('exclude'), 'Animal study'), because(theirs('exclude'), 'Wrong dose')]}, {phase: 'full_text'}),
      conflict(2, {why: 'people_differ', answers: [because(theirs('exclude', null), 'Animal study'), because(theirs('exclude', 'Bo'), 'Wrong dose')]}, {phase: 'full_text'}),
      conflict(3, {why: 'people_differ', answers: [mine('not_retrieved'), because(theirs('exclude'), 'Wrong dose')]}, {phase: 'full_text'}),
    ]);
    show({full_text_reviewer_count: 2});
    await screen.findByRole('heading', {name: '3 to resolve'});
    const [first, second, third] = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(first).toHaveTextContent('You and Ana chose different reasons');
    expect(first).toHaveTextContent('You: Exclude, Animal study');
    expect(first).toHaveTextContent('Ana: Exclude, Wrong dose');
    // A long one goes on to a second line.
    expect(within(first).getByText(/Ana: Exclude, Wrong dose/)).toHaveClass('line-clamp-2');
    expect(second).toHaveTextContent('Another reviewer and Bo chose different reasons');
    expect(third).toHaveTextContent('You and Ana differ');
    expect(third).toHaveTextContent('You: Not retrieved');
  });

  it('without exclusion_reason (old API) the answers differ, and the row still opens', async () => {
    const user = userEvent.setup();
    serveLists([], [
      conflict(1, {why: 'people_differ', answers: [mine('exclude'), theirs('exclude')]}, {phase: 'full_text'}),
    ]);
    show({full_text_reviewer_count: 2});
    const open = await screen.findByRole('button', {name: 'Record 1'});
    expect(open.closest('tr')).toHaveTextContent('You and Ana differ');
    await user.click(open);
    expect(address().get('article')).toBe('art1');
    expect(address().get('phase')).toBe('full_text');
  });

  it('a full-text row opens in To resolve, with its phase in the address', async () => {
    const user = userEvent.setup();
    serveLists([], [conflict(2, differ, {phase: 'full_text'})]);
    show({full_text_reviewer_count: 2});
    const open = await screen.findByRole('button', {name: 'Record 2'});
    expect(open.closest('tr')).toHaveTextContent('Full text');
    await user.click(open);
    expect(address().get('screeningTab')).toBe('second_look');
    expect(address().get('article')).toBe('art2');
    expect(address().get('phase')).toBe('full_text');
  });

  it('reads no full text without a full-text step', async () => {
    const reads = serveLists([conflict(1, differ)]);
    show();
    await screen.findByRole('heading', {name: '1 to resolve'});
    expect(reads).not.toContain('full_text');
  });

  it('Start opens the first, title and abstract before full text, and so does Enter', async () => {
    const user = userEvent.setup();
    serveLists([conflict(5, differ), conflict(3, differ)], [conflict(1, differ, {phase: 'full_text'})]);
    show({full_text_reviewer_count: 2});
    await screen.findByRole('heading', {name: '3 to resolve'});
    await user.click(screen.getByRole('button', {name: 'Start'}));
    expect(address().get('article')).toBe('art3');
    await user.click(screen.getByRole('button', {name: 'Back to the list'}));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Record 3'})));
    (document.activeElement as HTMLElement).blur();
    await user.keyboard('{Enter}');
    expect(address().get('article')).toBe('art3');
  });

  it('is one tab stop with arrows, J and K, and Enter opens the row', async () => {
    const user = userEvent.setup();
    serveLists([conflict(1, differ), conflict(2, differ)]);
    show();
    const first = await screen.findByRole('button', {name: 'Record 1'});
    expect(screen.queryByRole('checkbox')).toBeNull();
    first.focus();
    await user.keyboard('j');
    expect(document.activeElement).toBe(screen.getByRole('button', {name: 'Record 2'}));
    await user.keyboard('k{ArrowDown}{Enter}');
    expect(address().get('article')).toBe('art2');
  });

  it('at 390 each record is a card: title, why, both answers', async () => {
    width.set(390);
    serveLists([conflict(1, differ)]);
    show();
    const card = (await screen.findByRole('button', {name: 'Record 1'})).closest<HTMLElement>('[role="listitem"]')!;
    expect(screen.queryByRole('table')).toBeNull();
    expect(card).toHaveTextContent(/Record 1.*You and Ana differ.*You: Exclude.*Ana: Include/);
  });

  it('says that nothing is to resolve, and still what would come here', async () => {
    serveLists([row()]);
    show();
    expect(await screen.findByRole('heading', {name: 'Nothing to resolve'})).toBeInTheDocument();
    expect(screen.getByText(/^An article comes here when it needs one more decision: /)).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: 'Start'})).toBeNull();
  });

  it.each([
    ['title and abstract first', [row()], [conflict(5, null, {phase: 'full_text', status: 'to_screen'})], 'Go to Title & abstract', 'title_abstract'],
    ['then full text', [row({status: 'included'})], [conflict(5, null, {phase: 'full_text', status: 'to_screen'})], 'Go to Full text', 'full_text'],
  ])('with nothing to resolve it leads on: %s', async (_, titles, texts, label, view) => {
    serveLists(titles, texts);
    show({full_text_reviewer_count: 1});
    await userEvent.setup().click(await screen.findByRole('button', {name: new RegExp(`^${label}`)}));
    expect(address().get('screeningTab')).toBe(view);
  });

  it('a manager goes on to the copies that wait, and a reviewer has no button for them', async () => {
    serveLists([row({held_as_duplicate: true})]);
    show({can_manage: true});
    expect(await screen.findByRole('button', {name: /^Compare duplicates/})).toBeInTheDocument();
    cleanup();
    show();
    await screen.findByRole('heading', {name: 'Nothing to resolve'});
    expect(screen.queryByRole('button', {name: /^Compare duplicates/})).toBeNull();
  });

  const COPIES = 'two copies of the same article got different answers';
  const MAYBE = 'an answer is Maybe with no full text to follow';
  const DIFFERENT = 'two people answered differently';
  const TWO = {title_abstract_decides: 'two_people', reviewer_count: 2} as const;
  const ONE = {title_abstract_decides: 'one_person', reviewer_count: 1} as const;
  const AI = {ai: {title_abstract: {match: true}}} as Partial<ScreeningConfigRead>;
  const NOT_FOUND = 'the AI found no reason for an exclusion';
  it.each<[string, Partial<ScreeningConfigRead>, string]>([
    ['one person, no full text', ONE, `${MAYBE}, or ${COPIES}`],
    ['one person, full text', {...ONE, full_text_reviewer_count: 1}, COPIES],
    ['two people, no full text', TWO, `${DIFFERENT}, ${MAYBE}, or ${COPIES}`],
    ['two at full text only', {...ONE, full_text_reviewer_count: 2, full_text_decides: 'two_people'}, `${DIFFERENT}, or ${COPIES}`],
    ['the AI match on', {...ONE, ...AI, full_text_reviewer_count: 1}, `${NOT_FOUND}, or ${COPIES}`],
    ['the AI match on, for who does not review', {...ONE, ...AI, can_review: false, can_arbitrate: true, full_text_reviewer_count: 1}, COPIES],
  ])('names what comes here with %s, from the choice alone', async (_, overrides, causes) => {
    server.use(http.get('*/api/v1/projects/:projectId/screening/ai/differences', () => HttpResponse.error()));
    serveLists([conflict(1, differ)]);
    show(overrides);
    expect(await screen.findByText(`An article comes here when it needs one more decision: ${causes}.`)).toBeInTheDocument();
  });

  it('tells a viewer who sees it here', async () => {
    serveLists([row({status: 'in_review'})]);
    show(VIEWER);
    expect(screen.queryByText(/comes here when/)).toBeNull();
    expect(await screen.findByText('People who screen see here what needs one more decision.')).toBeInTheDocument();
  });
});
