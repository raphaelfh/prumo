---
name: frontend-ux
description: "Use when deciding how a prumo screen should look and feel: layout, density, header and sidebar, buttons, hover and selection states, empty and loading states, overlays, responsive behavior. prumo's Plane/Linear visual language; read it before `ui-styling`, which wires the classes."
---

# Frontend UX & UI Design System (Plane/Linear/WorkOS Style)

> **Precedence.** On core product UI this skill is authoritative: reproduce the
> existing Plane/Linear language, never a new one. The `frontend-design` plugin
> optimizes for distinctive novelty, which fights a fixed benchmark; keep it for
> greenfield and marketing surfaces. When they conflict on a core screen,
> `frontend-ux` wins.
>
> **Verify with your eyes, not the diff**: close the loop with `design-review`.

## 1. UX Philosophy: The "Invisible UI"

| Principle               | Description                                    | Implementation                                                             |
|-------------------------|------------------------------------------------|----------------------------------------------------------------------------|
| **Velocity**            | The UI should never lag or feel heavy.         | Use `backdrop-blur`, instant hover states, and optimized SVGs.             |
| **Information Density** | Professionals prefer seeing more data at once. | `text-[13px]` for body, `py-1` or `py-2` for rows.                         |
| **Visual Hierarchy**    | Contrast is used to guide, not to decorate.    | `text-foreground` for titles, `text-muted-foreground` for everything else. |
| **Contextual Actions**  | Actions appear only when needed.               | `group-hover` for row actions, subtle dropdowns.                           |
| **Breadcrumb First**    | Navigation > Page Titles.                      | Use breadcrumbs to show location instead of huge 24px titles.              |

## 2. Header & Menu Architecture

### The "Command" Header

Headers should be thin (h-12 / 48px) and serve as a navigation anchor, not just a title holder.

- **Background:** `bg-background/80` with `backdrop-blur-md`.
- **Border:** `border-b border-border/40`.
- **Typography:** `text-[13px] font-medium`.
- **Place:** in the content column, beside the sidebar, which has the window's
  full height. One header per page, 48px with its border.
- **Order, from the left:** breadcrumb, the section's views, then at the right
  edge the page's actions, the bell and the panel toggle. The views start at a
  fixed place, whatever the names, the active view or the panel (`Topbar`,
  `VIEWS_START`).

### The "Professional" Sidebar

Sidebars should feel integrated into the window, not like a separate drawer.

- **Background:** `bg-sidebar` — the `--sidebar-*` tokens flip per theme. Do
  **not** hardcode `bg-[#fafafa]`/`bg-[#0c0c0c]`.
- **Active State:** A subtle `bg-muted` or `bg-primary/5`, never a heavy highlight.
- **Icons:** Always `h-4 w-4` with `strokeWidth={1.5}`.
- **Collapse is binary:** fully visible or fully hidden (width 0, no icon rail,
  no border, no hover-peek). ⌘B or its toggle opens and closes it. The toggle
  is one button that `AppShell` pins at the window's corner: it never moves.

## 3. Component Specifications

### Menus & Dropdowns (The Plane Style)

- **Shadows:** Use very soft, large shadows: `shadow-[0_8px_30px_rgb(0,0,0,0.04)]`.
- **Borders:** `border-border/50`.
- **Padding:** `p-1` for the container, `px-2 py-1.5` for items.
- **Corner Radius:** `rounded-md` (6px: `--radius` is 8px, `rounded-lg` = 8px, `rounded-md` = 6px, `rounded-sm` = 4px). Fields are `rounded-lg`; see § 9.

### Dark theme ramp

One cool ramp (hue 213-220), stepped by lightness; never a hex in a component.

| Level | Token | HSL | Role |
|---|---|---|---|
| Recessed | `--sidebar-background` | 220 45% 3.5% | Sidebars, step rails |
| Page | `--background` | 215 26% 7% | App canvas |
| Card | `--card` | 215 25% 9% | Cards on the canvas |
| Raised | `--popover` | 215 22% 11.5% | Menus, popovers, dialogs: one step lighter than the page |
| Fill | `--muted`/`--secondary`/`--accent` | 217 19% 15% | Hover and active fills |
| Hairline | `--border` | 216 14% 21% | Dividers, visible on page, card and popover |

`--input` keeps >= 3:1 on every surface a field sits on. The steps and contrast
are pinned in `frontend/test/tokens.contrast.test.ts`. Intentionally white:
the PDF page, exported figures (PRISMA, traffic-light plot).

