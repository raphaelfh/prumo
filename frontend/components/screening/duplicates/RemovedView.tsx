/**
 * The records removed as duplicates, for the screen's side panel: newest first, a page at a
 * time, each with **Restore**. "Restored" and its **Undo** stand by the list's heading,
 * because on a phone this view covers the answer bar. The screen owns the two writes, so
 * its own buttons and keys wait with them, and it says what they did.
 */
import {useLayoutEffect, useRef, useState} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useDuplicateRemoved, type useDuplicateRestore, type useDuplicateUndo} from '@/hooks/screening/useDuplicateGroups';
import {useRecordSource} from '@/hooks/screening/useRecordSource';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {duplicatesErrorMessage} from '@/lib/duplicates/errors';
import {shortDay} from '@/lib/duplicates/groups';
import type {DuplicateRemovedRead} from '@/services/duplicateGroupsService';

type Removed = DuplicateRemovedRead['items'][number];

const RULE_LABEL = {pmid: 'samePmid', doi_title: 'sameDoi', title: 'sameTitle'} as const;
const TOUCH = '[@media(pointer:coarse)]:min-h-11';

const why = ({rule, removed_by_name: name}: Removed) =>
  rule ? t('duplicates', RULE_LABEL[rule]) : (name ?? t('duplicates', 'removedByPerson'));

const restoreId = (articleId: string) => `restore-duplicate-${articleId}`;

interface RemovedViewProps {
  projectId: string;
  /** The view is on screen: hidden, it asks for nothing. */
  shown: boolean;
  restore: ReturnType<typeof useDuplicateRestore>;
  undo: ReturnType<typeof useDuplicateUndo>;
  /** Another write of the screen is on its way. */
  busy: boolean;
  /** False when a write is already on its way; `done` ends the one it let through. */
  start: () => boolean;
  done: () => void;
  onNews: (text: string) => void;
}

