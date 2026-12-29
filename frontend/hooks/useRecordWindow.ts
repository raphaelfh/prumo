/**
 * Row windowing for the long record lists: screening (spec §4.6 size target:
 * 5,000 records) and Articles (25,000, no cursor). Up to `WINDOW_THRESHOLD` rows every row mounts; above it only the
 * rows in the scroller's viewport plus an overscan, with spacer heights
 * standing in for the rest. A cursor move (a new cursor row, never a refetch
 * that only shifts its index) scrolls the cursor row into the window and, when
 * focus was on a row, focuses the cursor row once it has mounted, so a native
 * Enter opens the cursor row. A list without a cursor keeps the focused row
 * mounted instead (`rowFocusProps`), wherever the user scrolls.
 */
import {
  defaultKeyExtractor,
  defaultRangeExtractor,
  observeElementRect,
  useVirtualizer,
  type Virtualizer,
} from '@tanstack/react-virtual';
import {useEffect, useRef, useState, type FocusEvent} from 'react';

const WINDOW_THRESHOLD = 100;
const OVERSCAN = 10;
// A scroller with no layout (jsdom, or not displayed yet) reports a 0 × 0
// rect, which would mount nothing; it gets a fixed viewport instead.
const FALLBACK_RECT = {width: 1024, height: 600};

interface RecordWindowOptions {
  count: number;
  scroller: HTMLElement | null;
  /** Estimated row height in px; a row whose height varies attaches `measureElement`. */
  rowHeight: number;
  /** Height of the sticky header inside the scroller, so a scrolled-to row clears it. */
  headerHeight: number;
  /**
   * A row's identity, for a list with measured heights that sorts or filters:
   * a height follows its row, not its index. Keep the function stable while the
   * rows are the same; a new one re-reads every size.
   */
  itemKey?: (index: number) => string | number;
  /** The keyboard cursor; a list without one leaves out all three. */
  cursorIndex?: number;
  /** The cursor row's identity: scroll and focus follow when it changes, not when its index does. */
  cursorKey?: string | null;
  /** Where the first cursor row goes, in px under the top of the scroller; null scrolls it in where it is nearest. */
  cursorTop?: number | null;
  /** The cursor row's focus target, or null while it is not mounted. */
  cursorElement?: () => HTMLElement | null;
}

export interface RecordWindow {
  /** The row indexes to mount, or null when every row mounts. */
  indexes: number[] | null;
  /** Spacer heights above and below the mounted rows. */
  before: number;
  after: number;
  /** The spacer between the focused row and the window, above row `index`; null when the mounted rows are contiguous. */
  gap: {index: number; height: number} | null;
  measureElement: (element: Element | null) => void;
  /**
   * Handlers for a row's root element (the one with `data-index`): while focus is
   * in the row, or in a menu it opened, the row stays mounted when it leaves the
   * window, with its two neighbours, so Tab goes on to the next row.
   */
  rowFocusProps: (index: number) => {onFocus: () => void; onBlur: (event: FocusEvent) => void};
}

const observeRect = (instance: Virtualizer<HTMLElement, Element>, cb: (rect: {width: number; height: number}) => void) =>
  observeElementRect(instance, (rect) => cb(rect.height === 0 ? FALLBACK_RECT : rect));

