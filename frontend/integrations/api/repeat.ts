/**
 * Requests that may be sent again when no answer came: the first one may have arrived all the same, and
 * the second finds what it did. `apiClient` itself never repeats one.
 */
import {apiClient, type ApiRequestOptions} from '@/integrations/api/client';
import {isNoConnection} from '@/lib/error-utils';

/** A connection that drops for a moment is back by then. */
const AGAIN_MS = 700;

/** For a request that changes nothing the second time. `onLost`: no answer came to the first. */
export async function sendRepeatable<T>(endpoint: string, options: ApiRequestOptions, onLost?: () => void): Promise<T> {
  try {
    return await apiClient<T>(endpoint, options);
  } catch (error) {
    if (!isNoConnection(error)) throw error;
    onLost?.();
    await new Promise((resolve) => setTimeout(resolve, AGAIN_MS));
    return apiClient<T>(endpoint, options);
  }
}

/** The creates that got no answer, each with the id it was sent with: the same one is asked for again. */
const unanswered = new Map<string, string>();

/** The id that a create without an answer was sent with: by it, what it made can be told from the rest. */
export const unansweredId = (same: object): string | undefined => unanswered.get(JSON.stringify(same));

/** What the create made was found: the next one alike is another thing. */
export function settleUnanswered(requestId: string): void {
  for (const [key, id] of unanswered) if (id === requestId) unanswered.delete(key);
}

/** Whether the server said no: then this try made nothing. */
const isRefusal = (error: unknown): boolean => {
  const {status} = (error ?? {}) as {status?: unknown};
  return typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
};

/**
 * Creates one thing, once: `send` gets the request's id, and a retry after a lost answer, by itself here or
 * by the person later, has the same one, also when the server said no in between. `same` is what the person
 * asked for, without what is derived from the list (a name made unique, a position), which may have moved since.
 */
export async function createOnce<T>(same: object, send: (requestId: string) => [string, object]): Promise<T> {
  const key = JSON.stringify(same);
  const requestId = unanswered.get(key) ?? crypto.randomUUID();
  let mayExist = unanswered.has(key);
  // Kept only between tries: two alike on their way at once are two things.
  unanswered.delete(key);
  const [endpoint, body] = send(requestId);
  try {
    return await sendRepeatable<T>(endpoint, {method: 'POST', body}, () => {
      mayExist = true;
    });
  } catch (error) {
    if (mayExist || !isRefusal(error)) unanswered.set(key, requestId);
    throw error;
  }
}
