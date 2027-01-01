import {AuthApiError, AuthRetryableFetchError} from '@supabase/supabase-js';
import {describe, expect, it} from 'vitest';

import {authErrorMessage} from '@/lib/auth/authError';
import {auth} from '@/lib/copy/auth';
import {common} from '@/lib/copy/common';

describe('authErrorMessage', () => {
  it.each([
    ['no network', new AuthRetryableFetchError('Failed to fetch', 0), common.errors_connectionError],
    ['a failing server', new AuthRetryableFetchError('HTTP 502', 502), common.errors_serverError],
    ['a known refusal', new AuthApiError('Invalid login credentials', 400, 'invalid_credentials'), auth.errorInvalidCredentials],
    ['a refusal with words of its own', new AuthApiError('Signups are closed', 422, 'signup_disabled'), 'Signups are closed'],
  ])('%s', (_case, error, sentence) => {
    expect(authErrorMessage(error, 'errorInvalidCredentials')).toBe(sentence);
  });
});
