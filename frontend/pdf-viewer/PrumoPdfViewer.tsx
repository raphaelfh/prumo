import {useEffect, useRef, useState, type ReactNode} from 'react';
import type {StoreApi} from 'zustand';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {pdfProblemText} from '@/lib/pdfProblem';
import {cn} from '@/lib/utils';
import {SCROLL_BOX_FOCUS, Viewer} from './primitives/Viewer';
import {CanvasLayer} from './primitives/CanvasLayer';
import {TextLayer} from './primitives/TextLayer';
import {Reader, type ReaderTextBlock} from './primitives/Reader';
import {Toolbar} from './ui/Toolbar';
import {SearchBar} from './ui/SearchBar';
import {LoadingState} from './ui/LoadingState';
import {ErrorState} from './ui/ErrorState';
import {useViewerStore} from './core/context';
import type {PDFSource} from './core/source';
import type {ViewerState} from './core/state';

export interface PrumoPdfViewerProps {
  source: PDFSource | null;
  className?: string;
  /** Show the built-in toolbar. Defaults to true. */
  toolbar?: boolean;
  /** Rendered beside the toolbar's mode toggle (e.g. a parse-status control). */
  toolbarLeading?: ReactNode;
  /** Rendered centred in the toolbar (e.g. a document switcher). */
  toolbarCenter?: ReactNode;
  /**
   * Reader-view content. When provided AND the user toggles the viewer to
   * `mode === 'reader'`, the canvas surface is hidden and these blocks are
   * rendered instead. Pass `[]` while the upstream fetch is in flight (along
   * with `readerLoading={true}`) so the viewer renders the loading state.
   */
  readerBlocks?: readonly ReaderTextBlock[];
  readerLoading?: boolean;
  /**
   * Optional pre-built store. When provided, the viewer uses this store
   * instead of creating its own — enabling a parent to share ONE store
   * between the viewer and a sibling panel (e.g. the AI-suggestion form).
   * When omitted, the default behaviour (internal store creation) is
   * unchanged.
   */
  store?: StoreApi<ViewerState>;
  /** A caller-owned link (e.g. the source article page) shown in the toolbar's ☰ menu. */
  externalLink?: {label: string; href: string};
  /** Caller-owned entries for the toolbar's ☰ menu (e.g. a re-parse control). */
  toolbarMenuItems?: ReactNode;
  /** True while the viewer is maximized over its sibling pane. */
  expanded?: boolean;
  /** Maximize / restore. The surrounding layout is the caller's to change. */
  onToggleExpand?: () => void;
  /** Retry was pressed, and its button is gone: the caller takes the focus. */
  onRetried?: () => void;
  /** Shown where the file itself cannot be opened, which no Retry mends (e.g. a way to replace it). */
  replaceFile?: ReactNode;
  /** Shown in place of the pages and of the text while there is no `source` (e.g. that no file was added). */
  emptyState?: ReactNode;
  /** Loading is seen, not announced. */
  quiet?: boolean;
}

/**
 * High-level all-in-one PDF viewer component.
 *
 * Handles the common case: mount, load, render, continuous scroll, prev/next,
 * zoom, text selection, and search. For advanced use-cases (custom toolbars,
 * thumbnails, custom search) use the compound primitives from `./primitives`
 * directly.
 */
