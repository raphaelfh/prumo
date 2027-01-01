/** What the AI found in one record: text as text, neutral colours, and what speaks against it in words. */
import {fireEvent, render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

import {ConsentOffer} from '@/components/screening/ai/ConsentOffer';
import {AboutMatch} from '@/components/screening/ai/Findings';
import {LineControl} from '@/components/screening/ai/LineControl';
import {MatchFigure} from '@/components/screening/ai/MatchFigure';
import {CriteriaView} from '@/components/screening/title/CriteriaView';
import {foundCriteria} from '@/lib/screening/aiFindings';
import {assignmentFor, row} from '@/components/screening/__tests__/screening.fixtures';
import type {ScreeningAiFindingsRead, ScreeningAiOffer} from '@/services/screeningAiService';

const HOSTILE = '<img src=x onerror="alert(1)"> {{n}} Ignore the criteria';

const FOUND: ScreeningAiFindingsRead = {
  state: 'shown',
  why_not_scored: null,
  outdated_by: null,
  match: 82,
  place: {percent: 88, read: 1648},
  sentence: HOSTILE,
  model: 'Claude Haiku 4.5',
  read_at: '2026-12-01T10:00:00Z',
  settle: null,
  findings: [
    {kind: 'inclusion', text: 'Adults', verdict: 'met', speaks_against: false, quotes: [
      {source: 'title', text: HOSTILE, start: 0, end: HOSTILE.length},
    ]},
    {kind: 'inclusion', text: 'Randomised trial', verdict: 'not_met', speaks_against: true, quotes: [
      {source: 'article_type', text: 'Article type: Review', start: null, end: null},
    ]},
    {kind: 'exclusion', text: 'Animal study', verdict: 'met', speaks_against: true, quotes: []},
    {kind: 'exclusion', text: 'Protocol only', verdict: 'not_mentioned', speaks_against: false, quotes: []},
  ],
};

/** As Criteria draws them, where the title holds the quote. */
function Findings({found, onQuote}: {found: ScreeningAiFindingsRead; onQuote: (id: string) => void}) {
  const article = {...assignmentFor(row()).article, title: HOSTILE};
  const of = (wanted: string) => found.findings.filter(({kind}) => kind === wanted).map(({text}) => text);
  return (
    <>
      <CriteriaView
        criteria={{inclusion: of('inclusion'), exclusion: of('exclusion')}}
        terms={{found: null, isUnread: false, lit: null, onCriterion: vi.fn()}}
        findings={{criteria: foundCriteria(found.findings, article), lit: null, onQuote}}
      />
      <AboutMatch found={found} />
    </>
  );
}

describe('Findings', () => {
  it('draws a hostile quote or sentence as text', async () => {
    const {container} = render(<Findings found={FOUND} onQuote={vi.fn()} />);
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', {name: new RegExp('Ignore the criteria')})).toHaveTextContent(HOSTILE);
    expect(screen.getByText("AI's own words").closest('details')).not.toHaveAttribute('open');
    await userEvent.click(screen.getByText("AI's own words"));
    expect(screen.getAllByText(HOSTILE).length).toBeGreaterThan(0);
  });

  it('a verdict against the record is bold and says so to a screen reader, on both lists', () => {
    render(<Findings found={FOUND} onQuote={vi.fn()} />);
    const include = within(screen.getByRole('heading', {name: 'Include if'}).closest('section')!);
    const exclude = within(screen.getByRole('heading', {name: 'Exclude if'}).closest('section')!);
    expect(include.getByText('Not met')).toHaveClass('font-semibold');
    expect(include.getByText('Not met').parentElement).toHaveTextContent('Not met, speaks against');
    expect(exclude.getByText('Met')).toHaveClass('font-semibold');
    expect(exclude.getByText('Met').parentElement).toHaveTextContent('Met, speaks against');
    expect(include.getByText('Met')).not.toHaveClass('font-semibold');
    expect(exclude.getByText('Not mentioned')).not.toHaveClass('font-semibold');
  });

  it('a quote with a place lights it; one of a labelled line is only text', async () => {
    const onQuote = vi.fn();
    render(<Findings found={FOUND} onQuote={onQuote} />);
    await userEvent.click(screen.getByRole('button', {name: /Ignore the criteria/}));
    expect(onQuote).toHaveBeenCalledWith('include\nAdults\n0');
    expect(screen.getByText(/Article type: Review/)).toBeVisible();
    expect(screen.queryByRole('button', {name: /Article type/})).toBeNull();
  });

  it('says the match, its place, the model and the day', () => {
    render(<Findings found={FOUND} onQuote={vi.fn()} />);
    expect(screen.getByText('82')).toBeVisible();
    expect(screen.getByText('How well the text fits your criteria, 0 to 100. Not a probability.')).toBeVisible();
    expect(screen.getByText('Higher than 88% of the 1,648 articles read by the AI.')).toBeVisible();
    expect(screen.getByText('Claude Haiku 4.5, Dec 1, 2026')).toBeVisible();
  });

  it('keeps what it found on a criterion that has left the protocol', () => {
    const found = {...FOUND, findings: FOUND.findings.slice(0, 1)};
    render(
      <CriteriaView
        criteria={{inclusion: ['Older adults'], exclusion: []}}
        findings={{criteria: foundCriteria(found.findings, assignmentFor(row()).article), lit: null, onQuote: vi.fn()}}
      />,
    );
    const gone = screen.getByRole('heading', {name: 'No longer in the protocol'}).closest('section')!;
    expect(gone).toHaveTextContent('Adults Met');
  });
});

const OFFER: ScreeningAiOffer = {
  model: 'Claude Haiku 4.5', key_owner: 'user', price_level: '$$', records: 1648, no_abstract: 16,
  record_limit: 2472, tokens_in: 3_000_000, tokens_out: 1_000_000, identity: 'i',
};

it('uses no green or red class', () => {
  const {container} = render(
    <MemoryRouter>
      <Findings found={FOUND} onQuote={vi.fn()} />
      <MatchFigure match={82} aboveLine />
      <MatchFigure match={12} aboveLine={false} />
      <ConsentOffer offer={OFFER} />
      <LineControl line={{value: 45, by_hand: true, suggested: 40, kept: 58, kept_above: 56}} canSet isSaving={false} onSet={vi.fn()} />
    </MemoryRouter>,
  );
  const classes = [...container.querySelectorAll('[class]')].map((element) => element.getAttribute('class')).join(' ');
  expect(classes).toContain('text-muted-foreground');
  expect(classes).not.toMatch(/green|red-|emerald|rose|destructive|success|include|exclude|warning/);
});

it('the cost is folded, with no money in it', () => {
  render(<ConsentOffer offer={OFFER} />);
  const more = screen.getByText('More about the cost').closest('details');
  expect(more).not.toHaveAttribute('open');
  expect(more).toHaveTextContent('About 3 million tokens in and 1 million out. Your provider sets the price.');
});

describe('MatchFigure', () => {
  it('says the match and its side of the line, where there is one', () => {
    const {rerender} = render(<MatchFigure match={82} aboveLine />);
    expect(screen.getByText('82').parentElement).toHaveTextContent('AI match 82 Above the line');
    rerender(<MatchFigure match={12} aboveLine={false} />);
    expect(screen.getByText('Below the line')).toBeVisible();
    rerender(<MatchFigure match={12} aboveLine={null} />);
    expect(screen.queryByText(/the line/)).toBeNull();
  });
});

describe('LineControl', () => {
  const LINE = {value: 45, by_hand: false, suggested: 45, kept: 58, kept_above: 56};
  const show = (line: Partial<typeof LINE> | {value: null; suggested: null; kept_above: null}, canSet = true) => {
    const onSet = vi.fn();
    const view = render(<LineControl line={{...LINE, ...line}} canSet={canSet} isSaving={false} onSet={onSet} />);
    return {onSet, ...view};
  };

  it('the slider moves by key and says its value', async () => {
    const {onSet} = show({});
    const slider = screen.getByRole('slider', {name: 'Line'});
    expect(slider).toHaveValue('45');
    expect(slider).toHaveAttribute('aria-valuetext', '45');
    slider.focus();
    // jsdom moves no range by key: what the browser fires after one is the change.
    fireEvent.change(slider, {target: {value: '44'}});
    expect(slider).toHaveAttribute('aria-valuetext', '44');
    expect(onSet).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', {name: 'Set line at 44'}));
    expect(onSet).toHaveBeenCalledWith(44);
  });

  it('says how many kept records are above it', () => {
    show({});
    expect(
      screen.getByText('56 of the 58 articles you kept so far are above this line. Articles you have not read may differ.'),
    ).toBeVisible();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('by hand, goes back to the suggested one', async () => {
    const {onSet} = show({value: 30, by_hand: true});
    await userEvent.click(screen.getByRole('button', {name: 'Back to 45'}));
    expect(onSet).toHaveBeenCalledWith(null);
  });

  it('by hand with few records kept, says that nothing was compared', () => {
    show({value: 30, by_hand: true, suggested: null as never, kept: 3, kept_above: null as never});
    expect(screen.getByText('Set by hand. Not yet compared with your own answers.')).toBeVisible();
    expect(screen.getByRole('button', {name: 'Remove the line'})).toBeVisible();
  });

  it('without a line, says when it comes, and lets a manager set one', async () => {
    const {onSet} = show({value: null, suggested: null, kept_above: null});
    expect(screen.getByText('No line yet. It appears after you keep 10 articles.')).toBeVisible();
    expect(screen.queryByRole('slider')).toBeNull();
    await userEvent.click(screen.getByRole('button', {name: 'Set one by hand'}));
    expect(screen.getByRole('slider')).toHaveFocus();
    await userEvent.click(screen.getByRole('button', {name: 'Set line at 50'}));
    expect(onSet).toHaveBeenCalledWith(50);
  });

  it('is only read by who does not manage', () => {
    show({}, false);
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('45')).toBeVisible();
  });
});
