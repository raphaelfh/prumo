import {logger} from './logger';
import {t} from '@/lib/copy';

// =================== TYPES ===================

export type ErrorResult<T> =
    | { ok: true; data: T }
    | { ok: false; error: Error };


// =================== NO CONNECTION ===================

/** The code of an error that says the request never got an answer: it may have arrived all the same. */
export const NO_CONNECTION = 'NETWORK_ERROR';

/** What browsers call a request without an answer. Supabase hands the words on, as its own error or as text. */
const NO_ANSWER = /failed to fetch|networkerror when attempting|load failed|network connection was lost|internet connection appears to be offline/i;

/** The request never got an answer. */
export function isNoConnection(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const {code, message} = error as {code?: unknown; message?: unknown};
  return code === NO_CONNECTION || (typeof message === 'string' && NO_ANSWER.test(message));
}

// =================== ERROR NORMALIZATION ===================

/**
 * Normalizes any error to an Error instance. A lost connection is always said in the same words, and the
 * browser's own stay in `cause`.
 */
export function normalizeError(error: unknown): Error {
  const code = (error as {code?: unknown} | null)?.code;
  if (code !== NO_CONNECTION && isNoConnection(error)) {
    return Object.assign(new Error(t('common', 'errors_connectionError'), {cause: error}), {code: NO_CONNECTION});
  }
  if (error instanceof Error) {
    return error;
  }
  if (typeof error === 'string') {
    return new Error(error);
  }
  if (error && typeof error === 'object' && 'message' in error) {
    return new Error(String((error as { message: unknown }).message));
  }
    return new Error(t('common', 'errors_unknownError'));
}

/** `what` failed and why, for a toast. Without a connection that is all there is to say. */
export const failureText = (what: string, error: Error): string =>
  isNoConnection(error) || !error.message ? error.message || what : `${what}: ${error.message}`;


// =================== ERROR HANDLING WRAPPER ===================



/**
 * Service-layer Result wrapper: runs an async operation and converts
 * the outcome to ErrorResult. No toast, no UI — logging only. Exported
 * service functions use this so they never throw across the boundary;
 * components decide presentation by branching on `ok`
 * (zero-bailouts spec, 2026-06-11). `expected` names the refusals that are
 * a normal outcome of the call: they come back like any error, unlogged.
 */
export async function toResult<T>(
  operation: () => Promise<T>,
  context: string,
  expected?: (error: Error) => boolean,
): Promise<ErrorResult<T>> {
  try {
    return { ok: true, data: await operation() };
  } catch (err) {
    const error = normalizeError(err);
    if (!expected?.(error)) logger.error(`❌ [${context}] Error:`, error);
    return { ok: false, error };
  }
}

// =================== SYNC ERROR HANDLING ===================


// =================== TOAST HELPERS ===================




// =================== API ERROR HANDLING ===================



