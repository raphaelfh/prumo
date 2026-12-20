import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it} from 'vitest';

import {SendBlockerNote, SendToFullTextButton} from '@/components/screening/ScreeningToolbarActions';

import {config, MANAGER, REVIEWER} from './screeningWorkspace.fixtures';

const BASE = {full_text_reviewer_count: 1, exclusion_reasons: ['r'], full_text_ready: 3};

function renderNote(overrides: Parameters<typeof config>[0]) {
  return render(
    <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
      <SendBlockerNote config={config(overrides)} />
    </MemoryRouter>,
  );
}

describe('SendBlockerNote', () => {
  it('manager, full text off: text and a link to Screening settings', () => {
    renderNote({...MANAGER, ...BASE, full_text_reviewer_count: null});
    expect(screen.getByText(/Full-text screening is off/)).toBeVisible();
    expect(screen.getByRole('link', {name: 'Open Screening settings'})).toHaveAttribute(
      'href',
      expect.stringContaining('screeningTab=settings'),
    );
  });

  it('manager, no exclusion reasons: text and a link to eligibility', () => {
    renderNote({...MANAGER, ...BASE, exclusion_reasons: []});
    expect(screen.getByText(/Add exclusion reasons to the protocol first/)).toBeVisible();
    expect(screen.getByRole('link', {name: 'Open eligibility'})).toHaveAttribute(
      'href',
      expect.stringContaining('section=eligibility'),
    );
  });

  it('manager, nothing ready: text only', () => {
    renderNote({...MANAGER, ...BASE, full_text_ready: 0});
    expect(screen.getByText('No records are ready for full text')).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it.each([
    ['off', {full_text_reviewer_count: null}],
    ['no reasons', {exclusion_reasons: []}],
  ])('a non-manager sees the text and no link (%s)', (_name, overrides) => {
    renderNote({...REVIEWER, ...BASE, ...overrides});
    expect(screen.getByText(/Full-text screening is off|Add exclusion reasons/)).toBeVisible();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('renders nothing when nothing blocks the send', () => {
    const {container} = renderNote({...MANAGER, ...BASE});
    expect(container).toBeEmptyDOMElement();
  });

  it('the disabled send button points at the visible reason', () => {
    const client = new QueryClient();
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <SendToFullTextButton projectId="p1" config={config({...MANAGER, ...BASE, full_text_ready: 0})} />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const button = screen.getByRole('button', {name: /to full text/});
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription('No records are ready for full text');
  });
});
