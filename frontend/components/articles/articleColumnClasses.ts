/**
 * The width each Articles table column shows from. The header and the rows both
 * read it; a column with no entry always shows.
 */
import {ARTICLES_DATA_COLUMN_DEFS} from "@/lib/articlesListDisplay";

const FROM_MD = 'hidden md:table-cell';
const FROM_LG = 'hidden lg:table-cell';

export const ARTICLE_COLUMN_CLASS: Readonly<Record<string, string>> = {
    source: FROM_MD,
    authors: FROM_MD,
    journal: FROM_LG,
    year: FROM_MD,
    screening: FROM_MD,
    keywords: FROM_LG,
    doi: FROM_LG,
    abstract: FROM_LG,
    ...Object.fromEntries(ARTICLES_DATA_COLUMN_DEFS.map(({id}) => [id, FROM_LG])),
};
