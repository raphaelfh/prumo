import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';

/** A person by name, also when they left; a person the record cannot name is unknown. */
export function personName({author_name: name, author_is_member: isMember}: {author_name: string | null; author_is_member: boolean}): string {
  if (!name) return t('protocol', 'authorUnknown');
  return isMember ? name : fillCopy(t('protocol', 'authorLeft'), {name});
}