### Buttons

**Never write height, text size, padding, radius or fill into a `<Button>`'s
`className`.** The scale owns them (`scripts/fitness/check_button_scale.py`
fails the build, baseline zero; it parses the tag, so `cn(...)` and an
`onClick={() => …}` before `className` do not hide one). Colour, layout
(`w-full`, `justify-start`, `shrink-0`) and weight may be passed.

**Painted size and touch target are separate.** A coarse pointer never paints a
bigger button; it grows an invisible hit box (`ui/touch.ts`, an `after:` box,
44px tall, `min-w-11`). Never write `[@media(pointer:coarse)]:h-11` on a text button.

| Size | Desktop | Coarse (painted / target) | Use |
|---|---|---|---|
| `sm` | h-7, 13px | h-9, px-3.5, text-sm / 44 | **Default**: toolbars, footers, row actions |
| `xs` | h-6, 12px | h-8, px-3, 13px / 44 | Nested density: popovers, inline chips |
| `default` | h-10 | h-10 / 44 | CTAs only: empty states, auth |
| `icon` | 28 square | 36 square / 44 | Icon-only chrome |
| `icon-xs` | 24 square | 36 square / 44 | Icon-only nested |

One radius for every button: `rounded-lg` (8px). Stacked buttons keep a gap of
at least 8px so their 44px boxes do not overlap. A `<Button>` is `relative`:
do not pass `absolute`/`fixed`/`sticky` or your own `after:` to it.

| Variant | Use |
|---|---|
| `default` / `destructive` | The one filled primary of a screen or footer: only the step that moves the work forward. Hover `primary-hover`, pressed darker. |
| `outline` | Cancel or secondary beside the primary. |
| `ghost` | Every chrome and row action. Nothing at rest; hover a faint `foreground/6` fill, pressed/open (`aria-pressed`, `aria-expanded`, `data-state=open|on`) `foreground/10`. |

A filled variant has a transparent border: forced colours drop the fill and show the border.

`aria-disabled=true` dims like `disabled`. Dialog footers: outline cancel, then
exactly one filled primary, same order and size everywhere.

**Icon buttons.** Bare icon at rest (no border, no ring). Hover is a faint
rounded-lg square, pressed/open a stronger one. One icon size and stroke in a
toolbar (`h-4 w-4`, `strokeWidth={1.5}`). The square is 28px on desktop, 36px on
coarse, inside the 44px target. Use `IconButton` (label = name and tooltip).

**Tabs and view switchers are pills** (`ui/pill.ts`, one shared style for `Tabs`,
`ToggleGroup`, `SectionViewSwitcher`, `SectionLayout`'s phone strip, Dashboard and
screening status tabs): `rounded-full`, no border, no underline, no box around
the list. Inactive = muted text on nothing; hover = faint fill; active = stronger
fill, foreground text. Same weight in every state, so selecting never shifts the
row. The phone strip is text only; icons return in the desktop rail. Selection is
a fill, focus is a ring: keep them distinct (§ 4.6). In forced colours the active one
takes the system's `Highlight`, and all inside it `HighlightText` on no fill of its own: an icon or a badge there needs no class for it.

**Tooltip**: small, `rounded-lg`, popover surface with a hairline border, never
shown on a coarse pointer.

## 4. Interaction Patterns

1. **The "Silent" Hover:** List items should change background color instantly (`duration-0` or `duration-75`).
2. **Skeleton Strategy:** Skeletons must match the exact line-height and width of the expected text to prevent layout
   shift.
3. **Status Dots:** Small (6px), glowing for "Active", muted for "Draft".
4. **Buttons explain themselves on hover.** An icon-only control is always
   `IconButton` (`components/patterns/IconButton.tsx`): `label` is required
   and becomes both the accessible name and the tooltip, `shortcut` adds a
   kbd chip only for a key the screen really binds. A text button gets a
   tooltip only when it says something the label does not. Tooltip copy is
   one fragment, sentence case, verb first, no period ("Add author").
   Timing is global (400 ms, peers instant) — never mount a
   `TooltipProvider`. `check_ui_primitives.py` gates both.
