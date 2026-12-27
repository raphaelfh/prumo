/**
 * CriteriaPanel — the protocol criteria on the full-text record (spec §9, ruling 8):
 * a collapsed "Criteria (n)" disclosure; nothing at all with no criteria.
 */
import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';

import {CriteriaPanel} from '@/components/screening/CriteriaPanel';

const CRITERIA = {
  inclusion: ['Adults', 'Sepsis'],
  exclusion: ['Not ML', 'Paediatric', 'Animal study'],
};

describe('CriteriaPanel', () => {
  it('disclosure is collapsed and counts every criterion', async () => {
    const user = userEvent.setup();
    render(<CriteriaPanel criteria={CRITERIA} />);
    const toggle = screen.getByRole('button', {name: 'Criteria (5)'});
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Include if')).toBeNull();
    expect(screen.queryByText('Adults')).toBeNull();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('heading', {name: 'Include if'})).toBeInTheDocument();
    expect(screen.getByRole('heading', {name: 'Exclude if'})).toBeInTheDocument();
    expect(screen.getByText('Adults')).toBeInTheDocument();
    expect(screen.getByText('Animal study')).toBeInTheDocument();
  });

  it('renders nothing with no criteria', () => {
    const {container} = render(<CriteriaPanel criteria={{inclusion: [], exclusion: []}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('omits the heading of an empty group', async () => {
    const user = userEvent.setup();
    render(<CriteriaPanel criteria={{inclusion: [], exclusion: ['Not ML']}} />);
    await user.click(screen.getByRole('button', {name: 'Criteria (1)'}));
    expect(screen.queryByRole('heading', {name: 'Include if'})).toBeNull();
    expect(screen.getByRole('heading', {name: 'Exclude if'})).toBeInTheDocument();
    expect(screen.getByText('Not ML')).toBeInTheDocument();
  });
});
