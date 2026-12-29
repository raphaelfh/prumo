import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {ReasonQuestion} from '@/components/screening/fulltext/ReasonQuestion';
import {criterionRows, termsInRecord} from '@/lib/screening/termMarks';
import {listed, PROTOCOL, term} from '@/test/helpers/keyTerms';

import {CriteriaView, type CriteriaTerms} from '../CriteriaView';

const CRITERIA = {inclusion: ['Adults', 'Home care'], exclusion: ['Animal study']};
const TEXTS = ['Adults, usual care and MRI', 'Rats and adults. Rat and rats.'];
const found = termsInRecord(TEXTS, PROTOCOL);
const terms = (overrides: Partial<CriteriaTerms> = {}): CriteriaTerms => ({
  found,
  isUnread: false,
  lit: null,
  onCriterion: vi.fn(),
  ...overrides,
});
/** Every row of the lists as it reads, with its number. */
const rows = () => screen.getAllByRole('listitem').map((item) => item.textContent!.replace(/\s+/g, ' ').trim());

describe('CriteriaView', () => {
  it('without terms is a plain numbered list, on the list', () => {
    render(<CriteriaView criteria={CRITERIA} />);
    expect(rows()).toEqual(['1 Adults', '2 Home care', '3 Animal study']);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByText(/underlined/)).toBeNull();
  });

  it('still says that there are no criteria yet', () => {
    render(<CriteriaView criteria={{inclusion: [], exclusion: []}} terms={terms()} />);
    expect(screen.getByText('The protocol has no criteria yet.')).toBeInTheDocument();
  });

  it('shows under each criterion its words found here with the line they have, and nothing for one without', () => {
    render(<CriteriaView criteria={CRITERIA} terms={terms()} />);
    expect(rows()).toEqual(['1 Adults Found here: Adults', '2 Home care', '3 Animal study Found here: rats']);
    expect(screen.getByText(/^Also underlined:/)).toHaveTextContent('Also underlined: usual care (comparator), MRI');
    expect(listed()).toEqual([
      'Adults: pico-population',
      'rats: muted-foreground dashed',
      'usual care: pico-comparator',
      'MRI: muted-foreground',
    ]);
  });

  it('says of a word whose criterion left that it is no longer in the protocol', () => {
    const old = termsInRecord(['On a diet'], {...PROTOCOL, terms: [term('diet', {criterion_id: 'x', criterion_text: 'Diet'})]});
    render(<CriteriaView criteria={CRITERIA} terms={terms({found: old})} />);
    expect(screen.getByText(/^Also underlined:/)).toHaveTextContent('Also underlined: diet (no longer in the protocol)');
  });

  it('is pressed while lit and says how many places there are, or none', async () => {
    const onCriterion = vi.fn();
    const [adults, home, animals] = criterionRows(CRITERIA);
    const {rerender} = render(<CriteriaView criteria={CRITERIA} terms={terms({onCriterion})} />);
    await userEvent.click(screen.getByRole('button', {name: '2 Home care'}));
    expect(onCriterion).toHaveBeenCalledWith(2);
    expect(screen.getAllByRole('button').map((one) => one.getAttribute('aria-pressed'))).toEqual(['false', 'false', 'false']);

    const says = () => rows().map((row) => /\d places?|None found.*/.exec(row)?.[0]);
    rerender(<CriteriaView criteria={CRITERIA} terms={terms({lit: home})} />);
    expect(screen.getByRole('button', {name: '2 Home care'})).toHaveAttribute('aria-pressed', 'true');
    expect(says()).toEqual([undefined, 'None found as written', undefined]);
    rerender(<CriteriaView criteria={CRITERIA} terms={terms({lit: animals})} />);
    expect(says()).toEqual([undefined, undefined, '3 places']);
    rerender(<CriteriaView criteria={CRITERIA} terms={terms({lit: adults})} />);
    expect(says()).toEqual(['2 places', undefined, undefined]);
  });

  it('never says "none" while the terms are on their way or did not load', () => {
    const [adults] = criterionRows(CRITERIA);
    const {rerender} = render(<CriteriaView criteria={CRITERIA} terms={terms({found: null, lit: adults})} />);
    expect(rows()).toEqual(['1 Adults', '2 Home care', '3 Animal study']);
    rerender(<CriteriaView criteria={CRITERIA} terms={terms({found: null, isUnread: true, lit: adults})} />);
    expect(rows()[0]).toBe('1 Adults Key terms could not be read.');
  });

  it('reaches a tenth criterion by click', async () => {
    const onCriterion = vi.fn();
    const inclusion = Array.from({length: 10}, (_, n) => `Criterion ${n + 1}`);
    render(<CriteriaView criteria={{inclusion, exclusion: []}} terms={terms({onCriterion})} />);
    await userEvent.click(screen.getByRole('button', {name: '10 Criterion 10'}));
    expect(onCriterion).toHaveBeenCalledWith(10);
  });
});

describe('ReasonQuestion', () => {
  const ui = (asked: boolean) => (
    <ReasonQuestion
      criteria={CRITERIA}
      reasons={['Not met: Adults', 'Animal study', 'Other']}
      asked={asked}
      headingId="q"
      onPick={vi.fn()}
      found={found}
    />
  );

  it('shows the same words under its rows while it asks nothing, and none while it asks', () => {
    const {rerender} = render(ui(false));
    expect(rows()).toEqual(['1 Adults Found here: Adults', 'Home care', '2 Animal study Found here: rats', '3 Other']);
    expect(screen.getByText(/^Also underlined:/)).toBeInTheDocument();
    rerender(ui(true));
    expect(listed()).toEqual([]);
    expect(screen.queryByText(/^Also underlined:/)).toBeNull();
    expect(within(screen.getAllByRole('listitem')[2]).getByRole('button')).toHaveTextContent(/^2\s*Animal study$/);
  });
});