5. **Selected = the accepted-suggestion treatment.** A control representing a
   recorded choice (accepted suggestion, active disposition, selected version)
   shows the success ring (`ring-1 ring-success bg-success/10 text-success`,
   usually with a small `Check`) — never just a shade — plus, where the input
   itself looks blank, an explicit "recorded" hint so the state is unambiguous.
   **Screening answers are the exception:** Exclude, Maybe and Include show the
   recorded state in their own hue (`answer-*` tokens), with a 16% tint and a
   2px border. Icon (`components/screening/title/AnswerMark`: X, ?, check) and
   fixed place say it too, the word stays `text-foreground`, and rows are never
   tinted.
6. **Selection is not focus — they never share a vocabulary.** Focus owns the
   outline (`outline-2 outline-ring`); selection owns a tint plus a weight or
   color shift (`bg-muted/60` on the row, `font-medium text-foreground` on its
   label). Paint both on the same element and a row that is selected *and*
   focused draws two concentric 2px rules — a stray box floating over the row —
   while a merely selected row lies about having focus. (Shipped once on the
   template-config grid: `TemplateGridFieldRow` re-used `gridCellFocus`'s
   `CELL_RING` for its selected state.) The success-ring treatment in the
   previous bullet is for a *recorded choice*, which is a different thing again
   from "the row you are pointing at".
7. **The arrow is the cursor.** Buttons, tabs, menu items, rows and labels
   keep the arrow; only an `a[href]` shows the hand; disabled shows
   `not-allowed`. The rule lives in `index.css` `@layer base` — never write
   `cursor-pointer`, `cursor-default` or `cursor-not-allowed` on an element
   (`check_ui_primitives.py`). The hover fill is the click affordance, so a
   clickable row must have one.
8. **A drag has a menu that does the same.** Every drag has an always-visible
   control that does the same move by keyboard and touch (the board's
   **Move to…**; the grip is hidden on a coarse pointer and is no tab stop).
   What a drop may not change is not a parameter of the move: a criterion's drop
   takes a column, never Include or Exclude, so no gesture can flip it.

**The protocol start box with questions** (`components/protocol/AskedQuestions.tsx`).
When a draft ends with questions, they take the place of the box and its hint: the
idea as sent, one card per question with **Draft from this question**, then
**Draft from my own words**, **Change my idea** and **Fill it in myself**. Once the
document is open, one line says the questions are waiting and opens them in place
(`ProtocolNotices`). One idea stands in one place: it is not also offered as a kept
text. A card's texts are the model's: plain text, no score, and no link but the
search for existing reviews.

**A panel under a field** (`components/protocol/TryAnother.tsx`): a quiet-underline
link below the field opens it in the page's flow, never as a popup, and **Close**
returns focus to the link. **The kept list** (`components/protocol/DraftOutcome.tsx`)
is one sentence, then the field names as links with the quiet underline (`QUIET_LINK`).

## 5. Responsive Behaviour

The density-first language has to hold from a wide desktop down to a phone.
**Every screen is designed for at least two widths — never assume desktop.**

| Width                | What the layout does                                                                                              |
|----------------------|-------------------------------------------------------------------------------------------------------------------|
| Wide (≥`lg` 1024)    | Full layout: sidebar visible, side-by-side comparison (`lg:grid-cols-2`), all header chips with labels.           |
| Mid (`sm`–`lg`)      | Sidebar may collapse (fully hidden); two-up panels stack; low-priority header chips start dropping their labels. |
| Narrow (<`sm` 640)   | Sidebar becomes a `Sheet` drawer (`MobileSidebar`); dense tables become **card lists** (`useIsNarrow`); row actions move into an always-visible kebab. |

Principles:

- **Degrade, don't overflow.** Long strings ellipsize (`min-w-0 truncate`),
  chrome tightens its gaps, low-priority chips drop their labels — content never
  paints outside its track or forces a horizontal scrollbar. The run/extraction
  headers do this with **container queries** (they react to their *own* width, so
  they reflow even when the viewport has not crossed a breakpoint).
- **Keep density at every width.** Narrow ≠ bigger. The `h-12` header,
  `text-[13px]` body, and row height survive the shrink; you trade columns and
  labels for space, never font size.
- **Touch needs a fallback.** Hover-only affordances (`group-hover` reveal) are
  invisible on touch — at narrow widths the row is tappable and the kebab is
  always shown.
- **Tables → cards below `sm`.** Do not crush a dense table to unreadable; switch
  to the card-list layout via `useIsNarrow` (`frontend/hooks/use-mobile.tsx`).

The breakpoint scale is Tailwind's default (`sm` 640, `md` 768, `lg` 1024,
`xl` 1280, `2xl` 1536). Wiring mechanics — breakpoint prefixes, container queries,
the `useIsMobile`/`useIsNarrow` hooks, the priority-track header — live in
`ui-styling` (§ *Responsive mechanics*).

