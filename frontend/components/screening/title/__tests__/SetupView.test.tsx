/** Setup in the panel: who decides with or without controls, and the link a manager has. */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {cleanup, render, screen, waitFor} from '@testing-library/react';
import {http, HttpResponse} from 'msw';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

vi.mock('@/contexts/AuthContext', () => ({useAuth: () => ({user: {id: 'u1'}})}));

import {SetupPlaceContext} from '@/components/screening/title/setupPlace';
import {SetupView} from '@/components/screening/title/SetupView';
import {TooltipProvider} from '@/components/ui/tooltip';
import type {ScreeningConfigRead} from '@/services/screeningService';
import {serveAi} from '@/test/helpers/screeningAi';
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
    title_abstract_decides: 'one_person',
    full_text_decides: 'one_person',
    ai: {title_abstract: {match: false, shows: 'after', checking: false, accepted: false}},
    ...overrides,
  };
}
const MANAGER = {can_manage: true, can_arbitrate: true};

function renderSetup(cfg: ScreeningConfigRead, isOpen = true) {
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
  const page = (open: boolean) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/projects/p1?tab=screening']}>
        <TooltipProvider>
          <SetupPlaceContext value={{isOpen: open, lineAsked: 0, leave: () => {}}}>
            <SetupView projectId="p1" config={cfg} />
          </SetupPlaceContext>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
  const {rerender} = render(page(isOpen));
  return Object.assign(seen, {setOpen: (open: boolean) => rerender(page(open))});
}

describe('SetupView', () => {
  it('has no control and asks for no policy for who cannot manage', async () => {
    const seen = renderSetup(config({can_review: false}));
    expect(screen.getByText('One person decides', {selector: 'section:first-of-type p'})).toBeInTheDocument();
    for (const role of ['radio', 'button', 'link', 'checkbox']) expect(screen.queryByRole(role)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen.policy).toBe(0);
  });

  it('has the switch of the own sorting, but not under AI first', async () => {
    const sorting = () => screen.queryByRole('switch', {name: /^Likely relevant first/});
    const chosen = (shows: 'before' | 'after') =>
      config({title_abstract_decides: 'one_person', ai: {title_abstract: {match: true, shows, checking: false, accepted: false}}} as Partial<ScreeningConfigRead>);
    server.use(
      http.get('*/api/v1/projects/:projectId/screening/order', () =>
        HttpResponse.json({ok: true, data: {is_on: true, learned_at: null, learned_from: null, kept: 0, excluded: 0}}),
      ),
      http.get('*/api/v1/projects/:projectId/screening/ai', () => HttpResponse.json({ok: false}, {status: 404})),
    );
    renderSetup(chosen('after'));
    await waitFor(() => expect(sorting()).toBeInTheDocument());
    cleanup();
    renderSetup(chosen('before'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sorting()).toBeNull();
  });

  it('asks for the order by AI match only while it is open', async () => {
    const ai = serveAi();
    const first = config({title_abstract_decides: 'one_person', ai: {title_abstract: {match: true, shows: 'before', checking: false, accepted: false}}} as Partial<ScreeningConfigRead>);
    const {setOpen} = renderSetup(first, false);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ai.asked).not.toContain('order');
    setOpen(true);
    await waitFor(() => expect(ai.asked).toContain('order'));
  });

  it('gives a manager the form and the criteria link', async () => {
    renderSetup(config(MANAGER));
    expect(await screen.findByRole('radiogroup', {name: 'Who decides: title and abstract'})).toBeInTheDocument();
    expect(screen.getByRole('link', {name: 'Include and exclude criteria'})).toHaveAttribute(
      'href',
      '/projects/p1?tab=protocol&section=eligibility',
    );
  });

  describe('the seven usual reasons', () => {
    const USUAL = 'The protocol has no exclusion criteria, so seven usual reasons are offered at full text.';

    it('are said while there are no exclusion criteria, with the link only for who can edit them', async () => {
      renderSetup(config(MANAGER));
      expect(screen.getByText(USUAL)).toBeInTheDocument();
      const link = screen.getByRole('link', {name: 'Include and exclude criteria'});
      expect(link).toHaveClass('underline');
      expect(link.parentElement).toContainElement(screen.getByText(USUAL));
      cleanup();
      renderSetup(config());
      expect(screen.getByText(USUAL)).toBeInTheDocument();
      expect(screen.queryByRole('link')).toBeNull();
    });

    it.each<[string, Partial<ScreeningConfigRead>]>([
      ['with a criterion', {exclusion_reasons: ['Animal study']}],
      ['without the full-text step', {full_text_reviewer_count: null, full_text_decides: 'none'}],
    ])('are not said %s', (_, overrides) => {
      renderSetup(config(overrides));
      expect(screen.getByText('One person decides', {selector: 'section:first-of-type p'})).toBeInTheDocument();
      expect(screen.queryByText(USUAL)).toBeNull();
    });
  });
});
