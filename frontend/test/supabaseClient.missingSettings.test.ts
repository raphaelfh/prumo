import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';

const KEYS = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_ANON_KEY'];

describe('a build without its Supabase settings', () => {
  beforeEach(() => {
    vi.resetModules();
    document.body.innerHTML = '<div id="root"></div>';
  });
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each([
    ['no address', ['VITE_SUPABASE_URL']],
    ['no key', ['VITE_SUPABASE_PUBLISHABLE_KEY', 'VITE_SUPABASE_ANON_KEY']],
    ['neither', KEYS],
  ])('names what to set instead of a blank page: %s', async (_case, missing) => {
    for (const key of missing) vi.stubEnv(key, '');

    await expect(import('@/integrations/supabase/client')).rejects.toThrow();

    const notice = document.querySelector('#root [role="alert"]');
    expect(notice?.textContent).toContain('VITE_SUPABASE_URL');
    expect(notice?.textContent).toContain('VITE_SUPABASE_PUBLISHABLE_KEY');
  });

  it('says nothing when they are set', async () => {
    vi.stubEnv('VITE_SUPABASE_URL', 'http://127.0.0.1:54321');
    vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'test-anon-key');

    await import('@/integrations/supabase/client');

    expect(document.getElementById('root')?.childElementCount).toBe(0);
  });
});
