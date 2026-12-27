/** What leaving the protocol page would lose, and what it asks: one rule for the text of the page and the strategy. */

export interface Unsaved {
  /** Edits of the protocol: only Save sends them. */
  protocol: boolean;
  strategy: boolean;
  /** The unsaved strategy is sent as the page goes. */
  strategySentOnLeave: boolean;
  /** A box of the strategy holds a text that cannot be saved yet. */
  halfTyped: boolean;
}

/**
 * `to`: inside the protocol page, elsewhere in the app, or out of it (sign-out, closing the tab).
 * Another view of the page keeps everything. Elsewhere asks for what would be lost; out of the app
 * nothing more is sent, so any unsaved work asks. *Leave without saving* drops a strategy only when
 * leaving would not send it.
 */
export function leaveDecision(
  {protocol, strategy, strategySentOnLeave, halfTyped}: Unsaved,
  to: 'inside' | 'elsewhere' | 'out',
): {asks: boolean; dropsStrategy: boolean} {
  if (to === 'inside') return {asks: false, dropsStrategy: false};
  const lostStrategy = strategy && !strategySentOnLeave;
  return {asks: protocol || halfTyped || (to === 'out' ? strategy : lostStrategy), dropsStrategy: lostStrategy};
}
