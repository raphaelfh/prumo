/** The Search section: every search of the project, with what it brought in, and the panel that adds one. */
import {ClipboardPaste} from 'lucide-react';
import {useEffect, useRef, useState} from 'react';
import {useSearchParams} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {PastePubmedPanel} from '@/components/search/PastePubmedPanel';
import {SearchList} from '@/components/search/SearchList';
import {SearchListSkeleton} from '@/components/search/SearchListSkeleton';
import {Button} from '@/components/ui/button';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {usePanelGuard} from '@/hooks/search/usePanelGuard';
import {useSearches} from '@/hooks/search/useSearches';
import {t} from '@/lib/copy';
import {importUnderWay} from '@/lib/search/rowStatus';
import type {PubmedSearchStarted} from '@/services/searchService';

/** What is in the paste box. `seed` is the text *Run again* put there; `load` remounts the panel. */
const EMPTY_BOX = {text: '', seed: '', load: 0};

export function SearchSection({projectId}: {projectId: string}) {
  const {data, isError, refetch} = useSearches(projectId);
  const [searchParams] = useSearchParams();
  const panel = searchParams.get('searchPanel');
  const [box, setBox] = useState(EMPTY_BOX);
  // The last search run here: said when its import did not start, and focused.
  const [saved, setSaved] = useState<PubmedSearchStarted | null>(null);
  const [toFocus, setToFocus] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);

  const unsaved = box.text.trim() !== '' && box.text !== box.seed;
  const guard = usePanelGuard({
    panel,
    unsaved,
    discard: () => setBox(({load}) => ({...EMPTY_BOX, load})),
  });

  // Once the list shows that import under way, "did not start" is over for good.
  const savedRow = data?.searches.find((row) => row.id === saved?.search_id);
  if (saved && savedRow && importUnderWay(savedRow)) setSaved(null);

  const canReview = data?.can_review ?? false;
  const openPaste = () => {
    setSaved(null);
    guard.open('paste');
  };
  const runAgain = (query: string) => {
    setSaved(null);
    guard.open('paste', () => setBox(({load}) => ({text: query, seed: query, load: load + 1})));
  };

  useSetHeaderActions(
    canReview ? (
      <Button variant="outline" size="sm" className="shrink-0" title={t('search', 'pasteOpen')} onClick={openPaste}>
        <ClipboardPaste className="h-3.5 w-3.5 @[46.25rem]/headerbar:mr-1.5" strokeWidth={1.5} aria-hidden="true" />
        <span className="sr-only @[46.25rem]/headerbar:not-sr-only">{t('search', 'pasteOpen')}</span>
      </Button>
    ) : null,
  );

  useEffect(() => {
    if (!toFocus) return;
    const row = root.current?.querySelector<HTMLElement>(`[data-search-id="${toFocus}"]`);
    if (!row) return;
    row.focus();
    setToFocus(null);
  }, [toFocus, data]);

  return (
    <div ref={root} className="space-y-3 p-2 text-[13px]">
      {canReview && (panel === 'paste' || unsaved) && (
        <PastePubmedPanel
          key={box.load}
          projectId={projectId}
          text={box.text}
          onTextChange={(text) => setBox((current) => ({...current, text}))}
          onSaved={(started) => {
            setSaved(started);
            setToFocus(started.search_id);
            guard.done();
          }}
          onClose={guard.close}
        />
      )}
      {saved?.import_status === 'failed' && (
        <p role="status" className="max-w-[36em] text-foreground">
          {t('search', 'savedNotStarted')}
        </p>
      )}
      {data ? (
        <>
          {/* The rows on screen are the last good read: say that the latest one failed. */}
          {isError && (
            <div role="alert" className="flex flex-wrap items-center gap-x-2 text-destructive">
              <p>{t('search', 'loadErrorTitle')}</p>
              <Button variant="ghost" size="xs" onClick={() => void refetch()}>
                {t('search', 'retry')}
              </Button>
            </div>
          )}
          {!data.can_review && <p className="max-w-[36em] text-muted-foreground">{t('search', 'readOnly')}</p>}
          {data.searches.length === 0 ? (
            <div className="max-w-[36em] py-6">
              <h2 className="font-medium text-foreground">{t('search', 'emptyTitle')}</h2>
              <p className="text-muted-foreground">{t('search', 'emptyBody')}</p>
              {data.can_review && (
                <Button variant="outline" size="sm" className="mt-3" onClick={openPaste}>
                  {t('search', 'pasteOpen')}
                </Button>
              )}
            </div>
          ) : (
            <SearchList
              searches={data.searches}
              actions={{
                projectId,
                onRunAgain: data.can_review ? runAgain : undefined,
                onRetry: () => setSaved(null),
              }}
            />
          )}
        </>
      ) : isError ? (
        <ErrorState
          title={t('search', 'loadErrorTitle')}
          message={t('search', 'loadErrorMessage')}
          onRetry={() => void refetch()}
        />
      ) : (
        <SearchListSkeleton />
      )}
    </div>
  );
}