export function useRecordWindow({
  count,
  scroller,
  rowHeight,
  headerHeight,
  itemKey = defaultKeyExtractor,
  cursorIndex = -1,
  cursorKey = null,
  cursorTop = null,
  cursorElement,
}: RecordWindowOptions): RecordWindow {
  // kept: babel-plugin-react-compiler hard-codes `useVirtualizer()` as a
  // known-incompatible library and, with panicThreshold 'all_errors', fails
  // the build on the call; the same escape hatch as useVirtualPages.
  'use no memo';
  const windowed = count > WINDOW_THRESHOLD;
  // By key: a refetch or a sort can move the focused row to another index.
  const [focusedKey, setFocusedKey] = useState<string | number | null>(null);
  const pinned: number[] = [];
  if (windowed && focusedKey !== null) {
    let index = 0;
    while (index < count && itemKey(index) !== focusedKey) index += 1;
    if (index < count) pinned.push(...[index - 1, index, index + 1].filter((i) => i >= 0 && i < count));
  }
  // Only the first cursor row has a place of its own: once the cursor moves, the usual one counts.
  const [firstKey, setFirstKey] = useState(cursorTop === null ? null : cursorKey);
  if (firstKey !== null && firstKey !== cursorKey) setFirstKey(null);
  const isPlaced = cursorTop !== null && firstKey !== null && firstKey === cursorKey;
  const virtualizer = useVirtualizer<HTMLElement, Element>({
    count,
    enabled: windowed,
    getScrollElement: () => scroller,
    estimateSize: () => rowHeight,
    getItemKey: itemKey,
    overscan: OVERSCAN,
    rangeExtractor: (range) =>
      [...new Set([...defaultRangeExtractor(range), ...pinned])].sort((a, b) => a - b),
    paddingStart: headerHeight,
    scrollPaddingStart: isPlaced ? cursorTop : headerHeight,
    observeElementRect: observeRect,
    // The library's own measure rounds: over a window of rows the list then stands some px from where it is thought to
    // be. An element with no layout measures 0; keep the estimate for it.
    measureElement: (element) => element.getBoundingClientRect().height || rowHeight,
  });

  // A new row height (table ↔ cards) re-reads every size.
  useEffect(() => {
    virtualizer.measure();
  }, [virtualizer, rowHeight]);

  // Set when the cursor moves while a row holds focus; cleared once focus lands.
  const focusPending = useRef(false);
  // The cursor row last followed (undefined before the first run, so a
  // deep-linked cursor scrolls in on mount).
  const followedKey = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    // A refetch that reorders rows moves the cursor's index, not the cursor:
    // focus stays where the user put it and the list does not scroll.
    if (cursorIndex >= 0 && followedKey.current === cursorKey) return;
    if (cursorIndex >= 0) followedKey.current = cursorKey;
    // A new cursor replaces any landing still pending for the previous one.
    focusPending.current = cursorIndex >= 0 && document.activeElement?.closest('[data-record-row]') != null;
    if (cursorIndex < 0) return;
    if (windowed) virtualizer.scrollToIndex(cursorIndex, {align: isPlaced ? 'start' : 'auto'});
  }, [virtualizer, windowed, cursorIndex, cursorKey, isPlaced]);
  // Every commit: the scroll re-render is the one that mounts a far cursor row.
  useEffect(() => {
    if (!focusPending.current) return;
    const element = cursorElement?.();
    if (!element) return;
    focusPending.current = false;
    element.focus();
  });

  const rowFocusProps: RecordWindow['rowFocusProps'] = (index) => ({
    onFocus: () => setFocusedKey(itemKey(index)),
    onBlur: ({target, relatedTarget}) => {
      // The browser window lost focus, not the row.
      if (document.activeElement === target) return;
      // Focus goes to a row, whose onFocus comes next: letting go in between
      // would unmount a far row while focus only moves inside it.
      if (relatedTarget?.closest('[data-index]')) return;
      setFocusedKey(null);
    },
  });
  const {measureElement} = virtualizer;
  if (!windowed) return {indexes: null, before: 0, after: 0, gap: null, measureElement, rowFocusProps};
  const items = virtualizer.getVirtualItems();
  const first = items[0];
  const last = items[items.length - 1];
  const split = items.findIndex((item, i) => i > 0 && item.index !== items[i - 1].index + 1);
  return {
    indexes: items.map((item) => item.index),
    before: first ? first.start - headerHeight : 0,
    after: last ? virtualizer.getTotalSize() - last.end : 0,
    gap: split > 0 ? {index: items[split].index, height: items[split].start - items[split - 1].end} : null,
    measureElement,
    rowFocusProps,
  };
}
