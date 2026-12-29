---
status: stable
last_reviewed: 2026-12-29
owner: '@raphaelfh'
---

> **Status:** Stable · Last reviewed: 2026-12-29 · Owner: @raphaelfh

# Side Panels — Design System

**Last updated:** 2026-12-25

This document is the **single source of truth** for any side panel in Prumo: the main project sidebar, the page's right panel, inspector panels, etc. All such panels MUST follow these rules to keep behavior and look consistent. Where §1 and §10 differ, §10 holds for the right panel.

## 1. Behavior model

- **Show / hide is binary.** A panel is fully visible OR fully hidden (`display: none`). No mini icon-only state.
- **Resizable with limits.** Every persistent panel exposes a 4 px drag handle on its outer edge.
  - **Click** → toggle collapse.
  - **Drag** → resize within `[minWidth, maxWidth]`.
  - **Snap-collapse**: releasing below a snap threshold auto-collapses the panel.
  - Cursor is `col-resize` on hover.
  - Shared Radix tooltip (not a native `title`) on hover **and** keyboard focus,
    ~400 ms delay: `Click to collapse · Drag to resize` plus the toggle shortcut
    chip (e.g. `⌘B`). The label is supplied by the caller via copy.
- **Keyboard:** every persistent panel has a toggle shortcut. The main sidebar uses `⌘B` (industry standard). Secondary panels define their own (e.g. `⌘\` for an inspector, or the run form's section rail); the Articles panel and the run screens' source (PDF) panel, both on the opposite edge, use `⌘⇧B`.
- **One toggle per panel, at a fixed place, and it says its shortcut.** A panel is shown/hidden from ONE button (`PanelToggleButton`), never a second copy inside the panel. In the app shell, `AppShell` draws it once, pinned 12 px from the window's corner, over the 48 px row of whichever side is there: the panel's when it is open, the header's when it is closed. It is the same node in both states, so it never moves and keeps its focus. A page hands its panel's toggle to the shell with `useSetPanelToggle`. Under 1024 px the hamburger replaces the sidebar's toggle. The run screens draw theirs in `RunHeader`. The `shortcut` prop renders the label + chord chip in a tooltip on hover and focus AND sets `aria-keyshortcuts`, from the same keys.
- **Persistence:** width and collapsed state persist in `localStorage` under `prumo:<panel-id>:{width,collapsed}`. Cross-tab sync via the `storage` event.

## 2. Sizing

| Panel | Default width | Min | Max | Snap-collapse |
|---|---:|---:|---:|---:|
| Main sidebar | 280 px | 240 | 400 | 150 |
| Page right panel (§10) | 360 px | 320 | 640, or half the room | none |
| Filters / inspector (future) | 280 px | 240 | 400 | 200 |

Anything new must declare these four values explicitly in its `<ResizablePanel>` props.

## 3. Visual tokens

| Aspect | Token / value |
|---|---|
| Background | `bg-[#fafafa] dark:bg-[#0c0c0c]` |
| Border | `border-border/40` |
| Header row | `h-12`: 48 px, its `border-b border-border/40` included, so it lines up with the top bar beside it. It leaves room for the pinned toggle (§1) by padding (`components/layout/pinRoom.ts`), and nothing else goes under it |
| Footer | `border-t border-border/40`, padding `p-2` |
| Panel motion | Symmetric on **both** expand and collapse — the same motion in reverse. Width leads on the `aside` (`transition-[width] duration-200 ease-out`); the content fades on the inner wrapper (`duration-150 delay-75` on expand so it trails the width, `duration-100` on collapse so it leads). The inner content keeps a fixed width (= open width) and is clipped by `overflow-hidden`, so rows slide/clip cleanly instead of squishing. `motion-reduce:duration-0` both ways; no entry animation on first mount. |

## 4. Nav item rules

| Aspect | Value |
|---|---|
| Height | `h-7` (28 px) |
| Padding | `px-2.5` |
| Gap | `gap-2.5` |
| Radius | `rounded-md` |
| Typography | `text-[13px]` |
| Icon | 16 px (`h-4 w-4`), `strokeWidth={1.5}` |
| Active | `bg-muted text-foreground font-medium` |
| Inactive | `text-muted-foreground hover:bg-muted/50 hover:text-foreground` |
| Hover transition | `duration-75` |
| Active state aria | `aria-current="page"` |

### Nested groups

A nested group (Planning & Protocol, the first of Review) opens and closes by its label, a button with a chevron and
`aria-expanded` that goes nowhere. It starts open, and what the person closed is kept in the browser for
the rail and the drawer (`stores/sidebarNests.ts`). Its row looks like a nav item's (§4),
icon first, with the chevron at the end, and its children are ordinary nav items hung on a hairline
under the icon (`border-l border-border`). The child whose view is shown carries the
active state; the group takes the active look only while it is closed over that child. The children of Planning & Protocol are Research
question, Eligibility, Search, Methods and Registration, all of `?tab=protocol`, which stays one routable
section. Four are places of the document; Search opens a view of its own (`protocolTab=search`), where the
search strategy is edited. Research question has the shortcut `G P` and Search has `G F`. Articles, outside
the group, has two views in the top bar, Articles and Sources (`articlesTab=sources`). While the page is open it tells the sidebar, through `stores/protocolOutline.ts`, which section
is on screen and how many needed fields each has left (`SectionStatus`, in the place of the shortcut). The
Criteria board is not an entry: it is a view of Research question, chosen at the top of that section
(`ProtocolViewTabs`). A group with one child still renders as a
group, so the next child needs no layout change. Nothing is listed in it before it works.

## 5. Section title rules

- Text: `text-[11px] font-medium uppercase tracking-wider text-muted-foreground`
- Sidebar text takes no opacity modifier: a faded muted colour is under 4.5:1 (`tokens.contrast.test.ts`).
- Padding: `px-2.5 pb-1 pt-2`
- Non-selectable: `select-none`

## 6. Keyboard shortcut badges

- Component:
  - **Chord** (keys pressed simultaneously): `<KbdBadge keys={["mod","B"]} />` renders as a single chip `⌘B`.
  - **Sequence** (keys pressed one after the other): `<KbdBadge keys={["G","A"]} variant="sequence" />` renders as two adjacent chips `[G] [A]` (Linear/Plane style — no separator).
- **Goal: passive learning** — shortcuts stay discoverable without cluttering the rail.
- **Mechanism (primary nav rail): reveal on hover *and* keyboard focus.** The chip
  is hidden at rest (`opacity-0`) and revealed via `group-hover:opacity-100
  group-focus-visible:opacity-100 transition-opacity duration-75`. Focus parity is
  mandatory — `:hover` alone strands keyboard users; never hide the binding from
  assistive tech (the item keeps `aria-keyshortcuts`). This is the 2025–26
  Linear/Plane/WorkOS default; always-visible inline chips read as toolbar-era.
- **Always-on surface: the command palette.** Echo each binding right-aligned in
  ⌘K results so users who never hover still learn it. (This is what keeps passive
  learning alive after moving the rail chips to reveal-on-hover.)
- Apply ONE chip-visibility rule across `SidebarNavItem`, `UserMenu`, and
  `SidebarHeader`; persistent-context chips outside the scrollable nav rail (the
  switcher and footer) may stay visible since they are not row-dense.
- Detect macOS via `lib/platform.ts#isMac()` and substitute `⌘` ↔ `Ctrl`.
- `aria-hidden="true"` (the parent item carries `aria-keyshortcuts`, e.g. `"G S"` for a sequence).

## 7. Shortcut conventions

| Class | Pattern | Example |
|---|---|---|
| Toggle a panel | `⌘<letter>`, `⌘⇧<letter>` for an opposite-edge twin | `⌘B` (sidebar), `⌘⇧B` (articles / run source panel), `⌘\` (inspector, run section rail) |
| Navigate to a section / open switcher | `G` then `<letter>` | `G O` (overview), `G P` (protocol), `G F` (search, in the protocol), `G A` (articles), `G S` (project switcher) |
| Global action | `⌘<letter>` or `⌘<symbol>` | `⌘,` (settings), `⌘⇧Q` (sign out) |
| Contextual action | single letter | `J` / `K` (next / previous article, run screens); others reserved (article selection, screening decisions etc.) |

All shortcut handlers MUST use the shared `useKeyboardShortcuts` hook so input-focus and dialog-open guards behave uniformly. Its guards, per binding:

- **Typing and modifiers:** a bare key (a sequence, or a chord without `mod`) never fires in an input, textarea or contenteditable, and only while no modifier is held. A `mod` chord types nothing, so it fires mid-field unless it sets `allowInInputs: false` (the run screens' `⌘K`).
- **Dialogs:** nothing fires while an open dialog, confirm, menu or listbox is in the document, unless a chord sets `allowInDialogs` — for keys that operate that dialog, like the palette's own `⌘K` and `Esc`. The document is queried only for a keystroke that matches a binding.
- **Focused controls:** a `mod` chord claims its keystroke in the capture phase, before the focused control reacts to it. Radix primitives skip a key already `defaultPrevented`, so `⌘↵` on a focused Select trigger moves to the next required field instead of opening the select. A bare key reaches the focused control first (bubble phase), so `Esc` still closes the innermost Radix layer. A page key that must not act on what a side panel covers, or while the panel has the focus, sets `yieldToPanel`.
- **After `G`:** the window has one memory of the prefix, for every mounted hook. For 1.5 s the next letter, digit or symbol belongs to the sequence: it runs the bound one or nothing, never a page key. Enter, Esc and arrows work as usual and end the wait. A listener outside the hook asks `prefixBefore(event)` first, as `useListKeyboardShortcuts` does.
- **Single keys off:** a person can switch off every key pressed without `⌘` or `Ctrl` that types a character, and the `G` sequences (WCAG 2.1.4). Enter, Esc, arrows and mod chords stay. `lib/singleKeys.ts` keeps it in the browser as `prumo:single-keys`; `KbdBadge` and `IconButton` then drop the hint of such a key; a control that says its key in text or sets `aria-keyshortcuts` itself reads `useSingleKeys()`.
- **One press, one answer:** keys that store an answer also pass `useAnswerGuard(subject, {sameKeyMs, burstMs})`, which refuses them for 350 ms after a new subject, while there is none, and in a burst of the same key.
- **A key that asks first:** at full text `E` opens the question for the main reason and a digit picks it, so a bare digit stores nothing. While it is asked only the digits, Esc (cancels), `?` and the focused control's own Enter work. The question takes the focus on its heading, so Enter picks nothing by accident. `N` is Not retrieved, only where it is offered; `J` skips.
- **Key terms:** at title and abstract `1` to `9` light the words of that criterion, and again to turn them off; they answer nothing, and at full text, where a digit is a reason, they are not bound. While the menu "Add as key term to" is open its digits pick the criterion: it listens in the capture phase and stops the key. `W` opens and closes the Key terms view beside any other, over the list too; with words selected it opens that menu. `H` shows and hides the underlines while reading.
- **Reading keys:** Space, Shift+Space, Page Up and Down, Up, Down, Home and End scroll the PDF while the focus is on the record's title or the page itself, so nobody has to press Tab or click first. They store nothing and work with single keys off; a field, a button or the panel keeps its own.

## 8. Accessibility

- Drag handle: `role="separator" aria-orientation="vertical" aria-controls={panelId} aria-valuemin aria-valuemax aria-valuenow`, where `panelId` is the panel element's own `id`, so the handle always controls something. Arrow keys adjust ±16 px when focused; Enter/Space toggles collapse.
- Focus management: toggling leaves focus where it is, and opening the sidebar moves nothing. Closing it with focus inside, by any route, returns focus to its toggle. A focused breadcrumb that folds hands focus to the toggle, or to the hamburger under 1024 px. Focus never drops to the body.
- Reduced motion: when `prefers-reduced-motion: reduce`, all transitions become `duration-0`.

## 9. When you build a new panel

1. Wrap it in `<ResizablePanel id="<unique-id>" side="left|right" defaultWidth=... minWidth=... maxWidth=... snapCollapseAt=...>`.
2. Add an entry to the table in §2.
3. Pick a `⌘<letter>` toggle shortcut not already used.
4. Use `<NavItem>` and `<SidebarSection>` for any nav inside it (or document why you can't).
5. Reference this file in your component's top-of-file comment.


## 10. The page's right panel

`components/layout/SidePanel.tsx` with `hooks/useSidePanel.ts`. Design:
`docs/superpowers/specs/2026-12-24-layout-standard-design.md`.

```tsx
const panel = useSidePanel('duplicates'); // page type
<SidePanel panel={panel} views={[{id, label, icon, shortcut, content}]} />
```

- **One panel per page, one view at a time.** `AppShell` holds the slot; the page's content goes
  there through a portal and keeps the page's context and state. `panel.show(id)` opens a view for
  an action that asks for it. It opens by itself only as `openFirst` says. A page without views has no toggle.
- **A main view:** `useSidePanel('screening-record', {start: 'criteria', openFirst: true})`. The page
  starts at `start` whatever was open last; `openFirst` opens it on a first visit, from 800 px. The
  other views are visits: Escape, Close or the button that opened one goes back to the main view,
  open or closed as it was. Only the toggle and `mod+Shift+B` change what is remembered. Escape on
  the main view is left to the page.
- **`inPage`** on a view: where the panel would cover the page, the page draws that view itself. The
  panel then shows nothing, covers nothing and blocks nothing.
- **Top row**, level with the header: the view's name, a menu of the views, and the shell's pinned
  toggle over its end (`PIN_ROOM.panelRow`). While it is docked the header leaves no room for the
  toggle. Nothing chosen: the views as a list with icon, name and key, never a count.
- **Size:** 360, 320 to 640 or half the room it shares with the content. The content keeps 480,
  measured live; when the narrowest panel cannot leave that, the sidebar steps aside while the
  panel is open (`sidebarAside`, never saved). `mod+B` then opens the sidebar and closes the panel.
- **Resizer:** named; drag, arrows in the visual direction, Home and End, double-click resets.
  A click, Enter, Space or a drag never closes: only the toggle, `mod+Shift+B`, Escape and Close do.
  44 px on a coarse pointer.
- **Remembered** per person and page type, in this browser: open state, view, width.
- **Focus:** toggling leaves it alone. Choosing a view focuses its heading. Closing with the focus
  inside returns it to the toggle, or after a visit to what opened it. Escape closes, except in a field or under an overlay or tooltip.
- **Role** `complementary`, not a dialog: page keys stay live, so a page pauses its own where a
  view asks for that.
- **Under 800 px, or a phone on its side** (`useIsPanelCover`): the view covers everything below
  the header, with **Close**. One content tree on both sides of the switch. The page behind is
  `inert`, the focus moves into the panel, and closing returns it to what opened it, else to the
  toggle. It never loads already open there; a wide window still opens as remembered.
- **A view stays mounted** once shown, also while closed. A view that must not request anything
  unseen checks `panel.open` and `panel.view`.