## 6. The Edge Budget (space belongs to content)

A dense tool earns its keep by showing more of the user's data, not more of
its own frame. Everything between the viewport edge and the first row of
content is chrome, and chrome is on a budget. Reclaiming the outer margin is
the cheapest density win available — it costs no legibility, because nothing
was there.

| Boundary                              | Budget                          | Why                                                                                                                       |
|---------------------------------------|---------------------------------|---------------------------------------------------------------------------------------------------------------------------|
| Page gutter (viewport → workspace)    | `p-2`, owned by the view         | The Articles list's 8px inset. A tab never inherits a padded wrapper from `ProjectView`; each view sets its own single inset. |
| Panel / card padding                  | `p-2`–`p-3` dense, `p-4` prose  | The component owns its own inset; the parent owns the gap between components.                                              |
| Between siblings                      | `gap-3` (12px)                  | Below ~12px adjacent regions start to visually merge and the reader misreads where one ends.                               |
| Compact row (rail, menu, list item)   | `px-2 py-1`, `space-y-0.5`      | 4px vertical / 8–12px horizontal is the compact tier's floor. Tighter and the rows stop being separable at a glance.       |
| Row height in a data grid             | 30–32px                         | Already the grid's contract; the edge budget must not be paid for by squeezing rows.                                        |

Three rules follow, and they are the ones that actually get broken:

1. **One hairline per boundary, drawn by its owner.** "Hairline" means a divider (`--border`) between regions; a field's own boundary (`--input`, § 9) is not one and is never removed to save a line. Two adjacent regions must
   never each draw the same separator, and a card dropped inside an
   already-bordered pane must not draw a second frame around itself. Most
   regions need only a background, one hairline, and intentional spacing —
   *not* a card. Nested cards are the single most common source of the "why is
   there a 2px gutter of nothing here" look.
   One screen is made of blocks by the owner's ruling (2026-12-29): Planning >
   Search with a strategy, on a quiet ground, never one block inside another.
   Do not copy it to other screens without a new ruling.
2. **Do not double padding.** A padded child inside a padded parent adds its
   inset to the parent's. Decide which one owns the space and zero the other.
3. **A resizable pane needs three limits, not one.** Its own `min` and `max`,
   **plus a floor under the pane it steals from** — measured live from that
   element, because a percentage floor drifts with the window (10% is 180px on
   an 1800px card and 90px on a 900px one, which is exactly the
   collapse-to-unusable it was meant to prevent). Growing stops at the floor;
   shrinking never does, so a window narrowed past it is never a trap. Ship the
   keyboard path with the drag (`role="separator"`, `aria-valuenow/min/max`,
   arrows to nudge, `Home`/`End` to the edges), let the divider BE the boundary
   hairline, and draw its hover/focus state as a pseudo-element — a focus ring
   around a 1px box renders as a slab, and widening the box shifts both panes
   every time focus lands. Reference: `template-config/PaneResizer.tsx`.
4. **Reclaimed outer space is spent inside, not banked.** Tightening a gutter is
   only a win if what it reveals is still readable: the same pass that cut this
   surface's page gutter to the Articles `p-2` inset spent part of it widening the outline
   rail and loosening its rows from 1px gaps to 2px with 4/8px padding. Density
   is *more content legibly*, never *the same content, closer together*.

**Verify by measuring, not by reading the diff.** Getting a gutter wrong is
invisible in a class string. Run the browser loop from `design-review`, and for
a density change measure before and after in the same browser session: a font
census over elements with their own text node, and a target census flagging
anything under 24×24.

## 7. Implementation Checklist

- [ ] Header height is exactly `h-12`.
- [ ] Main UI font size is `text-[13px]`.
- [ ] Dividers between regions use `border-border/40` (hairlines); fields keep their `border-input` boundary (§ 9).
- [ ] Icons are `h-4 w-4` and consistent (14px inside `xs` / `icon-xs`, which
      set their own `[&_svg]:size-3.5`).
- [ ] Buttons use a named size — no `h-<n>` in a Button `className`.
- [ ] Hover states on lists use `hover:bg-muted/50`.
- [ ] Breadcrumbs are used for navigation context.
- [ ] Shadows are soft and minimal.
- [ ] Checked at a narrow width too — degrades cleanly, no overflow, touch
      actions reachable (responsive is part of "done", not a later pass).
