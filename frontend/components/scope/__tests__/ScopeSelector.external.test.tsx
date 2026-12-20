import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {ScopeSelector} from '@/components/scope/ScopeSelector';
import {t} from '@/lib/copy';

describe('ScopeSelector external option', () => {
  it('shows the third option only when a selection exists', () => {
    const {rerender} = render(<ScopeSelector value="included" onChange={() => {}} />);
    expect(screen.queryByRole('radio', {name: t('scope', 'external')})).not.toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(2);
    rerender(<ScopeSelector value="included" onChange={() => {}} externalAvailable />);
    expect(screen.getByRole('radio', {name: t('scope', 'external')})).toBeInTheDocument();
  });

  it('reports the external scope when it is picked', async () => {
    const onChange = vi.fn();
    render(<ScopeSelector value="included" onChange={onChange} externalAvailable />);
    await userEvent.setup().click(screen.getByRole('radio', {name: t('scope', 'external')}));
    expect(onChange).toHaveBeenCalledWith('external');
  });

  it('marks the external option as the selected one', () => {
    render(<ScopeSelector value="external" onChange={() => {}} externalAvailable />);
    expect(screen.getByRole('radio', {name: t('scope', 'external')})).toBeChecked();
  });
});
