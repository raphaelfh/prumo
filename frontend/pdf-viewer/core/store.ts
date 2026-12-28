import {createStore, type StoreApi} from 'zustand';
import type {PDFDocumentHandle, PageRotation} from './engine';
import type {PDFSource} from './source';
import type {LoadStatus, PageSize, SearchState, ViewerActions, ViewerMode, ViewerState} from './state';
import {clampZoom} from '../viewport/zoomMath';

type ViewerData = Omit<ViewerState, 'actions'>;

const initialSearch: SearchState = {
  query: '',
  options: {caseSensitive: false, wholeWords: false},
  matches: [],
  matchCount: 0,
  activeIndex: -1,
  searching: false,
};

/**
 * Drop computed results (matches/count/active) but keep the query + options.
 * Used on a mode switch: canvas matches (PDF coords + TextLayer) and reader
 * matches (DOM Ranges) are disjoint, so carrying a count across modes leaves a
 * stale "n / N" with live prev/next firing against the now-hidden surface.
 */
const clearedResults = (s: SearchState): SearchState => ({
  ...s,
  matches: [],
  matchCount: 0,
  activeIndex: -1,
});

const initialData: ViewerData = {
  source: null,
  document: null,
  numPages: 0,
  pageSizes: {},
  loadStatus: 'idle',
  loadAttempt: 0,
  currentPage: 1,
  zoom: 1,
  // Every document opens at fit width.
  fitWidth: true,
  isGesturing: false,
  viewRotation: 0,
  mode: 'canvas',
  readerLocate: null,
  search: initialSearch,
  searchRequest: 0,
};

/**
 * Create a fresh viewer store. Each call returns an isolated `StoreApi`;
 * two stores never share state. This is the multi-instance entry point.
 *
 * The returned `StoreApi` is the vanilla Zustand contract — pass it to
 * `useStore(store, selector)` to subscribe in React, or call
 * `store.getState()` / `store.setState()` directly.
 */
export function createViewerStore(
  initial?: Partial<ViewerData>,
): StoreApi<ViewerState> {
  return createStore<ViewerState>((set, get) => {
    // Captured once so reset() restores caller-supplied overrides
    // (not just module defaults).
    const buildResetState = (): ViewerData => ({
      ...initialData,
      ...initial,
    });

    // Locate nonces must stay unique for the store's lifetime. Deriving the
    // next one from the (clearable) request would re-issue nonce 1 after a
    // document switch, colliding with subscribers' last-seen nonce — the
    // request after a clear would be silently dropped. A closure counter
    // survives clearReaderLocate() and reset().
    let locateNonce = 0;
    // The same for the finds asked for from outside.
    let searchRequest = 0;

    const actions: ViewerActions = {
      setSource(source: PDFSource | null) {
        set({source});
      },

      setDocument(doc: PDFDocumentHandle | null) {
        set({
          document: doc,
          numPages: doc?.numPages ?? 0,
          pageSizes: {},
          fitWidth: true,
        });
      },

      setLoadStatus(status: LoadStatus) {
        set({loadStatus: status});
      },

      retryLoad() {
        set({loadAttempt: get().loadAttempt + 1});
      },

      setPageSize(pageNumber: number, size: PageSize) {
        const known = get().pageSizes[pageNumber];
        if (known?.width === size.width && known?.height === size.height) return;
        set({pageSizes: {...get().pageSizes, [pageNumber]: {width: size.width, height: size.height}}});
      },

      goToPage(page: number) {
        const {numPages} = get();
        const clamped = numPages > 0
          ? Math.max(1, Math.min(page, numPages))
          : Math.max(1, page);
        set({currentPage: clamped});
      },

      setZoom(zoom: number, opts?: {fitWidth?: boolean}) {
        set({zoom: clampZoom(zoom), fitWidth: opts?.fitWidth ?? false});
      },

      zoomBy(factor: number) {
        get().actions.setZoom(get().zoom * factor);
      },

      setGesturing(isGesturing: boolean) {
        set({isGesturing});
      },

      rotateView(direction: 1 | -1 = 1) {
        // + 360 before the modulo: a counter-clockwise turn from 0 would
        // otherwise land on a negative remainder, which is not a PageRotation.
        set({viewRotation: ((get().viewRotation + 360 + 90 * direction) % 360) as PageRotation});
      },

      setMode(mode: ViewerMode) {
        if (mode === get().mode) return;
        set({mode, search: clearedResults(get().search)});
      },

      locateInReader(quote: string, page?: number | null, blockIds: number[] = []) {
        const switchingFromCanvas = get().mode !== 'reader';
        set({
          mode: 'reader',
          readerLocate: {quote, page: page ?? null, blockIds, nonce: ++locateNonce},
          ...(switchingFromCanvas ? {search: clearedResults(get().search)} : {}),
        });
      },

      clearReaderLocate() {
        set({readerLocate: null});
      },

      openSearch(query: string) {
        // Without results the same word is found anew, so it is shown from its first place.
        set({search: {...clearedResults(get().search), query}, searchRequest: ++searchRequest});
      },

      setSearchQuery(query: string) {
        set({search: {...get().search, query}});
      },

      setSearchOptions(opts) {
        set({search: {...get().search, options: {...get().search.options, ...opts}}});
      },

      setSearchMatches(matches) {
        set({
          search: {
            ...get().search,
            matches,
            matchCount: matches.length,
            activeIndex: matches.length > 0 ? 0 : -1,
          },
        });
      },

      setReaderMatchCount(count: number) {
        set({
          search: {
            ...get().search,
            matches: [],
            matchCount: count,
            activeIndex: count > 0 ? 0 : -1,
          },
        });
      },

      setSearchSearching(searching: boolean) {
        set({search: {...get().search, searching}});
      },

      goToNextMatch() {
        const s = get().search;
        if (s.matchCount === 0) return;
        const next = (s.activeIndex + 1) % s.matchCount;
        set({search: {...s, activeIndex: next}});
        // Canvas matches carry a page; bring it into view. Reader matches live
        // in the DOM (no `matches` entry) and are scrolled by the reader itself.
        const match = s.matches[next];
        if (match) get().actions.goToPage(match.pageNumber);
      },

      goToPrevMatch() {
        const s = get().search;
        if (s.matchCount === 0) return;
        const next = (s.activeIndex - 1 + s.matchCount) % s.matchCount;
        set({search: {...s, activeIndex: next}});
        const match = s.matches[next];
        if (match) get().actions.goToPage(match.pageNumber);
      },

      setActiveMatchIndex(index: number) {
        const s = get().search;
        if (index < -1 || index >= s.matchCount) return;
        set({search: {...s, activeIndex: index}});
        const match = index >= 0 ? s.matches[index] : undefined;
        if (match) get().actions.goToPage(match.pageNumber);
      },

      clearSearch() {
        set({search: initialSearch});
      },

      reset() {
        const {document} = get();
        document?.destroy();
        set(buildResetState());
      },
    };

    return {
      ...initialData,
      ...initial,
      actions,
    };
  });
}
