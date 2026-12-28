/**
 * The ONE look of a tab, section switcher or view switch: a PILL. No border, no
 * underline, no container box.
 *
 *   rest    muted text on nothing
 *   hover   faint fill (foreground at 6%)
 *   active  stronger fill (foreground at 10%), foreground text
 *
 * Active is read from whichever signal the host emits (`data-state=active|on`
 * from Radix, `aria-selected`, `aria-pressed`, `aria-current=page`, `data-active=true`), so one
 * string serves Tabs, ToggleGroup and the hand-rolled tablists. The weight is
 * `font-medium` in EVERY state: a weight change on selection would shift the
 * row. The focus ring is a ring, the selection a fill: they never share a
 * vocabulary (frontend-ux § 4.6). In forced colours the active one takes the system's highlight, and all
 * inside it the ink of the highlight. Painted 28px (36px on touch) inside the 44px
 * target (`COARSE_HIT`).
 */
import {COARSE_HIT} from "./touch";

export const PILL = [
  "relative inline-flex h-7 shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[13px] font-medium text-muted-foreground transition-colors duration-75",
  "[&:not([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])]:hover:bg-foreground/[0.06] hover:text-foreground",
  "[&:is([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])]:bg-foreground/10 [&:is([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])]:text-foreground",
  // Forced colours drop every fill but a system one.
  "forced-colors:[&:is([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])]:bg-[Highlight] forced-colors:[&:is([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])]:text-[HighlightText] forced-colors:[&:is([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])]:forced-color-adjust-none",
  // What is inside inherits that it is not adjusted: its own colour, as of an icon, and its own fill, as of a
  // badge, must give way too.
  "forced-colors:[&:is([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])_*]:text-[HighlightText]! forced-colors:[&:is([data-state=active],[data-state=on],[aria-selected=true],[aria-pressed=true],[aria-current=page],[data-active=true])_*]:bg-transparent!",
  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
  "[@media(pointer:coarse)]:h-9 [@media(pointer:coarse)]:px-3.5 [@media(pointer:coarse)]:text-sm",
  COARSE_HIT,
].join(" ");
