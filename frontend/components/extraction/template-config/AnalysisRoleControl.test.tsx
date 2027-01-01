import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {AnalysisRoleControl} from './AnalysisRoleControl';

const ROLE_LABELS = [
  'Not chosen',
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
  it('offers every role and saves the choice at once', async () => {
    const onSave = vi.fn();
    render(<AnalysisRoleControl role={null} measure={null} autoFocus={false} onSave={onSave} />);
    const select = screen.getByRole('combobox', {name: 'Use in the analysis as'});
    const labels = Array.from(select.querySelectorAll('option')).map((o) => o.textContent);
    expect(labels).toEqual(ROLE_LABELS);

    await userEvent.selectOptions(select, 'Estimate');
    expect(onSave).toHaveBeenCalledWith({analysis_role: 'estimate'});
  });

  it('keeps "not used in analysis" distinct from not chosen', async () => {
    const onSave = vi.fn();
    render(<AnalysisRoleControl role="estimate" measure={null} autoFocus={false} onSave={onSave} />);
    const select = screen.getByRole('combobox', {name: 'Use in the analysis as'});
    await userEvent.selectOptions(select, 'Not used in analysis');
    await userEvent.selectOptions(select, 'Not chosen');
    expect(onSave.mock.calls).toEqual([[{analysis_role: 'none'}], [{analysis_role: null}]]);
  });

  it('saves the measure when it is left, and an empty one as none', async () => {
    const onSave = vi.fn();
    render(<AnalysisRoleControl role="estimate" measure="OR" autoFocus={false} onSave={onSave} />);
    const measure = screen.getByRole('textbox', {name: 'Measure'});
    expect(measure).toHaveAttribute('maxlength', '80');
    await userEvent.clear(measure);
    await userEvent.tab();
    expect(onSave).toHaveBeenCalledExactlyOnceWith({measure: null});
  });
});