export function PrumoPdfViewer({
  source,
  className,
  toolbar = true,
  toolbarLeading,
  toolbarCenter,
  readerBlocks,
  readerLoading,
  store,
  externalLink,
  toolbarMenuItems,
  expanded,
  onToggleExpand,
  onRetried,
  replaceFile,
  emptyState,
  quiet,
}: PrumoPdfViewerProps) {
  /** `asked`: opened by the store's `openSearch`, so the focus is elsewhere. */
  const [find, setFind] = useState<'closed' | 'typed' | 'asked'>('closed');
  const [searchFocusRequest, setSearchFocusRequest] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);

  // Cmd/Ctrl+F: open the search bar and prevent the browser's native find.
  // The listener is on `window`, gated by `rootRef.current` being mounted
  // and visible — that way the shortcut still works when focus is on a
  // sibling form panel (which it almost always is on the QA + Extraction
  // pages) without us having to sweep focus into the viewer first.
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'f' || !(e.metaKey || e.ctrlKey)) return;
      const root = rootRef.current;
      if (!root || !root.isConnected || root.offsetParent === null) return;
      e.preventDefault();
      setFind('typed');
      // Every press claims the find box, not just the one that opens it: a
      // reviewer whose caret is back in the form hits ⌘F again to type a new
      // query, and the browser's own find is suppressed either way.
      setSearchFocusRequest((n) => n + 1);
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  return (
    <div ref={rootRef} className={`flex flex-col h-full min-w-0 overflow-hidden ${className ?? ''}`} tabIndex={-1}>
      <Viewer.Root source={source} store={store} className="flex flex-col flex-1 min-h-0 min-w-0">
        {toolbar && (
          <Toolbar
            leading={toolbarLeading}
            center={toolbarCenter}
            onSearchToggle={() => setFind((was) => (was === 'typed' ? 'closed' : 'typed'))}
            externalLink={externalLink}
            menuItems={toolbarMenuItems}
            expanded={expanded}
            onToggleExpand={onToggleExpand}
          />
        )}
        <SearchBar
          open={find !== 'closed'}
          asked={find === 'asked'}
          focusRequest={searchFocusRequest}
          onAsked={() => setFind('asked')}
          onClose={() => setFind('closed')}
        />
        <ViewerContent
          readerBlocks={readerBlocks}
          readerLoading={readerLoading}
          onRetried={onRetried}
          replaceFile={replaceFile}
          emptyState={source ? undefined : emptyState}
          quiet={quiet}
        />
      </Viewer.Root>
    </div>
  );
}

function ViewerContent({
  readerBlocks,
  readerLoading,
  onRetried,
  replaceFile,
  emptyState,
  quiet,
}: Pick<PrumoPdfViewerProps, 'readerBlocks' | 'readerLoading' | 'onRetried' | 'replaceFile' | 'emptyState' | 'quiet'>) {
  const status = useViewerStore((s) => s.loadStatus);
  const retryLoad = useViewerStore((s) => s.actions.retryLoad);
  const mode = useViewerStore((s) => s.mode);

  if (emptyState) return <div className="flex-1">{emptyState}</div>;

  // Reader view is decoupled from the engine load lifecycle — it renders
  // structured text from the API even when the canvas hasn't finished
  // loading yet (or fails).
  if (mode === 'reader') {
    return (
      <div
        role="region"
        aria-label={t('pdf', 'viewerTextRegion')}
        tabIndex={0}
        className={cn('flex-1 overflow-auto bg-muted/30', SCROLL_BOX_FOCUS)}
        data-reader-scroll=""
      >
        <Reader blocks={readerBlocks ?? []} loading={readerLoading} />
      </div>
    );
  }

  if (status === 'idle') {
    return <div className="flex-1" />;
  }
  if (status === 'loading') {
    return (
      <div className="flex-1">
        <LoadingState quiet={quiet} />
      </div>
    );
  }
  if (status === 'error') {
    return (
      <div className="flex-1">
        {/* Why is a message of the browser or the storage, so it is not shown. */}
        <ErrorState message={t('pdf', 'viewerLoadFailed')}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              retryLoad();
              onRetried?.();
            }}
          >
            {t('pdf', 'viewerRetry')}
          </Button>
        </ErrorState>
      </div>
    );
  }
  if (status !== 'ready') {
    return (
      <div className="flex-1">
        <ErrorState message={pdfProblemText(status)}>{replaceFile}</ErrorState>
      </div>
    );
  }

  return (
    <Viewer.Body className="flex-1 bg-muted/30">
      <Viewer.Pages>
        {(page) => (
          <Viewer.Page pageNumber={page.number}>
            <CanvasLayer />
            <TextLayer />
          </Viewer.Page>
        )}
      </Viewer.Pages>
    </Viewer.Body>
  );
}
