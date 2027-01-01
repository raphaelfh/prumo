import type {PdfProblem} from '@/lib/pdfProblem';

import type {PDFDocumentHandle, PageRotation} from './engine';
import type {PDFSource} from './source';

/**
 * Document load status.
 *
 * Transitions: idle → loading → (ready | error). After error, a new source
 * or `retryLoad` resets to loading. A `PdfProblem` is an error that no new
 * try mends: the file itself cannot be opened.
 */
export type LoadStatus = 'idle' | 'loading' | 'ready' | 'error' | PdfProblem;

export interface SearchMatch {
  pageNumber: number;
  charStart: number;
  charEnd: number;
  /** Surrounding text context of the match. */
  context: string;
}

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWords: boolean;
}

export interface SearchState {
  query: string;
  options: SearchOptions;
  /**
   * Canvas-mode matches with PDF coordinates. Empty in reader mode — the
   * reader's matches are DOM Ranges owned by the reader, not the store.
   */
  matches: ReadonlyArray<SearchMatch>;
  /**
   * Total match count for the ACTIVE mode (canvas = `matches.length`,
   * reader = the reader's DOM-match count). The mode-agnostic field the
   * search bar reads for its "n / N" label and prev/next enabling.
   */
  matchCount: number;
  /** Index of the currently-active match (into `matchCount`), or -1 if none. */
  activeIndex: number;
  /** True while a search is in progress. */
  searching: boolean;
}

/**
 * The full viewer state.
 *
 * Convention: data fields are top-level; mutating actions live under
 * the `actions` namespace so consumers can subscribe to actions with
 * a stable reference (selector returns the same object across renders).
 */
/** Display mode — see `setMode` for semantics. */
export type ViewerMode = 'canvas' | 'reader';

/**
 * A request to locate a quote inside the reader (markdown) view.
 *
 * Citation locating is markdown-first: rather than projecting a fragile PDF
 * bbox, the reader finds the block whose text contains `quote`, scrolls it into
 * view, and flashes it. `nonce` makes repeated locates of the same quote
 * re-trigger (a plain value change wouldn't).
 */
export interface ReaderLocateRequest {
  quote: string;
  /** 1-indexed page hint, or null when unknown. */
  page: number | null;
  /** block_index values for deterministic reader highlight (preferred over quote). */
  blockIds: number[];
  /** Unique for the store's lifetime (survives clear/reset) — a bump re-fires the same quote. */
  nonce: number;
}

/** A page's displayed size in PDF points, at its own rotation (`PDFPageHandle.size`). */
export interface PageSize {
  width: number;
  height: number;
}

export interface ViewerState {
  // Document
  source: PDFSource | null;
  document: PDFDocumentHandle | null;
  numPages: number;
  /**
   * Sizes of the pages whose handle has resolved, keyed by page number. Page 1
   * is known before `loadStatus` turns `ready`; the layout estimates the rest
   * from it until they mount.
   */
  pageSizes: Readonly<Record<number, PageSize>>;
  loadStatus: LoadStatus;
  /** Grows with each `retryLoad`: the loader loads the same source again. */
  loadAttempt: number;

  // Navigation
  /** 1-indexed current page. */
  currentPage: number;

  // Rendering
  /**
   * Committed zoom: 1 = 100%. A gesture previews its zoom as a transform and
   * commits it here when it ends.
   */
  zoom: number;
  /** While true, `zoom` follows the viewer's width; any manual zoom turns it off. */
  fitWidth: boolean;
  /** True while a pinch or ctrl/⌘ + wheel gesture is under way. */
  isGesturing: boolean;
  /** The user's rotation of the whole view, clockwise — added to each page's own `/Rotate`. */
  viewRotation: PageRotation;
  /**
   * Display mode. `canvas` (default) renders pages via the engine; `reader`
   * renders structured text blocks (typography-first, screen-reader friendly,
   * driven by `article_text_blocks` data fetched outside the viewer).
   */
  mode: ViewerMode;

  /**
   * Pending reader-locate request (markdown-first citation locating). The
   * reader primitive consumes this to scroll + flash the matching block.
   */
  readerLocate: ReaderLocateRequest | null;

  // Search
  search: SearchState;
  /** Grows with each `openSearch`, for the store's lifetime: the find bar opens and goes to the first place. */
  searchRequest: number;

  // Actions namespace — stable object reference across all updates.
  actions: ViewerActions;
}

export interface ViewerActions {
  // Document
  setSource(source: PDFSource | null): void;
  setDocument(doc: PDFDocumentHandle | null): void;
  setLoadStatus(status: LoadStatus): void;
  /** Load the current source again, after it failed. */
  retryLoad(): void;
  /** Record a page's displayed size; a no-op when unchanged. */
  setPageSize(pageNumber: number, size: PageSize): void;

  // Navigation
  goToPage(page: number): void;

  // Rendering
  /** Set the zoom, clamped to the limits. Turns fit width off unless `opts.fitWidth` is true. */
  setZoom(zoom: number, opts?: {fitWidth?: boolean}): void;
  /** Multiply the zoom by `factor` (clamped); turns fit width off. */
  zoomBy(factor: number): void;
  setGesturing(isGesturing: boolean): void;
  /** Turn the view 90°: clockwise by default, counter-clockwise with `-1`. */
  rotateView(direction?: 1 | -1): void;
  setMode(mode: ViewerMode): void;

  // Reader-locate (markdown-first citation locating)
  /** Switch to reader mode and request the reader to find + flash `quote`. */
  locateInReader(quote: string, page?: number | null, blockIds?: number[]): void;
  /** Clear any pending reader-locate request (e.g. on document switch). */
  clearReaderLocate(): void;

  // Search
  /** Find `query` from outside the viewer: open the bar with it, from the first place. It takes no focus. */
  openSearch(query: string): void;
  setSearchQuery(query: string): void;
  setSearchOptions(opts: Partial<SearchOptions>): void;
  setSearchMatches(matches: ReadonlyArray<SearchMatch>): void;
  /**
   * Reader-mode search result: record the DOM-match count (the Ranges live in
   * the reader). Clears any canvas matches and activates the first match.
   */
  setReaderMatchCount(count: number): void;
  setSearchSearching(searching: boolean): void;
  goToNextMatch(): void;
  goToPrevMatch(): void;
  setActiveMatchIndex(index: number): void;
  clearSearch(): void;

  // Lifecycle
  /** Reset the store to its initial state. Calls `document.destroy()` if present. */
  reset(): void;
}