- [ ] Edge budget respected: page gutter ≤ 24px, one hairline per boundary,
      no card inside a bordered pane, no doubled padding (§6).
- [ ] Any resizable pane clamps min, max AND the floor of what it steals
      from, and its divider is keyboard-operable (§6.3).
- [ ] Selection and focus use different vocabularies — no element paints both
      an `outline-ring` and a selected state (§4.6).
- [ ] Icon-only controls are `IconButton` with a real `label`; shortcuts only where bound.
- [ ] No `TooltipProvider` outside `App.tsx`; no `cursor-pointer`, `cursor-default` or
      `cursor-not-allowed` except in a `peer-*`/`group-*` relation — other cursor
      utilities (`cursor-help`, `cursor-grab`, `col-resize`, `grabbing`) remain legitimate.
- [ ] Phone check passed: one column, 44px coarse targets, no horizontal scroll at 360/390/430 (§ 10).
- [ ] Fields follow § 9 (resting border, placeholder, focus ring, growing text area, left labels, no clipped header action).
- [ ] Configuration lives in a view; a popup is a confirm, a short form or a sheet (§ 8).
- [ ] Overlays use a `size` and header/body/footer — no size or padding class on the content.

**Reading pages** (Settings → About only): because it is read, not operated, it takes one column up to 640px, headings at 24px and 18px, 14px text (16px citation), bordered boxes and a `default`-size primary (`READING_PAGES` in `check_ui_primitives.py`).

## 8. Overlays (popups, confirmations, sheets)

**Prefer a view.** Anything with tabs, sections, a list, or its own save and
cancel lifecycle is a route, not a popup. A popup is right only when:

| Surface | When |
|---|---|
| `AlertDialog` | A decision blocks the page: confirm, discard, delete. |
| `Dialog` | A short, one-step form or a transient picker. |
| `Sheet` | Publishing review (diff), the phone menu, batch details; and the inspector and history sheets until they become views. |

**Persistent context beside a page is a view of the right panel** (`components/layout/SidePanel`
with `useSidePanel`), not a new `Sheet` and not a second split: one panel per page, a portal into
`AppShell`, so the page keeps its state. A page has a split shell or `SidePanel`, never both (same
shortcut). Rules: `docs/superpowers/design-system/sidebar-and-panels.md` § 10.

**One frame, three sizes — never a width, height or padding class on the content**
(`check_ui_primitives.py` gates it):

| `size` | Width | Height | Use |
|---|---|---|---|
| `sm` | 400px | content, ≤85dvh | confirmations (the `AlertDialog` default), one field |
| `md` | 560px | content, ≤85dvh | forms (the `Dialog` default) |
| `lg` | 800px | content, ≤85dvh | lists, pickers, imports — a loading body reserves `min-h-[50dvh]` so the frame does not jump |
| Sheet `default` / `narrow` | 420px / 320px | full height | context / navigation rails and inspectors |

- Compose `DialogHeader` → `DialogBody` → `DialogFooter`. The content has no
  padding; the body is the only scroll region. A `<form>` around them is
  `className="contents"`.
- Footer: Cancel (`outline`, `sm`) immediately left of the primary
  (`default` or `destructive`, `sm`), right-aligned; a tertiary action sits
  far left (`sm:justify-between`). A destructive `AlertDialogAction` takes
  `variant="destructive"`; Radix focuses Cancel, so Enter never destroys. Exception, also
  to the footer line in § 3: a dialog whose actions are different ways on (New project) has no Cancel;
  X, Escape and a click outside close it.
- Motion is 150/100 ms (sheets 200/150), fade plus a 2% scale, off under
  `prefers-reduced-motion`. Below `sm` every dialog is a bottom sheet.
- Surface: hairline `border-border/40`; light mode a soft two-layer shadow
  (`shadow-elev-overlay`), dark mode no shadow and one surface step up
  (`bg-popover`). Backdrop `bg-black/60`.

## 9. Forms and fields

Principles, not a look to copy: an input must say that it is an input before
anyone touches it, must never clip what it holds, and must never lose focus
without saying so. Each rule is checkable; the gates are named.

1. **Affordance at rest.** Every editable control (`Input`, `Textarea`,
   `SelectTrigger`, `TagInput`, search boxes) has a 1px `border-input` boundary
   on `bg-background` and a visible placeholder. There is no borderless
   variant: `border-0|none|transparent` and `variant="quiet"` on a field fail
   `check_ui_primitives.py` (`field-affordance`).
