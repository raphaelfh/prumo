import {isAuthRetryableFetchError} from '@supabase/supabase-js';

import {t, type auth} from '@/lib/copy';

// Supabase Auth error codes, not its sentences: those change between versions.
const MESSAGE_KEYS: Record<string, keyof typeof auth> = {
    invalid_credentials: 'errorInvalidCredentials',
    email_not_confirmed: 'errorEmailNotConfirmed',
    user_already_exists: 'errorAlreadyRegistered',
    weak_password: 'errorWeakPassword',
    same_password: 'errorSamePassword',
    over_request_rate_limit: 'errorRateLimited',
    over_email_send_rate_limit: 'errorRateLimited',
};

const codeOf = (error: Error): string => ('code' in error ? String(error.code) : '');

export const isEmailNotConfirmed = (error: Error): boolean => codeOf(error) === 'email_not_confirmed';

/** The sentence for a refused sign-in, sign-up, e-mail or password change. */
export function authErrorMessage(error: Error, fallback: keyof typeof auth): string {
    const key = MESSAGE_KEYS[codeOf(error)];
    if (key) return t('auth', key);
    // The library puts "Failed to fetch" or "HTTP 502" here; status 0: no answer came at all.
    if (isAuthRetryableFetchError(error)) return t('common', error.status === 0 ? 'errors_connectionError' : 'errors_serverError');
    return error.message || t('auth', fallback);
}
