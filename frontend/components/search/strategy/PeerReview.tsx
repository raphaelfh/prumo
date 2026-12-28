/**
 * The peer review of the strategy, one record that keeps the query it is about, and the text to
 * send to who reviews it. The form keeps what it was opened on: a review or a query that is
 * another by the time of Save is shown first, never written over unseen.
 */
import {hashKey} from '@tanstack/react-query';
import {useId, useLayoutEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';

import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {SECTION_HEADING} from '@/components/ui/typography';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {sameQuery} from '@/lib/protocol/searchState';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import {reviewText} from '@/lib/search/reviewText';
import {localToday} from '@/lib/search/sources';
import {
  documentToSave,
  nameProblem,
  oneLine,
  withPeerReview,
  type StrategyDocument,
} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';
import type {StrategyRead} from '@/services/strategyService';

type Review = NonNullable<StrategyDocument['peer_review']>;

/** The bound of the server. */
const MAX_NOTE_LENGTH = 1_000;

interface Written {
  name: string;
  /** `YYYY-MM-DD`; empty while it is not whole. */
  date: string;
  note: string;
}

interface Form {
  kind: 'edit' | 'new';
  /** What it was opened on, or what was on screen when Save last said that it had changed. */
  on: {saved: StrategyRead | null; review: Review | null};
  start: Written;
  written: Written;
  problems: {name: boolean; date: boolean};
  /** What Save found changed: nothing was written. */
  news: ('reviewChanged' | 'reviewGone' | 'reviewQueryChanged')[];
}

const NO_PROBLEMS = {name: false, date: false};
const sameReview = (a: Review | null, b: Review | null) => hashKey([a]) === hashKey([b]);
/** A year of five digits, which the box takes, would pass for an earlier date. */
const isPastDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date) && date <= localToday();

interface PeerReviewProps {
  document: StrategyDocument;
  /** The version of the strategy the document stands on. */
  saved: StrategyRead | null;
  unsaved: boolean;
  canReview: boolean;
  /** A conflict waits for its answer. */
  locked: boolean;
  onEdit: StrategyDraft['edit'];
  onUnfinished: OnUnfinished;
}

