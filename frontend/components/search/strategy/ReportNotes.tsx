/**
 * What only the report of the search needs, in one block that folds. It opens by itself for a
 * first note and never closes by itself; what is typed in it stays while it is closed.
 */
import {useId, useState, type Ref} from 'react';

import {FieldHint} from '@/components/patterns/FieldHint';
import {BLOCK} from '@/components/search/strategy/block';
import {FOLD, FoldMark, NoteRow, NoteState} from '@/components/search/strategy/NoteRow';
import {isEarlierReview, PeerReview} from '@/components/search/strategy/PeerReview';
import {ReusedSources} from '@/components/search/strategy/ReusedSources';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import type {OnUnfinished} from '@/hooks/search/useUnfinished';
import {useUnfinishedInside} from '@/hooks/search/useUnfinishedInside';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import type {StrategyRead} from '@/services/strategyService';

interface ReportNotesProps {
  document: StrategyDocument;
  /** The version of the strategy the document stands on. */
  saved: StrategyRead | null;
  unsaved: boolean;
  canReview: boolean;
  /** A conflict waits for its answer. */
  locked: boolean;
  onEdit: StrategyDraft['edit'];
  onUnfinished: OnUnfinished;
  /** Where the editor of a text strategy draws its note on limits, which it saves with the query. */
  limitsRef: Ref<HTMLDivElement>;
}

function reviewState(document: StrategyDocument, saved: StrategyRead | null): string {
  const review = document.peer_review;
  if (!review) return t('strategy', 'none');
  if (isEarlierReview(review, saved)) return t('strategy', 'reviewedEarlier');
  return t('strategy', 'reviewBy').replace('{{name}}', () => review.name);
}

export function ReportNotes(props: ReportNotesProps) {
  const {document, saved, unsaved, canReview, locked, onEdit, onUnfinished, limitsRef} = props;
  const id = useId();
  const sources = document.reused.length;
  const limitsNoted = document.mode === 'text' && Boolean(document.limits_note?.trim());
  const noted = limitsNoted || sources > 0 || Boolean(document.peer_review);
  const [open, setOpen] = useState(noted);
  const [wasNoted, setWasNoted] = useState(noted);
  if (noted !== wasNoted) {
    setWasNoted(noted);
    if (noted) setOpen(true);
  }
  const inside = useUnfinishedInside(onUnfinished);
  const name = t('strategy', 'notes');

  return (
    <section aria-labelledby={`${id}-title`} className={BLOCK}>
      <div className="flex min-h-7 items-center gap-1">
        <h2 className="min-w-0">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-body`}
            aria-describedby={`${id}-state`}
            className={FOLD}
            onClick={() => setOpen((shown) => !shown)}
          >
            <FoldMark open={open} />
            <span id={`${id}-title`}>{name}</span>
          </button>
        </h2>
        <FieldHint label={name} hint={t('strategy', 'notesHint')} />
        <NoteState id={`${id}-state`}>{t('strategy', !open && inside.unfinished ? 'notFinished' : 'notesState')}</NoteState>
      </div>
      <div id={`${id}-body`} hidden={!open} data-prints={noted || undefined} className="pt-2">
        {document.mode === 'text' && (canReview || limitsNoted) && (
          <NoteRow
            name={t('strategy', 'textLimits')}
            hint={t('strategy', 'textLimitsHint')}
            state={t('strategy', limitsNoted ? 'noted' : 'notNoted')}
            noted={limitsNoted}
            onUnfinished={inside.onUnfinished}
          >
            {() => <div ref={limitsRef} />}
          </NoteRow>
        )}
        {(canReview || sources > 0) && (
          <NoteRow
            name={t('strategy', 'reused')}
            hint={t('strategy', 'reusedHint')}
            state={
              sources === 0
                ? t('strategy', 'none')
                : sources === 1
                  ? t('strategy', 'sourcesOne')
                  : fill(t('strategy', 'sourcesMany'), {n: sources})
            }
            noted={sources > 0}
            onUnfinished={inside.onUnfinished}
          >
            {(row) => (
              <ReusedSources
                // Not remounted with a new version: a source half written is the person's own over any of them.
                document={document}
                canReview={canReview}
                locked={locked}
                onEdit={onEdit}
                {...row}
              />
            )}
          </NoteRow>
        )}
        <NoteRow
          name={t('strategy', 'review')}
          hint={t('strategy', 'reviewHint')}
          state={reviewState(document, saved)}
          noted={Boolean(document.peer_review)}
          onUnfinished={inside.onUnfinished}
        >
          {(row) => (
            <PeerReview
              // As the sources: a review half written stays over any version.
              document={document}
              saved={saved}
              unsaved={unsaved}
              canReview={canReview}
              locked={locked}
              onEdit={onEdit}
              {...row}
            />
          )}
        </NoteRow>
      </div>
    </section>
  );
}
