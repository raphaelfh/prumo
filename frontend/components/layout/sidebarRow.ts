/**
 * Shared look of a sidebar ROW (nav item, project switcher, drawer item): a row
 * is a list item, not a standard Button, so it does not go through the button
 * scale. It keeps the focus ring and, on touch, the 44px height.
 */
export const ROW_BASE =
  "inline-flex items-center rounded-md text-sm font-medium whitespace-nowrap outline-hidden ring-offset-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:min-h-11";
