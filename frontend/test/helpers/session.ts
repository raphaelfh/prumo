/** An access token as the auth server writes one, for `personId`. */
const part = (value: object) => btoa(JSON.stringify(value)).replace(/=+$/, '');
export const tokenOf = (personId: string): string => [part({alg: 'HS256', typ: 'JWT'}), part({sub: personId}), 'signature'].join('.');
