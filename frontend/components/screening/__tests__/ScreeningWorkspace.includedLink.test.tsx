/** The "Open included reports" link sits in the toolbar of both screening phases. */
import {screen} from '@testing-library/react';
import {http} from 'msw';
import {describe, expect, it, vi} from 'vitest';

vi.mock('@/integrations/supabase/client', () => ({
  supabase: {auth: {getSession: async () => ({data: {session: {access_token: 'test-token'}}})}},
}));
vi.mock('@/services/articleScopeService', async () =>
  (await import('@/test/helpers/scopeMocks')).scopeServiceMock(['a1'], 'configured'),
);

import {t} from '@/lib/copy';
import {server} from '@/test/mocks/server';

import {config, RECORDS_URL, renderWorkspace} from './screeningWorkspace.fixtures';

describe('ScreeningWorkspace — open included reports', () => {
  it.each([
    ['title/abstract', 'title_abstract' as const, '/projects/p1?tab=screening'],
    ['full text', 'full_text' as const, '/projects/p1?tab=screening&screeningTab=full_text'],
  ])('offers the link in the %s toolbar', async (_name, phase, path) => {
    server.use(http.get(RECORDS_URL, () => new Promise(() => {})));
    renderWorkspace({cfg: config({full_text_enrolled: 4}), phase, path});
    expect(await screen.findByRole('link', {name: t('scope', 'openIncluded')})).toHaveAttribute(
      'href',
      '/projects/p1?tab=extraction&scope=included',
    );
  });
});
