/**
 * ScreeningSettings — the protocol's exclusion reasons with the way to edit
 * them. Who decides is `WhoDecides.test.tsx`. Real English copy.
 */
import {QueryClient, QueryClientProvider} from '@tanstack/react-query';
import {render, screen} from '@testing-library/react';
import {MemoryRouter} from 'react-router';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));

import {ScreeningSettings} from '@/components/screening/ScreeningSettings';
import {TooltipProvider} from '@/components/ui/tooltip';
import type {ScreeningConfigRead as ConfigRead} from '@/services/screeningService';


function config(overrides: Partial<ConfigRead> = {}): ConfigRead {
  return {
    can_arbitrate: true,
    can_manage: true,
    can_review: true,
    enrolled: 0,
    exclusion_reasons: [],
    not_enrolled: 4,
    reviewer_capable: 2,
    reviewer_count: null,
    full_text_reviewer_count: null,
    full_text_ready: 0,
    full_text_enrolled: 0,
    ...overrides,
  };
}

function renderSettings(read: ConfigRead = config()) {
  const client = new QueryClient({defaultOptions: {queries: {retry: false, gcTime: 0}, mutations: {retry: false}}});
  render(
    <QueryClientProvider client={client}>
      <TooltipProvider delayDuration={0}>
        <MemoryRouter initialEntries={['/projects/p1?tab=screening&screeningTab=settings']}>
          <ScreeningSettings projectId="p1" config={read} />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

describe('ScreeningSettings', () => {
  it("lists the protocol's exclusion reasons with Edit in protocol", () => {
    renderSettings(config({exclusion_reasons: ['Wrong population', 'Wrong design']}));
    const list = screen.getByRole('list', {name: 'Exclusion reasons'});
    expect(list).toHaveTextContent('Wrong population');
    expect(list).toHaveTextContent('Wrong design');
    const link = screen.getByRole('link', {name: 'Edit in protocol'});
    expect(link.getAttribute('href')).toContain('tab=protocol');
  });

  it('says when the protocol lists none', () => {
    renderSettings(config({exclusion_reasons: []}));
    expect(screen.getByText('The protocol lists no exclusion reasons')).toBeInTheDocument();
    expect(screen.queryByRole('list', {name: 'Exclusion reasons'})).toBeNull();
    expect(screen.getByRole('link', {name: 'Edit in protocol'})).toBeInTheDocument();
  });
});
