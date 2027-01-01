import {useProtocolRead} from '@/hooks/protocol/useProtocolDocument';

/**
 * The type of review somebody chose, to order what a setup screen offers.
 * `undefined` while it is read; `null` when nobody chose one or the read
 * failed: the screen then offers everything in the plain order.
 */
export function useReviewType(projectId: string): string | null | undefined {
  const {data, isError} = useProtocolRead(projectId);
  if (data === undefined) return isError ? null : undefined;
  return data.review_type_chosen ? (data.document.review_type ?? null) : null;
}
