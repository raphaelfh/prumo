/**
 * The one `fetch` of both clients. A page belongs to one person from the first sign-in until it is loaded
 * again, and every tab of the browser shares one stored session: a request signed by anybody else is not
 * sent. It is what the page of one person still had to say, and the answer would be stored as the other's.
 */
import {parseJwt} from '@/lib/auth/jwt';
import {t} from '@/lib/copy';

let person: string | null = null;

/** `AuthContext` says whose page this is. */
export const signOnlyFor = (personId: string): void => {
  person = personId;
};

/** Who signed the request; null for none, and for the key of the app itself. */
function signerOf(headers: HeadersInit | undefined): string | null {
  const token = new Headers(headers).get('Authorization')?.replace(/^Bearer /, '');
  if (!token) return null;
  try {
    return parseJwt(token).payload.sub ?? null;
  } catch {
    return null;
  }
}

export const signedFetch: typeof fetch = async (input, init) => {
  const signer = signerOf(init?.headers);
  if (person !== null && signer !== null && signer !== person) throw new Error(t('common', 'errors_authRequired'));
  return fetch(input, init);
};
