import {render, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {ChangeList, ClashSides} from '@/components/protocol/ChangeList';
import type {FieldChange} from '@/lib/protocol/changes';

const render1 = (...changes: FieldChange[]) => render(<ChangeList changes={changes} labels={{}} />);
const row = (name: string) => screen.getByText(name).closest('li') as HTMLElement;

describe('ChangeList', () => {
  it('queries that are the same on both sides: nothing else on either, never "Empty"', () => {
    const same = {Embase: {query: 'a', state: 'written', base: ''}};
    const {unmount} = render(<ClashSides fieldKey="protocol_metadata.database_queries" theirs={same} mine={same} />);
    expect(screen.getAllByText('Nothing else')).toHaveLength(2);
    expect(screen.queryByText('Empty')).toBeNull();
    unmount();
    render(<ClashSides fieldKey="protocol_metadata.database_queries" theirs={{}} mine={{}} />);
    expect(screen.getAllByText('Empty')).toHaveLength(2);
  });

  it('clamps a text of more than three lines, however short', () => {
    render(<ClashSides fieldKey="review_rationale" theirs={'a\n'.repeat(59) + 'a'} mine={'b\nb\nb'} />);
    expect(screen.getAllByRole('button', {name: 'Show more'})).toHaveLength(1);
    expect(document.querySelector('.line-clamp-3')?.textContent).toMatch(/^a/);
  });

  it('says "Order changed" for a list with the same items in another order', () => {
    render1({key: 'review_keywords', before: ['a', 'b'], after: ['b', 'a']});
    expect(within(row('Keywords')).getByText('Order changed')).toBeInTheDocument();
  });

  it('shows a stage phase it does not know by its raw name', () => {
    render1({
      key: 'protocol_metadata.review_stage',
      before: {pilot: 'not_started'},
      after: {pilot: 'not_started', mystery_phase: 'started'},
    });
    expect(row('Stage of the review').textContent).toContain('mystery_phase');
  });

  it('has no heading without a line under it', () => {
    render1(
      {key: 'review_keywords', before: ['a', 'a'], after: ['a']},
      {key: 'review_title', before: 'Same', after: 'Same'},
      {key: 'protocol_metadata.databases', before: ['x', 'y'], after: ['y', 'x']},
    );
    for (const item of screen.getAllByRole('listitem')) {
      const heading = item.querySelector('p')?.textContent ?? '';
      expect((item.textContent ?? '').length, heading).toBeGreaterThan(heading.length);
    }
  });

  it('names the condition as the review type does', () => {
    render(<ChangeList changes={[{key: 'condition_studied', before: '', after: 'Stroke'}]} labels={{condition_studied: 'Target condition'}} />);
    expect(screen.getByText('Target condition')).toBeInTheDocument();
    expect(screen.queryByText('Condition')).toBeNull();
  });

  it('says "Kept as it is" for a chosen field that reads the same, empty or not', () => {
    render1({key: 'review_title', before: '', after: ''}, {key: 'review_keywords', before: [], after: []});
    expect(screen.getAllByText('Kept as it is')).toHaveLength(2);
  });

  it('keeps duplicate items apart: no colliding keys', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render1({key: 'review_keywords', before: [], after: ['dup', 'dup']});
    expect(screen.getAllByText('dup')).toHaveLength(2);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it('marks removed and added with a hidden sign, strikes only the removed, underlines neither', () => {
    render1({key: 'review_title', before: 'Old', after: 'New'});
    const removed = screen.getByText('Old');
    const added = screen.getByText('New');
    expect(removed.tagName).toBe('DEL');
    expect(removed.className).toContain('line-through');
    expect(added.className).not.toContain('line-through');
    expect(added.className).toContain('no-underline');
    expect(removed.className).not.toContain('underline');
    const signs = [...document.querySelectorAll('[aria-hidden="true"]')].map((el) => el.textContent);
    expect(signs).toEqual(['−', '+']);
    expect(screen.getByText('Removed')).toHaveClass('sr-only');
  });
});

describe('ClashSides', () => {
  const side = (name: string) => screen.getByRole('group', {name});

  it('for a list shows what each side has that the other has not, and how many they share', () => {
    render(<ClashSides fieldKey="picots.population.inclusion" theirs={['Adults', 'Theirs one', 'Both']} mine={['Adults', 'Both', 'Mine one', 'Mine two']} />);
    expect(side('Theirs')).toHaveTextContent(/^TheirsTheirs one$/);
    expect(side('Yours')).toHaveTextContent(/^YoursMine oneMine two$/);
    expect(screen.getByText('In both lists: 2')).toBeInTheDocument();
  });

  it('says so when one side only took items out, and when it is empty', () => {
    const {rerender} = render(<ClashSides fieldKey="review_keywords" theirs={['a', 'b']} mine={['a']} />);
    expect(side('Theirs')).toHaveTextContent(/^Theirsb$/);
    expect(side('Yours')).toHaveTextContent('Nothing else');
    rerender(<ClashSides fieldKey="review_keywords" theirs={['a']} mine={[]} />);
    expect(side('Yours')).toHaveTextContent('Empty');
    expect(screen.queryByText(/In both lists/)).toBeNull();
  });

  it('shows both orders of a list that only changed its order', () => {
    render(<ClashSides fieldKey="review_keywords" theirs={['a', 'b']} mine={['b', 'a']} />);
    expect(side('Theirs')).toHaveTextContent(/^Theirsab$/);
    expect(side('Yours')).toHaveTextContent(/^Yoursba$/);
    expect(screen.getByText('The same items in another order')).toBeInTheDocument();
  });

  it('does not speak of order when both lists came to read the same', () => {
    render(<ClashSides fieldKey="review_keywords" theirs={['a', 'b']} mine={['a', ' b ']} />);
    expect(screen.queryByText('The same items in another order')).toBeNull();
    expect(screen.getByText('In both lists: 2')).toBeInTheDocument();
  });

  it('names the phases of the stage that differ, in words', () => {
    render(
      <ClashSides
        fieldKey="protocol_metadata.review_stage"
        theirs={{pilot: 'completed', searching: 'started'}}
        mine={{pilot: 'completed', searching: 'completed', rob: 'started'}}
      />,
    );
    expect(side('Theirs')).toHaveTextContent('Formal searching / study identification: Started');
    expect(side('Theirs')).toHaveTextContent('Risk of bias / quality assessment: Not started');
    expect(side('Yours')).toHaveTextContent('Formal searching / study identification: Completed');
    expect(side('Yours')).toHaveTextContent('Risk of bias / quality assessment: Started');
    expect(screen.queryByText(/Pilot work/)).toBeNull();
  });

  it('shows a switch as Yes or No and a review type by its name', () => {
    const {rerender} = render(<ClashSides fieldKey="picots_enabled" theirs={false} mine />);
    expect(side('Theirs')).toHaveTextContent(/^TheirsNo$/);
    expect(side('Yours')).toHaveTextContent(/^YoursYes$/);
    rerender(<ClashSides fieldKey="review_type" theirs="diagnostic" mine={null} />);
    expect(side('Theirs')).toHaveTextContent('Diagnostic tests');
    expect(side('Yours')).toHaveTextContent('Empty');
  });

  it('strikes nothing and marks nothing as removed or added: both texts are valid', () => {
    const {container} = render(<ClashSides fieldKey="review_title" theirs="Their title" mine="My title" />);
    expect(container.querySelector('del, ins')).toBeNull();
    expect(container.innerHTML).not.toMatch(/line-through|destructive|success/);
    expect(container.textContent).toBe('TheirsTheir titleYoursMy title');
  });
});

describe('the queries by database', () => {
  const KEY = 'protocol_metadata.database_queries';
  type Map = Record<string, {query: string; state: string; base: string}>;
  const entry = (query: string, state = 'written', base = '') => ({query, state, base});
  const lines = (before: Map, after: Map) => {
    const {container, unmount} = render1({key: KEY, before, after});
    const said = [...container.querySelectorAll('del, ins, p:not(.font-medium)')].map((el) => `${el.tagName}|${el.textContent}`);
    unmount();
    return said;
  };

  it('one added, one removed, one replaced, by name; one that stays is not shown', () => {
    expect(
      lines(
        {Scopus: entry('old'), CINAHL: entry('gone'), LILACS: entry('same')},
        {Scopus: entry('new', 'converted', 'f1'), Embase: entry('in', 'edited', 'f1'), LILACS: entry('same')},
      ),
    ).toEqual([
      'DEL|CINAHL:\ngone',
      'INS|Embase (converted from PubMed, then edited, not run on the site):\nin',
      'DEL|Scopus:\nold',
      'INS|Scopus (converted from PubMed, not run on the site):\nnew',
    ]);
  });

  it('a change of base or of state alone is told in words, without the text', () => {
    expect(lines({Embase: entry('a', 'edited', 'f1')}, {Embase: entry('a', 'edited', 'f2')})).toEqual([
      'P|Embase: same text, kept for a changed PubMed strategy.',
    ]);
    expect(lines({Embase: entry('a', 'converted', 'f1')}, {Embase: entry('a', 'edited', 'f2')})).toEqual([
      'P|Embase: same text, now converted from PubMed, then edited, not run on the site.',
    ]);
    expect(lines({Embase: entry('a')}, {Embase: entry('a', 'converted', 'f2')})).toEqual([
      'P|Embase: same text, now converted from PubMed, not run on the site.',
    ]);
    expect(lines({Embase: entry('a', 'edited', 'f2')}, {Embase: entry('a')})).toEqual(['P|Embase: same text, now written by hand.']);
  });

  it('chosen over the same stored value, it is shown as it stands', () => {
    const same = {Embase: entry('a', 'converted', 'f1')};
    expect(lines(same, same)).toEqual(['P|Embase (converted from PubMed, not run on the site):\na']);
    expect(lines({}, {})).toEqual(['P|Kept as it is']);
  });

  const sides = (theirs: Map, mine: Map) => {
    const {unmount, container} = render(<ClashSides fieldKey={KEY} theirs={theirs} mine={mine} />);
    const read = (name: string) => [...screen.getByRole('group', {name}).querySelectorAll('p:not([id])')].map((el) => el.textContent);
    const said = {theirs: read('Theirs'), mine: read('Yours'), common: container.querySelector('.space-y-1\\.5 > p')?.textContent};
    unmount();
    return said;
  };

  it('a clash shows each database that differs on both sides, and names those that do not', () => {
    expect(
      sides(
        {Embase: entry('their text'), CINAHL: entry('c'), LILACS: entry('l')},
        {Embase: entry('my text', 'converted', 'f1'), Scopus: entry('s'), LILACS: entry('l')},
      ),
    ).toEqual({
      theirs: ['CINAHL:\nc', 'Embase:\ntheir text', 'Scopus: no strategy'],
      mine: ['CINAHL: no strategy', 'Embase (converted from PubMed, not run on the site):\nmy text', 'Scopus:\ns'],
      common: 'The same on both sides: LILACS',
    });
  });

  it('a clash on the base alone says so, as both sides read the same', () => {
    const text = 'Embase (converted from PubMed, then edited, not run on the site):\na';
    expect(sides({Embase: entry('a', 'edited', 'f1')}, {Embase: entry('a', 'edited', 'f2')})).toEqual({
      theirs: [text],
      mine: [text],
      common: 'Embase: same text, kept for a changed PubMed strategy.',
    });
  });
});
