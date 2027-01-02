import {sourceOfName} from '@/lib/search/sourceNames';

/** The one rule for "the same database": its source, and for a name prumo does not know the name itself, without case. */
export function databaseId(name: string): string {
  const {source, label} = sourceOfName(name);
  return label === null ? source : `other:${label.toLowerCase()}`;
}