export function RemovedView({projectId, shown, restore, undo, busy, start, done, onNews}: RemovedViewProps) {
  const removed = useDuplicateRemoved(projectId, shown);
  const sourceOf = useRecordSource(projectId);
  // A record removed meanwhile pushes one already read onto the next page.
  const items = [
    ...new Map(removed.data?.pages.flatMap((page) => page.items).map((item) => [item.article_id, item])).values(),
  ];
  const [restored, setRestored] = useState<{text: string; verdictId?: string} | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  // The row a Restore takes away, and the one that gets the focus once it is gone.
  const pendingRef = useRef<{gone: string; next: string | undefined} | null>(null);

  const viewRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  // How many rows stood when Show more was pressed: the next one gets the focus.
  const shownRef = useRef<number | null>(null);

  // Any write of the screen turns the buttons here off, and a button that is off loses the focus.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (busy && active?.matches(':disabled') && viewRef.current?.contains(active)) {
      headingRef.current?.focus({preventScroll: true});
    }
  }, [busy]);

  useLayoutEffect(() => {
    const from = shownRef.current;
    if (from === null || items.length <= from) return;
    shownRef.current = null;
    if (document.activeElement !== moreRef.current && document.activeElement !== document.body) return;
    document.getElementById(restoreId(items[from].article_id))?.focus();
  });

  useLayoutEffect(() => {
    const pending = pendingRef.current;
    if (!pending || busy || items.some((item) => item.article_id === pending.gone)) return;
    pendingRef.current = null;
    // The reader may have moved on.
    if (document.activeElement !== headingRef.current && document.activeElement !== document.body) return;
    const next = pending.next ? document.getElementById(restoreId(pending.next)) : null;
    (next ?? headingRef.current)?.focus();
  });

  const showMore = () => {
    if (removed.isFetchingNextPage) return;
    shownRef.current = items.length;
    void removed.fetchNextPage().then(({isFetchNextPageError}) => {
      if (isFetchNextPageError) shownRef.current = null;
    });
  };
  const say = (text: string, verdictId?: string) => {
    setRestored({text, verdictId});
    onNews(text);
  };
  const putBack = (index: number) => {
    if (!start()) return;
    const gone = items[index].article_id;
    pendingRef.current = {gone, next: items[index + 1]?.article_id};
    headingRef.current?.focus({preventScroll: true});
    setRestored(null);
    restore.mutate(gone, {
      onSuccess: ({verdict_id: verdictId}) => {
        done();
        say(t('duplicates', 'restored'), verdictId);
      },
      onError: (error) => {
        done();
        if (error.code !== 'DUPLICATE_NOT_REMOVED') pendingRef.current = null;
        say(duplicatesErrorMessage(error));
      },
    });
  };
  const takeBack = (verdictId: string) => {
    if (!start()) return;
    headingRef.current?.focus({preventScroll: true});
    undo.mutate(
      {verdictIds: [verdictId]},
      {
        onSuccess: () => {
          done();
          say(t('duplicates', 'undone'));
        },
        onError: (error) => {
          done();
          say(duplicatesErrorMessage(error), error.code === 'DUPLICATE_UNDO_CLOSED' ? undefined : verdictId);
        },
      },
    );
  };

  let body;
  if (removed.data) {
    body = (
      <>
        {items.length === 0 ? (
          <p className="text-muted-foreground">{t('duplicates', 'nothingRemoved')}</p>
        ) : (
          <ul className="flex flex-col divide-y divide-border/40">
            {items.map((item, index) => (
              <li key={item.article_id} className="flex items-start gap-2 py-2">
                <div className="mr-auto min-w-0">
                  <p id={`removed-duplicate-${item.article_id}`} className="break-words text-foreground">
                    {item.title}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {[sourceOf(item.article_id, item.ingestion_source), why(item), shortDay(item.removed_at)].join(' · ')}
                  </p>
                </div>
                <Button
                  id={restoreId(item.article_id)}
                  aria-describedby={`removed-duplicate-${item.article_id}`}
                  variant="outline"
                  size="sm"
                  className={TOUCH}
                  disabled={busy}
                  onClick={() => putBack(index)}
                >
                  {t('duplicates', 'restore')}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {removed.isFetchNextPageError && (
          <p className="text-muted-foreground">{duplicatesErrorMessage(removed.error)}</p>
        )}
        {removed.hasNextPage && (
          <Button
            ref={moreRef}
            variant="ghost"
            size="sm"
            className={TOUCH}
            aria-disabled={removed.isFetchingNextPage}
            onClick={showMore}
          >
            {t('duplicates', 'showMore')}
          </Button>
        )}
      </>
    );
  } else if (removed.isError) {
    const forbidden = removed.error instanceof ApiError && removed.error.status === 403;
    body = (
      <ErrorState
        title={t('duplicates', 'removedLoadError')}
        message={duplicatesErrorMessage(removed.error)}
        onRetry={forbidden ? undefined : () => void removed.refetch()}
      />
    );
  } else {
    body = (
      <section aria-busy="true" aria-label={t('duplicates', 'removedLoading')} className="flex flex-col gap-2">
        <Skeleton className="h-10 w-full" />
        <Skeleton className="h-10 w-full" />
      </section>
    );
  }

  const verdictId = restored?.verdictId;
  return (
    <div ref={viewRef} className="flex flex-col gap-2 p-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-2">
        <h3
          ref={headingRef}
          tabIndex={-1}
          className="mr-auto rounded-md font-semibold text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t('duplicates', 'removedHeading')}
        </h3>
        {restored && <span className="text-muted-foreground">{restored.text}</span>}
        {verdictId && (
          <Button variant="ghost" size="sm" className={TOUCH} disabled={busy} onClick={() => takeBack(verdictId)}>
            {t('duplicates', 'undo')}
          </Button>
        )}
      </div>
      {body}
    </div>
  );
}
