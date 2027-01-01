/**
 * The full text of a record: a head of one or two lines, then the PDF, which has the rest of the page
 * and scrolls by itself. Mounted anew for each record, so its viewer starts at the first page. The head
 * stays the same element when a PDF arrives or goes: it may have the focus.
 *
 * The title is cut to one line and opens on a click; a screen reader always has the whole of it.
 */
import {useImperativeHandle, useState, type MouseEvent, type ReactNode, type Ref, type RefObject} from 'react';
import type {StoreApi} from 'zustand';

import {ArticleDocumentsBody} from '@/components/articles/ArticleDocumentsBody';
import {RunPdfContent} from '@/components/runs/RunPdfContent';
import {cn} from '@/lib/utils';
import {createViewerStore, type ViewerState} from '@/pdf-viewer/core';
import type {ScreeningAssignmentRead} from '@/services/screeningService';

import {FullTextFileNotice} from '../FullTextFileNotice';
import {MarkedText} from '../terms/MarkedText';
import {authorsText} from '../title/RecordDetails';
import {NoPdf, type AddPdf} from './NoPdf';

interface FullTextBodyProps {
  projectId: string;
  read: ScreeningAssignmentRead;
  hasPdf: boolean;
  /** Whether the person may ask for the text of the PDF to be read again. */
  canRetry: boolean;
  /** What the person answered at title/abstract, in words. */
  titleAnswer: ReactNode;
  /** The panel would cover the page: only the title stands over the PDF, the rest is in Abstract and details. */
  isNarrow: boolean;
  /** The reason is asked. On a narrow page the list has the room of the title. */
  asked: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** The store of the viewer, for a find from outside it. */
  viewerRef: Ref<StoreApi<ViewerState>>;
  /** How many records wait: beside the title over a PDF, else over it. */
  left?: string;
  /** One sentence over the text. */
  said?: string | null;
  /** Without a PDF, where the bar does not hold it. */
  addPdf?: AddPdf;
  /** Without a PDF, under the abstract. */
  children?: ReactNode;
}

export function FullTextBody({
  projectId,
  read,
  hasPdf,
  canRetry,
  titleAnswer,
  isNarrow,
  asked,
  headingRef,
  viewerRef,
  left,
  said,
  addPdf,
  children,
}: FullTextBodyProps) {
  const {article} = read;
  const [store] = useState(() => createViewerStore());
  useImperativeHandle(viewerRef, () => store, [store]);
  const [isWhole, setIsWhole] = useState(false);
  const authors = hasPdf ? authorsText(article.authors) : null;
  const hasLine = !(hasPdf && isNarrow) && (authors !== null || titleAnswer !== null);

  /** The click that ends a selection leaves the title as it was; the first of a double one has turned it. */
  const onTitleClick = ({detail}: MouseEvent) => {
    if (getSelection()?.isCollapsed !== false) setIsWhole(!isWhole);
    else if (detail > 1) setIsWhole(true);
  };

  return (
    <div className={cn('flex flex-col', hasPdf && 'h-full')}>
      <div
        className={cn(
          'flex shrink-0 flex-col',
          hasPdf ? 'gap-0.5 border-b border-border/40 px-4 py-2' : 'gap-1 px-4 pt-4 min-[50rem]:px-6 min-[50rem]:pt-6',
          isNarrow && asked && 'sr-only',
        )}
      >
        <div className={cn('flex min-w-0', hasPdf ? 'items-baseline gap-3' : 'flex-col gap-1')}>
          {left && (
            <p className={cn('shrink-0 text-[13px] text-muted-foreground tabular-nums', hasPdf && 'order-last ml-auto')}>{left}</p>
          )}
          {/* Only what a pointer sees changes: a control here would take the keys that answer. */}
          {/* eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions */}
          <h2
            ref={headingRef}
            tabIndex={-1}
            onClick={onTitleClick}
            className={cn(
              'font-semibold leading-snug text-foreground outline-hidden wrap-anywhere',
              hasPdf ? 'min-w-0 text-base' : 'max-w-[36rem] text-xl',
              hasPdf && !isWhole && 'truncate',
            )}
          >
            <MarkedText text={article.title} source="title" />
          </h2>
        </div>
        {hasLine && (
          <p className="flex min-w-0 gap-x-3 text-[13px] text-muted-foreground">
            {authors && <span className="truncate">{authors}</span>}
            {titleAnswer && <span className="shrink-0">{titleAnswer}</span>}
          </p>
        )}
      </div>
      {said && (
        <p className={cn('shrink-0 px-4 py-2 text-[13px] text-foreground', !hasPdf && 'min-[50rem]:px-6', isNarrow && asked && 'hidden')}>
          {said}
        </p>
      )}
      <div className="px-4 py-2 empty:hidden">
        <FullTextFileNotice
          articleId={article.id}
          canRetry={canRetry}
          notRetrieved={read.outcome?.decision === 'not_retrieved'}
        />
      </div>
      {hasPdf ? (
        <div className="min-h-0 flex-1">
          <ArticleDocumentsBody projectId={projectId} articleId={article.id} canAttach={false} mainOnly>
            {() => (
              <RunPdfContent
                articleId={article.id}
                projectId={projectId}
                store={store}
                onFocusFreed={() => headingRef.current?.focus()}
                quiet
              />
            )}
          </ArticleDocumentsBody>
        </div>
      ) : (
        <NoPdf article={article} {...addPdf}>
          {children}
        </NoPdf>
      )}
    </div>
  );
}
