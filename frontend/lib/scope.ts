import type {components} from '@/types/api/schema';

/**
 * The scopes the UI offers. `external` arrives with its own slice and is never
 * requested here.
 */
export type ListScope = Exclude<components['schemas']['ArticleScopeRead']['scope'], 'external'>;

export const SCOPE_PARAM = 'scope';
const LIST_SCOPES: readonly ListScope[] = ['included', 'all'];

/** The scope a URL names, or null: an unknown value (including `external`) means "no choice made". */
export function parseScopeParam(raw: string | null): ListScope | null {
  return LIST_SCOPES.find((s) => s === raw) ?? null;
}

export function withScopeParam(path: string, scope: ListScope): string {
  return `${path}${path.includes('?') ? '&' : '?'}${SCOPE_PARAM}=${scope}`;
}
