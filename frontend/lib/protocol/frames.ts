/** What the page draws for the saved review type. */
import type {ProtocolRead, SlotKey} from '@/lib/protocol/fields';

/** An API without the queries by database refuses them: no tab is drawn, so none is ever sent. */
export function announcesQueries(read: ProtocolRead): boolean {
  const metadata: {database_queries?: unknown} | undefined = read.document.protocol_metadata;
  return metadata?.database_queries !== undefined;
}

/** A type is stored and nobody chose it. */
export function isUnconfirmed(read: ProtocolRead): boolean {
  return !read.review_type_chosen && Boolean(read.document.review_type);
}

/** The elements that wait behind "More details" for the saved type. */
export function waitingSlots(read: ProtocolRead): readonly SlotKey[] {
  return read.more_slots;
}
