// frontend/services/authService.ts
/**
 * Auth service — IO for authentication state queries and mutations.
 *
 * Service-layer contract (zero-bailouts spec): exported functions never
 * throw across the boundary; they return ErrorResult<T>. try/catch and
 * throw are free here — module-level functions are not compiled by the
 * React Compiler.
 */
import type {AuthError} from '@supabase/supabase-js';

import {supabase} from '@/integrations/supabase/client';
import {toResult, type ErrorResult} from '@/lib/error-utils';

// ---------------------------------------------------------------------------
// Settings surfaces: session access token
// ---------------------------------------------------------------------------


// ---------------------------------------------------------------------------
// SecuritySection / ResetPassword: update password
// ---------------------------------------------------------------------------

/**
 * Update the authenticated user's password.
 *
 * NOTE: toast messages are handled by the caller.
 */
export function updateUserPassword(password: string): Promise<ErrorResult<void>> {
  return toResult(async () => {
    const {error} = await supabase.auth.updateUser({password});
    if (error) throw error;
  }, 'authService.updateUserPassword');
}

// ---------------------------------------------------------------------------
// Auth page: sign in / register / forgot-password
// ---------------------------------------------------------------------------

export interface SignInResult {
  /** True when supabase returned a session immediately (e-mail confirmation disabled). */
  sessionReady: boolean;
}

/**
 * Sign in with email + password.
 *
 * NOTE: error messages are mapped by the caller (authErrorMessage) before display.
 */
export function signInWithPassword(
  email: string,
  password: string,
): Promise<ErrorResult<void>> {
  return toResult(async () => {
    const {error} = await supabase.auth.signInWithPassword({email, password});
    if (error) throw error;
  }, 'authService.signInWithPassword');
}

/**
 * Register a new account with email + password.
 * Returns whether a session was created immediately (e-mail confirmation disabled).
 *
 * NOTE: error messages are mapped by the caller (authErrorMessage) before display.
 */
export function signUp(
  email: string,
  password: string,
  fullName: string,
  emailRedirectTo: string,
): Promise<ErrorResult<SignInResult>> {
  return toResult(async () => {
    const {data, error} = await supabase.auth.signUp({
      email,
      password,
      options: {data: {full_name: fullName}, emailRedirectTo},
    });
    if (error) throw error;
    return {sessionReady: !!data.session};
  }, 'authService.signUp');
}

/**
 * Supabase refuses a second e-mail to one address within a minute, and only an
 * address that has an account can be refused so: a caller who saw it would learn
 * that the account exists. An e-mail was just sent, so the answer is the same.
 */
function throwUnlessTooSoon(error: AuthError | null): void {
  if (error && error.code !== 'over_email_send_rate_limit') throw error;
}

/** Send a password-reset e-mail. Succeeds too when nobody has the address. */
export function resetPasswordForEmail(
  email: string,
  redirectTo: string,
): Promise<ErrorResult<void>> {
  return toResult(async () => {
    const {error} = await supabase.auth.resetPasswordForEmail(email, {redirectTo});
    throwUnlessTooSoon(error);
  }, 'authService.resetPasswordForEmail');
}

/** Send the sign-up confirmation again. Succeeds too when no account waits for one. */
export function resendConfirmation(
  email: string,
  emailRedirectTo: string,
): Promise<ErrorResult<void>> {
  return toResult(async () => {
    const {error} = await supabase.auth.resend({type: 'signup', email, options: {emailRedirectTo}});
    throwUnlessTooSoon(error);
  }, 'authService.resendConfirmation');
}
