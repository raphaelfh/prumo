/** Both clients send only what the person of this page signed: the real ones, over a stand-in network. */
import {afterAll, beforeEach, expect, it, vi} from 'vitest';

import {SUPABASE_STORAGE_KEY} from '@/config/supabase-env';
import {apiClient} from '@/integrations/api/client';
import {signOnlyFor} from '@/integrations/signedFetch';
import {supabase} from '@/integrations/supabase/client';
import {t} from '@/lib/copy';
import {tokenOf} from '@/test/helpers/session';

const network = vi.fn<typeof fetch>();
const signers = () => network.mock.calls.map(([, init]) => new Headers(init?.headers).get('Authorization'));

/** What any tab of this browser stored last. */
const store = (id: string) =>
  localStorage.setItem(
    SUPABASE_STORAGE_KEY,
    JSON.stringify({
      access_token: tokenOf(id),
      refresh_token: 'r',
      token_type: 'bearer',
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      user: {id},
    }),
  );
const sends: [string, () => Promise<unknown>][] = [
  ['the API', () => apiClient('/api/v1/runs/r1/decisions', {method: 'POST', body: {}})],
  ['a table', async () => supabase.from('articles').update({title: 'T'}).eq('id', 'a1').throwOnError()],
  [
    'a file',
    async () => {
      const {error} = await supabase.storage.from('articles').upload('p1/a1/x.pdf', new Blob(['x']));
      if (error) throw error;
    },
  ],
];

beforeEach(() => {
  network.mockReset().mockImplementation(async () => Response.json({ok: true, data: null}));
  vi.stubGlobal('fetch', network);
  signOnlyFor('ann');
});
afterAll(() => vi.unstubAllGlobals());

it.each(sends)('%s gets what the person of this page signed', async (_to, send) => {
  store('ann');
  await send();
  expect(signers()).toEqual([`Bearer ${tokenOf('ann')}`]);
});

it.each(sends)('%s gets nothing signed by another person', async (_to, send) => {
  store('ben');
  await expect(send()).rejects.toThrow(t('common', 'errors_authRequired'));
  expect(network).not.toHaveBeenCalled();
});

it('somebody signs in with the key of the app, whoever this page belongs to', async () => {
  network.mockImplementation(async () => Response.json({error_code: 'invalid_credentials', msg: 'no'}, {status: 400}));
  await supabase.auth.signInWithPassword({email: 'ben@example.com', password: 'x'});
  expect(network).toHaveBeenCalledOnce();
});
