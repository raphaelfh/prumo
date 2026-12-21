/**
 * AiSuggestionPanel: the model's own suggestion, its reason, and the criteria grouped in the six
 * kind x verdict buckets, each with its quote and a "Verify manually" badge for an unverified one.
 * It is advice only: nothing in it is a control.
 */
import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {AiSuggestionPanel} from '@/components/screening/AiSuggestionPanel';
import type {ScreeningAiSuggestionRead} from '@/services/screeningService';

const CRITERIA: ScreeningAiSuggestionRead['criteria'] = [
  {n: 1, kind: 'inclusion', text: 'Adults', verdict: 'met', quote: 'adults with sepsis', quote_verified: true},
  {n: 2, kind: 'inclusion', text: 'ICU setting', verdict: 'not_met', quote: 'outpatient clinic', quote_verified: false},
  {n: 3, kind: 'inclusion', text: 'Prospective design', verdict: 'unclear', quote: null, quote_verified: false},
  {n: 4, kind: 'exclusion', text: 'Animal study', verdict: 'met', quote: 'in mice', quote_verified: true},
  {n: 5, kind: 'exclusion', text: 'Case report', verdict: 'not_met', quote: 'cohort of 200', quote_verified: true},
  {n: 6, kind: 'exclusion', text: 'Non-English', verdict: 'unclear', quote: null, quote_verified: false},
];

function suggestion(overrides: Partial<ScreeningAiSuggestionRead> = {}): ScreeningAiSuggestionRead {
  return {
    id: 's1',
    suggestion: 'include',
    confidence: 0.8,
    reason: 'Adults with sepsis.',
    created_at: '2026-12-01T00:00:00Z',
    engine: {provider: 'openai', model: 'gpt-4o-mini'},
    prompt_version: 'v1',
    criteria: CRITERIA,
    ...overrides,
  };
}

describe('AiSuggestionPanel', () => {
  it('shows the suggestion, its confidence and its reason as a proposal', () => {
    render(<AiSuggestionPanel suggestion={suggestion({suggestion: 'maybe'})} />);
    const region = screen.getByRole('region', {name: 'AI suggestion'});
    expect(within(region).getByText('Suggests maybe')).toBeInTheDocument();
    expect(within(region).getByText('Confidence 80%')).toBeInTheDocument();
    expect(within(region).getByText('Adults with sepsis.')).toBeInTheDocument();
    expect(within(region).getByText('A proposal only. You decide.')).toBeInTheDocument();
  });

  it('renders the six buckets in order from a fixture with every kind and verdict', () => {
    render(<AiSuggestionPanel suggestion={suggestion()} />);
    const titles = screen.getAllByRole('heading', {level: 4}).map((h) => h.textContent);
    expect(titles).toEqual([
      'Inclusion criteria met',
      'Inclusion criteria not met',
      'Inclusion criteria unclear',
      'Exclusion criteria met',
      'Exclusion criteria not met',
      'Exclusion criteria unclear',
    ]);
    const expected: Record<string, string> = {
      'Inclusion criteria met': 'Adults',
      'Inclusion criteria not met': 'ICU setting',
      'Inclusion criteria unclear': 'Prospective design',
      'Exclusion criteria met': 'Animal study',
      'Exclusion criteria not met': 'Case report',
      'Exclusion criteria unclear': 'Non-English',
    };
    for (const [name, text] of Object.entries(expected)) {
      const bucket = screen.getByRole('region', {name});
      expect(within(bucket).getByText(new RegExp(text))).toBeInTheDocument();
    }
  });

  it('badges only an unverified quote, never a missing one', () => {
    render(<AiSuggestionPanel suggestion={suggestion()} />);
    expect(screen.getAllByText('Verify manually')).toHaveLength(1);
    const notMet = screen.getByRole('region', {name: 'Inclusion criteria not met'});
    expect(within(notMet).getByText('Verify manually')).toBeInTheDocument();
    expect(within(notMet).getByText(/outpatient clinic/)).toBeInTheDocument();
  });

  it('says None in an empty bucket', () => {
    render(<AiSuggestionPanel suggestion={suggestion({criteria: [CRITERIA[0]]})} />);
    const empty = screen.getByRole('region', {name: 'Exclusion criteria met'});
    expect(within(empty).getByText('None')).toBeInTheDocument();
  });

  it('is advice only: it holds no control and clicking it does nothing', async () => {
    const user = userEvent.setup();
    render(<AiSuggestionPanel suggestion={suggestion()} />);
    const region = screen.getByRole('region', {name: 'AI suggestion'});
    expect(within(region).queryAllByRole('button')).toHaveLength(0);
    expect(within(region).queryAllByRole('radio')).toHaveLength(0);
    expect(within(region).queryAllByRole('checkbox')).toHaveLength(0);
    await user.click(within(region).getByText('Suggests include'));
    await user.click(within(region).getByText('Adults with sepsis.'));
    expect(region).toBeInTheDocument();
  });
});