2. **Boundary is not a hairline.** `--border` is the divider between regions;
   `--input` is the field boundary and measures >= 3:1 against `--background`,
   `--card` and `--muted` in both themes. Never reuse one for the other.
   Gate: `frontend/test/tokens.contrast.test.ts`.
3. **Radius 8px.** Fields are `rounded-lg`. In this theme `rounded-md` is 6px.
4. **States.** Hover: border one step stronger (`hover:border-muted-foreground`).
   Focus: the 2px `focus-visible` ring, never suppressed (`focus:ring-0`,
   `focus-visible:ring-0` on a field fail the gate; a wrapper that owns the
   ring, like `CommandInput`, uses `focus-within`). Invalid: destructive border
   plus ring, with the message wired through `aria-describedby`. Disabled: muted
   fill and muted text.
5. **Size.** Default is `h-10` text-base/sm; settings, protocol and toolbar
   forms use `size="sm"` (`h-8`, 13px, `px-2.5`; 44px and 16px on a coarse
   pointer, by itself). Never a height class.
6. **Text areas grow.** `Textarea` auto-sizes (`field-sizing: content`) from a
   one-row (`sm`, the height of the sm Input) or two-row minimum to a 24rem cap,
   then scrolls; `rows` is ignored by it. Where the property is unsupported
   (Firefox ESR, older Safari) the minimum height applies and `resize-y`
   remains. No `resize-none` on a `Textarea` (gate). Prose fields (rationale,
   search strategy, methods, feedback) set a taller `min-h-*` class.
7. **Never empty.** Every text field has a non-empty placeholder from
   `lib/copy` (`placeholder=""` fails the gate). Sub-labels inside a field
   group are real `<Label htmlFor>`s in `text-foreground`, not muted body text.
8. **Labels.** In a two-column `SettingsRow` the label is left-aligned in a 10rem
   column, vertically centred on the first line of the field; stacked below the
   `@[36rem]/settings` container width. Intro, group headers and labels share
   the left edge.
9. **Add controls live inside the field.** A field with an add action
   (`TagInput`) is one bordered box with an `IconButton` at its right edge;
   Enter also adds. Removable rows keep their tint with `text-foreground`.
10. **Header actions never clip.** Page actions live in the top bar's slot
    (`useSetHeaderActions`) at every width. A label folds to `sr-only` on the
    `@[46.25rem]/headerbar` (740px) container query (icon stays, `title`
    carries the hover text; never `aria-label`, which replaces the composed
    name); the primary action is `shrink-0`. A section rail (`w-56`) becomes a
    horizontal strip below a `42rem` container, as `ProjectSettings` does. A page whose
    sections are in the app sidebar (`ProtocolDocument`) draws no second rail.
    **Protocol's final mark** (`components/protocol/final/useFinalActions.tsx`) adds a
    state label in muted text ("Final · v14 · …") and at most one outline button, **Mark as final**
    or, once something changed, **Record amendment**; **Withdraw final mark** is in More
    actions. The label is in the bar from `61.75rem`, in More actions below, and the other
    actions' words fold later beside it (`FOLD` in `components/protocol/headerAction.tsx`).
    **Export** (`components/protocol/export/ExportMenu.tsx`) is one button that opens Download
    Word (only when the protocol read says `word`), Copy for PROSPERO and Export .md. It is in
    the bar at every width, and not on the start box.
11. **Status color.** Icons are neutral (`text-muted-foreground`, `text-foreground` when active)
    unless they show a status, AI, a PICO letter or a concept's number: navigation and
    template icons take no hue. Fills (`bg-|border-|ring-destructive|warning|info|success`)
    keep their hue; `text-<status>` resolves, with no call-site change, to a
    darker `--<status>-text` token (`--text-color-*` in `@theme`) that is >= 4.5:1
    on background, card and muted. The destructive fill carries white at >= 4.5:1.
    Chips on tinted fills (`bg-success/10`, `bg-destructive-text/10`) use
    `text-foreground`; `bg-destructive/10` cannot be seen on the dark page. A print
    has the light theme: `.dark` and `dark:` hold on a screen only. A placeholder is `text-placeholder` (quieter than
    `text-muted-foreground`, still >= 4.5:1), so it never reads like a value or a
    label; an empty native date shows its hint in the same color. A PICO hue
    (`pico-*`) names a concept, wherever that concept appears, and nothing else. It always
    stands with the letter (`ElementLabel`), the position number or the concept's name; in a
    title or an abstract the number stands at the first mark of each concept, and later marks
    have the fill and the underline only. `pico-*-soft` is its fill: page text on it, never
    muted grey. A concept without a hue (from the fifth on, a second one of an element,
    or one whose hue a custom concept holds) has `bg-muted` and a `muted-foreground`
    underline, with its number. Outside Search only
    the letter chip and the 2px line under a key term of Screening use the hues: no fill, no number
    in the text, and the same line under the term in Criteria and Key terms, which name its criterion. A state in Sources is an icon, words in `text-foreground`
    and the status at 10%; one that is no status (0 results, not searched, withdrawn) has
    `bg-muted`; a number of results is never coloured.
