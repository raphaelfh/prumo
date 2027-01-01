/**
 * What the Analysis view's link asks of Configuration: open on the number
 * questions. It travels with the navigation, not in the address, so coming back
 * to Configuration later shows the whole form again.
 */
export const SHOW_NUMBERS = {showNumbers: true} as const;

export const asksForNumbers = (state: unknown): boolean =>
  typeof state === 'object' && state !== null && 'showNumbers' in state;