export function PeerReview(props: PeerReviewProps) {
  const {document, saved, unsaved, canReview, locked, onEdit, onUnfinished} = props;
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const formBox = useRef<HTMLFormElement>(null);
  const mainButton = useRef<HTMLButtonElement>(null);
  const newButton = useRef<HTMLButtonElement>(null);
  const [form, setForm] = useState<Form | null>(null);
  const {copied, copy} = useCopyToClipboard();

  // As the server stores it: the person's own save changes nothing in it.
  const review = documentToSave(document).peer_review ?? null;
  const earlier = review !== null && saved !== null && !sameQuery(review.query_text, saved.query_text);
  // A server that does not send the key refuses a version 2, and with it every later save.
  const canRecord = canReview && (saved === null || saved.protocol_fields !== undefined);
  const shown = canRecord ? form : null;
  useUnfinished(shown !== null && hashKey([shown.written]) !== hashKey([shown.start]), onUnfinished);

  const opened = shown !== null;
  // The browser shows only the box that takes the focus, the rest of the form under the bar.
  useLayoutEffect(() => {
    if (opened && section.current) scrollIntoPane(section.current, 'nearest');
  }, [opened]);

  /** Why the saved query cannot be reviewed or copied yet. */
  const wait =
    unsaved || !saved
      ? t('strategy', 'runClosedUnsaved')
      : saved.query_text.trim() === ''
        ? t('protocolSearch', 'offEmpty')
        : null;
  // An edit keeps the query of its review; anything else is about the present one.
  const keptQuery = shown?.kind === 'edit' ? review?.query_text : undefined;
  /** Nothing recorded and nothing open: one line. */
  const bare = review === null && !opened;
  const formWaits = keptQuery === undefined && wait !== null;

  const openForm = (kind: Form['kind']) => {
    const start =
      kind === 'edit' && review
        ? {name: review.name, date: review.reviewed_on, note: review.note ?? ''}
        : {name: '', date: localToday(), note: ''};
    setForm({kind, on: {saved, review}, start, written: start, problems: NO_PROBLEMS, news: []});
  };
  const write = (change: Partial<Written>) =>
    setForm(
      (now) =>
        now && {
          ...now,
          written: {...now.written, ...change},
          problems: {
            name: now.problems.name && change.name === undefined,
            date: now.problems.date && change.date === undefined,
          },
        },
    );
  /** Back to the button that opened it, or once that has gone to the one that stays. */
  const close = (kind: Form['kind']) => {
    flushSync(() => setForm(null));
    ((kind === 'new' && newButton.current) || mainButton.current)?.focus();
  };

  const save = () => {
    if (!shown || locked || formWaits) return;
    const {kind, on, written} = shown;
    const problems = {name: nameProblem(written.name) !== null, date: !isPastDate(written.date)};
    if (problems.name || problems.date) {
      flushSync(() => setForm({...shown, problems, news: []}));
      formBox.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    const present = saved?.query_text ?? '';
    const news: Form['news'] = [];
    if (!sameReview(on.review, review)) news.push(review ? 'reviewChanged' : 'reviewGone');
    if (keptQuery === undefined && !sameQuery(on.saved?.query_text ?? '', present)) news.push('reviewQueryChanged');
    if (news.length > 0) {
      // Under an edit the query was not looked at: should its review go, the change is still to be said.
      setForm({...shown, on: {saved: keptQuery === undefined ? saved : on.saved, review}, problems, news});
      return;
    }
    // Stripped as it is sent.
    const {name, date, note} = written;
    const next = withPeerReview(document, {name, reviewed_on: date, note, query_text: keptQuery ?? present});
    if (onEdit(next)) close(kind);
  };

  const waitId = `${id}-wait`;
  const describe = (about: keyof Form['problems']) => ({
    'aria-invalid': shown?.problems[about] ?? false,
    'aria-describedby': shown?.problems[about] ? `${id}-${about}-problem` : undefined,
  });
  const problem = (about: keyof Form['problems'], key: 'needReviewer' | 'needReviewDate') =>
    shown?.problems[about] && (
      <p id={`${id}-${about}-problem`} role="alert" className="text-destructive">
        {t('strategy', key)}
      </p>
    );

  return (
    <section
      ref={section}
      aria-labelledby={`${id}-title`}
      // With nothing in it, one line: the title, None and the button.
      className={cn('max-w-[36em] gap-2', bare ? 'flex flex-wrap items-center' : 'grid')}
    >
      <h2 id={`${id}-title`} className={cn(SECTION_HEADING, 'min-w-0 flex-1')}>
        {t('strategy', 'review')}
      </h2>
      {bare && <p className="text-muted-foreground">{t('strategy', 'none')}</p>}
      {!bare && canRecord && <p className="text-muted-foreground">{t('strategy', 'reviewHelp')}</p>}
      {review && (
        <div>
          <p className="text-foreground">
            {t('strategy', 'reviewedBy')
              .replace('{{date}}', formatCalendarDate(review.reviewed_on))
              .replace('{{name}}', () => review.name)}
          </p>
          {review.note && <p className="whitespace-pre-wrap text-foreground">{review.note}</p>}
          {earlier && <p className="text-muted-foreground">{t('strategy', 'reviewedEarlier')}</p>}
        </div>
      )}
      {canRecord && !shown && (
        <div className="flex flex-wrap items-center gap-2">
          <Button
            ref={mainButton}
            variant="outline"
            size="sm"
            disabled={locked}
            // Not disabled while it waits: it can hold the focus.
            aria-disabled={!review && !saved}
            aria-describedby={!review && !saved ? waitId : undefined}
            onClick={() => {
              if (review || saved) openForm(review ? 'edit' : 'new');
            }}
          >
            {t('strategy', review ? 'editReview' : 'addReview')}
          </Button>
          {earlier && (
            <Button ref={newButton} variant="outline" size="sm" disabled={locked} onClick={() => openForm('new')}>
              {t('strategy', 'newReview')}
            </Button>
          )}
          {review && (
            <Button
              variant="ghost"
              size="sm"
              disabled={locked}
              onClick={() => {
                // Before the edit: this button goes with the review.
                mainButton.current?.focus();
                onEdit(withPeerReview(document, null));
              }}
            >
              {t('strategy', 'removeReview')}
            </Button>
          )}
        </div>
      )}
      {shown && (
        <form
          ref={formBox}
          // Our own sentence is said, not the browser's.
          noValidate
          aria-labelledby={`${id}-title`}
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <div className="grid gap-2">
            <Label htmlFor={`${id}-name`}>{t('strategy', 'reviewer')}</Label>
            <Input
              id={`${id}-name`}
              {...describe('name')}
              autoFocus
              size="sm"
              placeholder={t('strategy', 'reviewerHint')}
              readOnly={locked}
              value={shown.written.name}
              onChange={(event) => write({name: oneLine(event.target.value)})}
            />
            {problem('name', 'needReviewer')}
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-date`}>{t('strategy', 'reviewedOn')}</Label>
            <Input
              id={`${id}-date`}
              {...describe('date')}
              type="date"
              size="sm"
              max={localToday()}
              readOnly={locked}
              value={shown.written.date}
              onChange={(event) => write({date: event.target.value})}
            />
            {problem('date', 'needReviewDate')}
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-note`}>{t('strategy', 'reviewNote')}</Label>
            <Textarea
              id={`${id}-note`}
              size="sm"
              maxLength={MAX_NOTE_LENGTH}
              placeholder={t('strategy', 'reviewNoteHint')}
              readOnly={locked}
              value={shown.written.note}
              onChange={(event) => write({note: event.target.value.replaceAll('\u0000', '')})}
            />
          </div>
          {shown.news.length > 0 && (
            <div role="alert" className="text-destructive">
              {shown.news.map((key) => (
                <p key={key}>{t('strategy', key)}</p>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              disabled={locked}
              aria-disabled={formWaits}
              // Said once, beside *Copy for review*, which waits for the same.
              aria-describedby={formWaits ? waitId : undefined}
            >
              {t('strategy', 'saveReview')}
            </Button>
            <Button variant="ghost" size="sm" type="button" onClick={() => close(shown.kind)}>
              {t('common', 'cancel')}
            </Button>
          </div>
        </form>
      )}
      {bare && canRecord && !saved && (
        <p id={waitId} className="basis-full text-muted-foreground">
          {wait}
        </p>
      )}
      {/* On the line of the title only for who cannot record a review: there is nothing to open. */}
      {(!bare || !canRecord) && (
        <div className="relative flex flex-wrap items-center gap-x-2">
          <Button
            variant="outline"
            size="sm"
            aria-disabled={wait !== null}
            aria-describedby={wait !== null ? waitId : undefined}
            onClick={() => {
              if (saved && wait === null) void copy(reviewText(document, saved.query_text));
            }}
          >
            {t('strategy', 'copyForReview')}
          </Button>
          {wait !== null && (
            <p id={waitId} className="text-muted-foreground">
              {wait}
            </p>
          )}
          <span role="status" className="text-muted-foreground empty:sr-only">
            {copied ? t('strategy', 'copied') : ''}
          </span>
        </div>
      )}
    </section>
  );
}
