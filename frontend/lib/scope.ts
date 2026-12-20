import type {components} from '@/types/api/schema';

/** The scopes the UI offers: included reports, every article, externally selected reports. */
export type ListScope = components['schemas']['ArticleScopeRead']['scope'];

export const SCOPE_PARAM = 'scope';
const LIST_SCOPES: readonly ListScope[] = ['included', 'all', 'external'];

/** The scope a URL names, or null: an unknown value means "no choice made". */
export function parseScopeParam(raw: string | null): ListScope | null {
  return LIST_SCOPES.find((s) => s === raw) ?? null;
}

export function withScopeParam(path: string, scope: ListScope): string {
  return `${path}${path.includes('?') ? '&' : '?'}${SCOPE_PARAM}=${scope}`;
}
