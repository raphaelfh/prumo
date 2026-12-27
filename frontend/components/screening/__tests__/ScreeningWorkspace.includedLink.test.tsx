/** The "Open included reports" link sits in the full-text toolbar. */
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

import {RECORDS_URL, renderWorkspace} from './screeningWorkspace.fixtures';

describe('ScreeningWorkspace — open included reports', () => {
  it('offers the link in the toolbar', async () => {
    server.use(http.get(RECORDS_URL, () => new Promise(() => {})));
    renderWorkspace();
    expect(await screen.findByRole('link', {name: t('scope', 'openIncluded')})).toHaveAttribute(
      'href',
      '/projects/p1?tab=extraction&scope=included',
    );
  });
});
