import {databaseId} from '@/lib/search/databaseId';
import {entryOf, type DatabaseQueries, type DatabaseQuery, type QueryTab} from '@/lib/protocol/databaseQueries';
import {DATABASE_QUERIES, sameValue} from '@/lib/protocol/fields';
import {PROTOCOL_RULES} from '@/lib/protocol/rules';

const alone = (name: string, entry: DatabaseQuery | undefined): DatabaseQueries => (entry ? {[name]: entry} : {});

/** What is wrong with the query of one tab; a limit of all of them together is of none. */
export function queryError({entryKey}: QueryTab, queries: DatabaseQueries): string | undefined {
  const entry = entryKey === null ? undefined : entryOf(queries, entryKey);
  if (entryKey === null || !entry) return undefined;
  return PROTOCOL_RULES[DATABASE_QUERIES].safeParse({[entryKey]: entry}).error?.issues[0].message;
}

/**
 * The tab "Go to field" opens for the queries by database: the first with an error, else the first that
 * differs from what is stored, else the first with a query, else the first. Null without a database tab.
 */
export function queryTabToOpen(tabs: QueryTab[], queries: DatabaseQueries, stored: DatabaseQueries): string | null {
  const differs = ({id, entryKey}: QueryTab): boolean => {
    // A query taken out was stored under any spelling of its database.
    const name = entryKey ?? Object.keys(stored).find((key) => databaseId(key) === id);
    if (name === undefined) return false;
    return !sameValue(alone(name, entryOf(queries, name)), alone(name, entryOf(stored, name)), DATABASE_QUERIES);
  };
  const found = tabs.find((tab) => queryError(tab, queries) !== undefined) ?? tabs.find(differs) ?? tabs.find(({entryKey}) => entryKey !== null) ?? tabs[0];
  return found?.id ?? null;
}
