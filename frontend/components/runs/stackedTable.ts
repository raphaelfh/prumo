/**
 * The compare tables on a narrow pane (a phone, or a form beside the article):
 * each question is a block, with every answer and action under it, so nothing
 * is off screen sideways. From 40rem they are tables again.
 *
 * A long word breaks, so it never pushes the last column out; a cell's least width keeps the short answers whole.
 *
 * A cell names its column itself through `data-label`: the head is hidden.
 */
export const STACKED = {
  pane: '@container/compare',
  table: 'block w-full border-collapse text-sm @[40rem]/compare:table',
  head: 'hidden @[40rem]/compare:table-header-group',
  body: 'block @[40rem]/compare:table-row-group',
  row: 'block border-b border-border/30 py-3 align-top @[40rem]/compare:table-row @[40rem]/compare:py-0',
  question:
    'block pb-1 text-left font-normal text-muted-foreground @[40rem]/compare:table-cell @[40rem]/compare:py-2 @[40rem]/compare:pr-4',
  cell: "block py-1.5 wrap-anywhere before:mb-0.5 before:block before:text-[11px] before:text-muted-foreground before:content-[attr(data-label)] @[40rem]/compare:table-cell @[40rem]/compare:min-w-28 @[40rem]/compare:px-3 @[40rem]/compare:py-2 @[40rem]/compare:before:hidden",
} as const;
