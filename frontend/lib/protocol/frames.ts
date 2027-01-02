/** What the page draws for the saved review type. */
import type {ProtocolRead, SlotKey} from '@/lib/protocol/fields';

/** A type is stored and nobody chose it. */
export function isUnconfirmed(read: ProtocolRead): boolean {
  return !read.review_type_chosen && Boolean(read.document.review_type);
}

/** The elements that wait behind "More details" for the saved type. */
export function waitingSlots(read: ProtocolRead): readonly SlotKey[] {
  return read.more_slots;
}
