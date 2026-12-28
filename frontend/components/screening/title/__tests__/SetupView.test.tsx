/** Setup in the panel: who decides with or without controls, and the two links a manager has. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {cleanup, render, screen} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {SetupView} from '@/components/screening/title/SetupView';
import {TooltipProvider} from '@/components/ui/tooltip';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {server} from '@/test/mocks/server';

const POLICY_URL = '*/api/v1/projects/:projectId/screening/policy';

function config(overrides: Partial<ScreeningConfigRead> = {}): ScreeningConfigRead {
  return {
    can_arbitrate: false,
    can_manage: false,
    can_review: true,
    enrolled: 3,
    exclusion_reasons: [],
    reviewer_capable: 2,
    reviewer_count: 1,
    full_text_reviewer_count: 1,
    full_text_enrolled: 0,
    ...overrides,
  };
}
const MANAGER = {can_manage: true, can_arbitrate: true};

function renderSetup(cfg: ScreeningConfigRead) {
  const seen = {policy: 0};
  server.use(
    http.get(POLICY_URL, () => {
      seen.policy += 1;
      return HttpResponse.json({
        ok: true,
        data: {title_abstract: null, full_text: null, reviewer_capable: 2, can_remove_full_text: true},
      });
    }),
  );
  const client = new QueryClient({defaultOptions: {queries: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
        <TooltipProvider>
          <SetupView projectId="p1" config={cfg} />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return seen;
}

describe('SetupView', () => {
  it('has no control and asks for no policy for who cannot manage', async () => {
    const seen = renderSetup(config({can_review: false}));
    expect(screen.getByText('One person decides', {selector: 'section:first-of-type p'})).toBeInTheDocument();
    for (const role of ['radio', 'button', 'link', 'checkbox']) expect(screen.queryByRole(role)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.policy).toBe(0);
  });

  it('gives a manager the form, the calibration and the criteria links', async () => {
    renderSetup(config(MANAGER));
    expect(await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'AI calibration'})).toHaveAttribute(
      'href',
      '/projects/p1?tab=screening&screeningTab=calibration',
    );
    expect(screen.getByRole('link', {name: 'Include and exclude criteria'})).toHaveAttribute(
      'href',
      '/projects/p1?tab=protocol&section=eligibility',
    );
  });

  it('has no calibration link before a choice', async () => {
    renderSetup(config({...MANAGER, reviewer_count: null, full_text_reviewer_count: null}));
    expect(await screen.findByRole('link', {name: 'Include and exclude criteria'})).toBeInTheDocument();
    expect(screen.queryByRole('link', {name: 'AI calibration'})).toBeNull();
  });

  describe('the seven usual reasons', () => {
    const USUAL = 'The protocol has no exclusion criteria, so seven usual reasons are offered at full text.';

    it('are said while there are no exclusion criteria, with the link only for who can edit them', async () => {
      renderSetup(config(MANAGER));
      expect(screen.getByText(USUAL)).toBeInTheDocument();
      // Together, and before the calibration, which they do not belong to.
      const link = screen.getByRole('link', {name: 'Include and exclude criteria'});
      expect(link).toHaveClass('underline');
      expect(link.parentElement).toContainElement(screen.getByText(USUAL));
      const calibration = screen.getByRole('link', {name: 'AI calibration'});
      expect(link.compareDocumentPosition(calibration)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      expect(link.parentElement).not.toContainElement(calibration);
      cleanup();
      renderSetup(config());
      expect(screen.getByText(USUAL)).toBeInTheDocument();
      expect(screen.queryByRole('link')).toBeNull();
    });

    it.each([
      ['with a criterion', {exclusion_reasons: ['Animal study']}],
      ['without the full-text step', {full_text_reviewer_count: null}],
    ])('are not said %s', (_, overrides) => {
      renderSetup(config(overrides));
      expect(screen.getByText('One person decides', {selector: 'section:first-of-type p'})).toBeInTheDocument();
      expect(screen.queryByText(USUAL)).toBeNull();
    });
  });
});