12. **Hit targets.** Checkbox and radio keep a 16px glyph and a 24x24 target (a
    `after:-inset-1` pseudo-element, no layout shift). Remove buttons are
    `icon-xs` (24px).
13. **A document page.** A page that reads as one document (`ProtocolDocument`) puts the label
    above the field and the field's question as its placeholder. A rarely used field that is
    empty sits behind "More details"; the loaded value decides, never what is typed, so a field
    does not move under the cursor. Elements the review type does not use wait there too:
    decided on load and when the type is saved, never while a type is only chosen. A starting
    text is added after what is there, never by itself, and lands on its first blank.

**What the gates can and cannot see.** `field-affordance` in
`check_ui_primitives.py` is a lint over literal tag attributes. It cannot see
classes built through variables or `cn()` helpers, spread props, or wrapper
components. The real guarantee is `tokens.contrast.test.ts` plus the primitives'
own tests (`field-affordance.test.tsx`); a new wrapper must go through the
primitives, not re-style a native input.

### Label hierarchy

One style per tier (`ui/typography.ts`; `Label`, `SettingsRow`, `SettingsGroup` and
`SettingsSection` already use it). A child is never stronger than its parent.

| Tier | Style | Use |
|---|---|---|
| Page heading | `text-lg font-semibold` | One per page |
| Overview heading and lead figure | `text-2xl font-semibold`, `text-xl font-semibold` | The project Overview only: the project name, and the one large figure of each card (a state sentence stays 13px) |
| Section heading | `SECTION_HEADING` = `text-sm font-semibold text-foreground` | Settings groups, report and panel headings |
| Field label | `FIELD_LABEL` = `text-[13px] font-medium text-foreground` | Every top-level field: Population, Timing, Project name, Send to the AI. The `Label` primitive default. |
| Child label | `text-[13px] font-normal text-muted-foreground` | A labelled part inside a field: Inclusion / Exclusion criteria under Population |
| Optional / caption | `text-[11px] text-muted-foreground` | "Optional", micro-captions (uppercase filter captions stay 11px muted) |

Never pass a colour or weight to a `Label` to make it quieter or louder; pick the tier.

## 10. Mobile and touch

A phone is a first-class target (390 wide), not a squeezed desktop. Rules, each checkable:

