/**
 * Supabase Client Configuration
 *
 * Config comes from `@/config/supabase-env`, which reads only `VITE_`-prefixed
 * vars (the sole prefix Vite exposes to the client bundle). The Supabase↔Vercel
 * integration's `SUPABASE_*` / `NEXT_PUBLIC_*` vars are not consumed here.
 * See docs/reference/deployment.md → "Vercel (frontend)".
 */
import {createClient} from '@supabase/supabase-js';
import {signedFetch} from '@/integrations/signedFetch';
import {t} from '@/lib/copy';
import type {Database} from './types';
import {
    IS_LOCAL_SUPABASE,
    isLocalSupabaseUrl,
    SUPABASE_PUBLISHABLE_KEY,
    SUPABASE_STORAGE_KEY,
    SUPABASE_URL,
} from '@/config/supabase-env';

// Without these settings createClient throws below, before React renders: say why
// here, or the page stays blank. Styled inline, since no stylesheet is sure to load.
if (!SUPABASE_URL || !SUPABASE_PUBLISHABLE_KEY) {
  const notice = document.createElement('p');
  notice.setAttribute('role', 'alert');
  notice.style.cssText = 'max-width:36rem;margin:20vh auto;padding:0 1.5rem;font:1.125rem/1.6 system-ui,sans-serif';
  notice.textContent = t('common', 'missingSettings');
  document.getElementById('root')?.replaceChildren(notice);
}

if (import.meta.env.DEV && IS_LOCAL_SUPABASE && SUPABASE_URL && !isLocalSupabaseUrl(SUPABASE_URL)) {
  console.warn(
    `[Supabase] SUPABASE_ENV=local but SUPABASE_URL is not local: ${SUPABASE_URL}`
  );
}

// Import the supabase client like this:
// import { supabase } from "@/integrations/supabase/client";

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    storage: localStorage,
    storageKey: SUPABASE_STORAGE_KEY || undefined,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
      // Clear invalid session automatically
    flowType: 'pkce',
  },
  global: {fetch: signedFetch},
});
