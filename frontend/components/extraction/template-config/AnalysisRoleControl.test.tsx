import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {AnalysisRoleControl} from './AnalysisRoleControl';

const ROLE_LABELS = [
  'Not mapped',
  'Estimate',
  'Lower bound',
  'Upper bound',
  'Standard error (as reported)',
  'Sample size',
  'Events',
  'Validation cohort',
  'Model',
  'Time point',
  'Outcome',
  'Not used in analysis',
];

describe('AnalysisRoleControl', () => {
  it('offers every role and reports the choice', async () => {
    const onChange = vi.fn();
    render(
      <AnalysisRoleControl role={null} measure="" disabled={false} onChange={onChange} />,
    );
    const select = screen.getByRole('combobox', {name: 'Analysis role'});
    const labels = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
    expect(labels).toEqual(ROLE_LABELS);

    await userEvent.selectOptions(select, 'Estimate');
    expect(onChange).toHaveBeenCalledWith({role: 'estimate', measure: ''});
  });

  it('clears the role back to null', async () => {
    const onChange = vi.fn();
    render(
      <AnalysisRoleControl
        role="estimate"
        measure="c-statistic"
        disabled={false}
        onChange={onChange}
      />,
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', {name: 'Analysis role'}),
      'Not mapped',
    );
    expect(onChange).toHaveBeenCalledWith({role: null, measure: 'c-statistic'});
  });

  it('keeps "not used in analysis" distinct from not mapped', async () => {
    const onChange = vi.fn();
    render(
      <AnalysisRoleControl role={null} measure="" disabled={false} onChange={onChange} />,
    );
    await userEvent.selectOptions(
      screen.getByRole('combobox', {name: 'Analysis role'}),
      'Not used in analysis',
    );
    expect(onChange).toHaveBeenCalledWith({role: 'none', measure: ''});
  });

  it('reports the measure as typed', async () => {
    const onChange = vi.fn();
    render(
      <AnalysisRoleControl role="estimate" measure="" disabled={false} onChange={onChange} />,
    );
    await userEvent.type(screen.getByRole('textbox', {name: 'Measure'}), 'c');
    expect(onChange).toHaveBeenCalledWith({role: 'estimate', measure: 'c'});
  });

  it('flags a measure longer than 80 characters', () => {
    render(
      <AnalysisRoleControl
        role="estimate"
        measure={'x'.repeat(81)}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByText('Use 80 characters or fewer.')).toBeInTheDocument();
    expect(screen.getByRole('textbox', {name: 'Measure'})).toHaveAttribute(
      'aria-invalid',
      'true',
    );
  });

  it('accepts exactly 80 characters', () => {
    render(
      <AnalysisRoleControl
        role="estimate"
        measure={'x'.repeat(80)}
        disabled={false}
        onChange={vi.fn()}
      />,
    );
    expect(screen.queryByText('Use 80 characters or fewer.')).not.toBeInTheDocument();
  });

  it('says a role only labels the field and computes nothing', () => {
    render(
      <AnalysisRoleControl role={null} measure="" disabled={false} onChange={vi.fn()} />,
    );
    expect(
      screen.getByText(/only labels this field for the analysis table and computes nothing/),
    ).toBeInTheDocument();
  });

  it('is read only when disabled', () => {
    render(
      <AnalysisRoleControl role="estimate" measure="c-statistic" disabled onChange={vi.fn()} />,
    );
    expect(screen.getByRole('combobox', {name: 'Analysis role'})).toBeDisabled();
    expect(screen.getByRole('textbox', {name: 'Measure'})).toBeDisabled();
  });
});