1. **Breakpoint.** The app is "mobile" below `lg` (1024): hamburger + `MobileSidebar` sheet replace the sidebar. A *page* reacts to the room it is given (container queries), never to the viewport.
2. **One column.** A sectioned page (`ProtocolDocument`, Configuration, User settings) is a single column below 42rem of room. Its section rail becomes a horizontally scrolling strip on top of the body, the active item scrolled to the middle, with no second pane. The pattern lives once, in `components/settings/SectionLayout.tsx` (`items`, `activeId`, `onSelect`, `ariaLabel`, `tabs`, plus `status` on an item for what is left in it, `current`, the `aria-current` of a page that scrolls through its sections, and `listedInSidebar`, for a page whose sections the app sidebar lists: a strip at every width, and none while the sidebar shows them). A page never hand-rolls a rail: `check_ui_primitives.py` (`section-rail-fork`) fails a `w-56` switched on `@[42rem]` anywhere else.
3. **44px targets on a coarse pointer** (`[@media(pointer:coarse)]:`, never a viewport prefix): the Button scale and pills reach it through the transparent `after:` hit box of `ui/touch.ts` while painting 36/32px (painted size and target are separate); rail rows, `SectionNavRail` and disclosure rows are rows and carry `min-h-11`; `Checkbox` and `Switch` keep their visual size and grow the hit area with an `after:` pseudo-element. A new bespoke clickable gets the same class.
4. **Headers.** Page actions go in the top bar's slot (`useSetHeaderActions`), never in a second bar reserved for them. The bar folds at three widths of its own, not of the window: under 800 (`50rem`) the project crumb, under 740 (`46.25rem`) the words of the actions and the info button, under 600 (`37.5rem`) the views, which become one menu. On a coarse pointer, and in Screening, the menu stays up to 740, because the tabs do not fit. Action labels fold with `sr-only @[46.25rem]/headerbar:not-sr-only`, never `hidden`. The right slot is always as wide as its content. The bell and the panel toggle never fold. Protocol has widths of its own (`FOLD`, `DRAWN` and `MENU_GONE` in `components/protocol/headerAction.tsx`). Drawn in the bar: Connect and Versions from 440 (`27.5rem`), Mark as final or Record amendment from 492 (`30.75rem`), the missing total from 600 (`37.5rem`), "Nothing missing" from 620 (`38.75rem`), the final label from 988 (`61.75rem`). Below its width each is an item of More actions, except "Nothing missing". More actions goes once it would be empty; with Withdraw final mark it stays at every width. Export is drawn at every width. Words appear: Save from 740 (`46.25rem`); Connect and Versions from 824 (`51.5rem`), from 956 (`59.75rem`) beside Mark as final, and from 1440 (`90rem`) beside the final label (956 for who cannot edit); Mark as final from 1048 (`65.5rem`); Record amendment from 1120 (`70rem`); Export from 956, from 1048 beside Mark as final, and from 1440 beside the final label (956 for who cannot edit). Screening has widths of its own too (`COUNT_FOLD` in `components/navigation/SectionViewSwitcher.tsx`, and `SetupButton`). The count on a tab is only read out under 896 (`56rem`), under 1088 (`68rem`) on touch; the count on the views' menu button under 370 (`23.125rem`), 390 (`24.375rem`) on touch, 432 (`27rem`) beside a way back. The word Setup shows from 1072 (`67rem`), from 1136 (`71rem`) on touch; under 360 (`22.5rem`) the button goes and Setup is in the panel's own menu. A way back stands in the place of the breadcrumb: its icon stays, and its word shows where its own slot has 144 (`9rem`).
5. **Breadcrumb.** Under 800 of bar the project crumb folds to `sr-only` beside a section crumb (a two-letter stub is no name). From a 1024 window up it is also folded while the sidebar is open, because the sidebar shows the name; "Project name unavailable" and "Unknown project" stay, since only the bar says them. In Screening the name waits for a bar of 1024 (`64rem`), whatever the window, and is folded at every width while the sidebar shows it; under 496 (`31rem`) of bar the whole breadcrumb is `sr-only`, because the views' menu says where one is. When room runs out the project crumb gives way first, then the section crumb truncates; beside views both stay inside a slot of fixed width, so the views do not move. Without views the breadcrumb takes the free width. Never fold a crumb with `hidden`.
6. **Overlays.** Below `sm` a dialog is a bottom sheet; the nav drawer and every Radix sheet close on backdrop tap and Escape. No gesture library: swipe-to-close is not offered.
7. **Safe areas.** The viewport meta carries `viewport-fit=cover`; anything pinned to the bottom pads with `env(safe-area-inset-bottom)` (`overlayFooter` does: `pb-[max(1.25rem,env(safe-area-inset-bottom))]`).
8. **No horizontal page scroll.** At 360, 390 and 430 wide `document.documentElement.scrollWidth <= innerWidth` on every page. Check it in the browser loop (Playwright `isMobile: true, hasTouch: true`, which also makes `pointer: coarse` match) and list targets under 44x44 with the target census of § 6.
9. **One-pane master-detail.** On a phone in either orientation (`useIsPhone`: below `sm`, or touch with a short viewport, so turning it never remounts an unsaved edit) a list + record screen (`ListDetailSplitShell`: Articles) shows ONE pane at a time. Opening a record replaces the list, toolbar and status strip with the record at full height under a Back bar (labelled ghost button, copy `layout.backToList`); there is no resize handle and no half-height record. The list stays mounted but `invisible` + `inert` and still laid out, so its scroll position, filters, search and checked rows survive; Back and the panel toggle at the right end of the top bar (§2) close the record and focus returns to the cursor row. Between `sm` and `lg` the stacked resizable split stays; from `lg` the docked split. The browser back gesture is not wired: the selection lives in the URL with `replace`, so it leaves the page, not the record.
