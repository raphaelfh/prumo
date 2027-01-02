import {databaseId} from '@/lib/search/databaseId';
import {entryOf, type DatabaseQueries, type DatabaseQuery, type QueryTab} from '@/lib/protocol/databaseQueries';
import {DATABASE_QUERIES, sameValue} from '@/lib/protocol/fields';
import {PROTOCOL_RULES} from '@/lib/protocol/rules';

const alone = (name: string, entry: DatabaseQuery | undefined): DatabaseQueries => (entry ? {[name]: entry} : {});

/**
 * The tab "Go to field" opens for the queries by database: the first with an error or a difference from
 * what is stored, else the first with a query, else the first. Null without a database tab.
 */
export function queryTabToOpen(tabs: QueryTab[], queries: DatabaseQueries, stored: DatabaseQueries): string | null {
  const waits = ({id, entryKey}: QueryTab): boolean => {
    // A query taken out was stored under any spelling of its database.
    const name = entryKey ?? Object.keys(stored).find((key) => databaseId(key) === id);
    if (name === undefined) return false;
    const now = alone(name, entryOf(queries, name));
    return !sameValue(now, alone(name, entryOf(stored, name)), DATABASE_QUERIES) || !PROTOCOL_RULES[DATABASE_QUERIES].safeParse(now).success;
  };
  const found = tabs.find(waits) ?? tabs.find(({entryKey}) => entryKey !== null) ?? tabs[0];
  return found?.id ?? null;
}
