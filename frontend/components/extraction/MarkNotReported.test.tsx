import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {RunEditabilityProvider} from '@/components/runs/RunEditabilityContext';
import type {AISuggestion} from '@/types/ai-extraction';
import type {ExtractionField} from '@/types/extraction';
import {PublishedBeforeProvider} from '@/components/runs/PublishedBefore';
import {MarkNotReported} from './MarkNotReported';

const question = (id: string, field: Partial<ExtractionField> = {}, value: unknown = '') => ({
  instanceId: 'i', fieldId: id, value, field: {id, label: `Question ${id}`, ...field} as ExtractionField,
});
const suggestion = (value: unknown, status = 'pending') => ({id: 's', value, status}) as AISuggestion;
const MARKER = {value: null, absent_reason: 'no_information'};

describe('MarkNotReported', () => {
  it('asks first, lists the questions, then records one answer for each', async () => {
    const user = userEvent.setup();
    const onMark = vi.fn();
    render(<MarkNotReported sectionLabel="Participants" onMark={onMark} questions={[
      question('a'), question('b'),
      question('answered', {}, 'x'),
      question('marked', {}, MARKER),
      question('scale', {allowed_values: [{value: 'Unclear', label: 'Unclear'}]}),
      question('off', {allows_no_information: false}),
      question('name', {is_entity_key: true}),
      question('ai'), question('nothing'), question('refused'),
    ]} suggestions={{i_ai: suggestion('Cohort'), i_nothing: suggestion(MARKER), i_refused: suggestion('x', 'rejected')}}/>);
    await user.click(screen.getByRole('button', {name: 'Mark the 4 empty questions as not reported'}));
    expect(onMark).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getAllByRole('listitem').map((li) => li.textContent))
      .toEqual(['Question a', 'Question b', 'Question nothing', 'Question refused']);
    expect(dialog).toHaveTextContent('Left out: 1 with an AI answer to check.');
    await user.click(within(dialog).getByRole('button', {name: 'Mark as not reported'}));
    expect(onMark.mock.calls).toEqual(['a', 'b', 'nothing', 'refused'].map((id) => ['i', id, MARKER]));
  });

  it('is not offered for a single question or on a read-only run', () => {
    const {rerender, container} = render(<MarkNotReported sectionLabel="S" questions={[question('a')]} onMark={vi.fn()}/>);
    expect(container).toBeEmptyDOMElement();
    rerender(<RunEditabilityProvider stage="finalized"><MarkNotReported sectionLabel="S" questions={[question('a'), question('b')]} onMark={vi.fn()}/></RunEditabilityProvider>);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('leaves out a question with an answer published before, and says so', async () => {
    const user = userEvent.setup();
    const onMark = vi.fn();
    render(
      <PublishedBeforeProvider value={{before: {i_old: 'Cohort'}, values: {}, unkept: [], keep: vi.fn(), busy: false}}>
        <MarkNotReported sectionLabel="S" questions={[question('a'), question('b'), question('old')]} onMark={onMark}/>
      </PublishedBeforeProvider>,
    );
    await user.click(screen.getByRole('button'));
    expect(screen.getByText('Left out: 1 with an answer published before.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', {name: 'Mark as not reported'}));
    expect(onMark.mock.calls.map(([, id]) => id)).toEqual(['a', 'b']);
  });
});
