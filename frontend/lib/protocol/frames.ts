/** What the protocol page offers only when the read announces it (see the plan's table of announcements). */
import type {ProtocolRead, SlotKey} from '@/lib/protocol/fields';

/** The previous API sends neither key, although the generated type says it does. */
type Announced = Partial<Pick<ProtocolRead, 'review_type_chosen' | 'more_slots'>>;

export function announcesFrames(read: ProtocolRead): boolean {
  return (read as Announced).review_type_chosen !== undefined;
}

/** The previous API's document has no such key, although the generated type says it does. */
export function announcesTexts(read: ProtocolRead): boolean {
  const metadata: {planned_ai_use?: string} | undefined = read.document.protocol_metadata;
  return metadata?.planned_ai_use !== undefined;
}

/** An API without the queries by database refuses them: no tab is drawn, so none is ever sent. */
export function announcesQueries(read: ProtocolRead): boolean {
  const metadata: {database_queries?: unknown} | undefined = read.document.protocol_metadata;
  return metadata?.database_queries !== undefined;
}

/** "Scoping review" is offered only to an API that knows it. */
export function offersType(read: ProtocolRead, type: string): boolean {
  return type !== 'scoping' || announcesFrames(read);
}

/** A type is stored and nobody chose it. */
export function isUnconfirmed(read: ProtocolRead): boolean {
  return (read as Announced).review_type_chosen === false && Boolean(read.document.review_type);
}

/** The elements that wait behind "More details" for the saved type; the previous API names none. */
export function waitingSlots(read: ProtocolRead): readonly SlotKey[] {
  return (read as Announced).more_slots ?? [];
}
