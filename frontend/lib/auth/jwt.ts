/** What an access token says of itself. Read, not verified: the server does that. */
const decodeBase64Url = (value: string): string => {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  return atob(normalized + '='.repeat((4 - (normalized.length % 4)) % 4));
};

/** Throws when `token` is no JWT. */
export function parseJwt(token: string): {header: {alg?: string}; payload: {iss?: string; sub?: string}} {
  const [header, payload] = token.split('.');
  if (!header || !payload) throw new Error('Invalid JWT structure');
  return {header: JSON.parse(decodeBase64Url(header)), payload: JSON.parse(decodeBase64Url(payload))};
}
