import type {components} from '@/types/api/schema';

/**
 * The scopes the UI offers. `external` arrives with its own slice and is never
 * requested here.
 */
export type ListScope = Exclude<components['schemas']['ArticleScopeRead']['scope'], 'external'>;
