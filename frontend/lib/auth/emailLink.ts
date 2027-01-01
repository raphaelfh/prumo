/**
 * What the address says about the e-mail link that opened it. Supabase adds the
 * answer itself: an `error` (in the query, the hash or both) when the link was
 * refused, a `code` or a token when it was accepted. auth-js removes an accepted
 * answer once it has opened the session, so one that is still there opened none
 * here: most often the link was opened in another browser than the one that asked.
 */
export type EmailLinkAnswer = 'refused' | 'accepted';

export function emailLinkAnswer({search, hash}: {search: string; hash: string}): EmailLinkAnswer | null {
    const query = new URLSearchParams(search);
    const fragment = new URLSearchParams(hash.replace(/^#/, ''));
    const has = (name: string) => query.has(name) || fragment.has(name);
    if (has('error') || has('error_code')) return 'refused';
    return has('code') || has('access_token') ? 'accepted' : null;
}
