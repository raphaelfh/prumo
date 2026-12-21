/**
 * TypeScript types for Articles
 *
 * Based on Supabase generated types for consistency
 * and type safety across the application.
 */

import type {Database} from '@/integrations/supabase/types';

/**
 * Base Article type from the database
 * Uses the generated Supabase type to guarantee type safety
 */
export type Article = Database['public']['Tables']['articles']['Row'];

// The list-projection type lives in services/articlesService.ts next to
// fetchProjectArticles, which is what HITLArticleTable consumes. The copy
// that used to sit here described a wider shape no query ever returned.

