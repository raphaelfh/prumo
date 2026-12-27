/**
 * The page of one title/abstract record, for the queue and for a record opened by its address: the
 * text with its details, Criteria and the other panel views, the note, and the answer bar that
 * closes it. The caller says what the bar offers and what became of an answer.
 *
 * The focus goes to the title of each record that opens, or to Retry when its answer was not saved,
 * unless the person is in the panel, Criteria or the note. The live region is `Announcer`.
 */
import {Keyboard, ListChecks} from 'lucide-react';
import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref} from 'react';
import {useSearchParams} from 'react-router';

import {SidePanel, type SidePanelView} from '@/components/layout/SidePanel';
import {Button} from '@/components/ui/button';
import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useIsPanelCover} from '@/hooks/use-mobile';
import {isDialogOpen} from '@/hooks/useKeyboardShortcuts';
import {useSidePanel} from '@/hooks/useSidePanel';
import {t} from '@/lib/copy';
import type {AnswerQueueState} from '@/lib/screening/answerQueue';
import {answerErrorMessage, answerFailure} from '@/lib/screening/errors';
import {lastRecord} from '@/lib/screening/home';
import {PLACE_PARAMS} from '@/lib/screening/place';
import {recordName} from '@/lib/screening/recordMeta';
import type {ScreeningAssignmentRead, ScreeningConfigRead, ScreeningRecordsRead} from '@/services/screeningService';

import {AiSuggestionPanel} from '../AiSuggestionPanel';
import {NoteField, useDecisionNoteForm} from '../DecisionNote';
import {LoadingState, RecordHeading} from '../ScreeningParts';
import {SetupButton} from '../SetupButton';
import {StructuredAbstract} from '../StructuredAbstract';
import {AnswerBar, type AnswerBarProps} from './AnswerBar';
import type {Answer} from './AnswerMark';
import {CriteriaView} from './CriteriaView';
import {KeysView} from './KeysView';
import {RecordDetails} from './RecordDetails';

const CRITERIA_VIEW = 'criteria';
const SETUP_VIEW = 'setup';
const KEYS_VIEW = 'keys';

export interface RecordScreenProps {
  projectId: string;
  config: ScreeningConfigRead;
  /** The panel views of the tab, Setup (`setup`) among them; Criteria and Keys are this screen's own. */
  views: SidePanelView[];
}

/** The last record as `LastRecord` names it. The answer on its way is the last one, before the list knows it. */
export function lastAnswered(
  data: Pick<ScreeningRecordsRead, 'rows' | 'undoable'> | undefined,
  given: AnswerQueueState['given'],
) {
  if (given) {
    const {record, decision} = given;
    return {name: record.name, articleId: record.articleId, answer: decision as Answer, undo: true};
  }
  const last = data ? lastRecord(data.rows, data.undoable) : null;
  return (
    last && {
      name: recordName(last.row.first_author, last.row.publication_year, last.row.title),
      articleId: last.row.article_id,
      answer: last.row.my_decision as Answer,
      undo: last.undo,
    }
  );
}

/** What both record screens stand on: the queue, the list, the panel, the last record and the way to another address. */
export function useRecordScreen({projectId, config, views}: RecordScreenProps) {
  const [, setSearchParams] = useSearchParams();
  const {queue, state} = useAnswerQueue(projectId, 'title_abstract');
  const records = useScreeningRecords(projectId, 'title_abstract', true);
  const cover = useIsPanelCover();
  const panel = useSidePanel('screening-record', {start: CRITERIA_VIEW, openFirst: true});

  const isOpen = (view: string) => panel.open && panel.view === view;
  const toggleView = (view: string) => (isOpen(view) ? panel.close() : panel.show(view));

  const allViews: SidePanelView[] = [
    {
      id: CRITERIA_VIEW,
      label: t('screeningRead', 'criteria'),
      icon: ListChecks,
      inPage: true,
      content: (
        <div className="p-3">
          <Criteria inclusion={records.data?.inclusion_criteria} exclusion={config.exclusion_reasons} />
        </div>
      ),
    },
    ...views,
    {id: KEYS_VIEW, label: t('screeningRead', 'keysView'), icon: Keyboard, shortcut: ['?'], content: <KeysView />},
  ];
  const openView = panel.open && !isOpen(CRITERIA_VIEW) ? allViews.find(({id}) => id === panel.view) : undefined;

  /** Another address of Screening: the record, queue and filter of this one are dropped. */
  const go = (view: string, extra: Record<string, string> = {}, options?: {replace?: boolean; state?: unknown}) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      PLACE_PARAMS.forEach((name) => next.delete(name));
      next.set('screeningTab', view);
      Object.entries(extra).forEach(([name, value]) => next.set(name, value));
      return next;
    }, options);

  const lastShown = lastAnswered(records.data, state.given);

  return {
    config,
    queue,
    state,
    records,
    cover,
    panel,
    allViews,
    /** The name of the view that makes the answer keys wait. */
    openView: openView?.label ?? null,
    isOpen,
    toggleView,
    toggleKeys: () => toggleView(KEYS_VIEW),
    go,
    lastShown,
  };
}

interface RecordFrameProps {
  screen: ReturnType<typeof useRecordScreen>;
  /** Null until its text is there. */
  read: ScreeningAssignmentRead | null;
  /** What did not load, in the place of the text. `focus`: Retry takes the focus. */
  unread?: {text: string; focus?: boolean; onRetry: () => void};
  /** Changes each time a record opens or comes back: then the focus moves, and an opened empty note closes. */
  turn: number;
  /** Under the text. */
  children?: ReactNode;
  /**
   * Left out where the record takes no answer. `closed`: its answer is being saved and another record
   * may open, whose answer keys would get what is typed. `onTyping`: whether the field has the focus.
   */
  note?: {id: string; text: string; closed: boolean; onTyping?: (typing: boolean) => void};
  bar: Pick<AnswerBarProps, 'answers' | 'refusal' | 'waits' | 'saving'>;
  /** The answer that is not saved. No `error`: `reason` says why. */
  notSaved?: {record?: string; error?: unknown; reason?: string; onRetry?: () => void};
  /** What the person decides on, when `line` holds it: it stays in sight while the line says "Not saved". */
  decidesOn?: ReactNode;
  /** What the bar's line holds with nothing to say. */
  line: ReactNode;
}

export function RecordFrame({screen, read, unread, turn, children, note, bar, notSaved, decidesOn, line}: RecordFrameProps) {
  const {config, queue, state, records, cover, panel, allViews, isOpen, toggleView} = screen;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);

  const reloads = read === null && unread?.focus === true;
  const shown = read !== null || reloads ? turn : null;
  useLayoutEffect(() => {
    if (shown === null || isDialogOpen()) return;
    const active = document.activeElement;
    const keeps = [noteRef.current, sheetRef.current, document.getElementById(panel.id)];
    if (keeps.some((place) => place?.contains(active))) return;
    (retryRef.current ?? reloadRef.current ?? headingRef.current)?.focus();
  }, [shown, reloads, panel.id]);

  // The turn at which the person opened the note: the next record does not start in its field.
  const [noteTurn, setNoteTurn] = useState<number | null>(null);
  const noteOpen = note !== undefined && (noteTurn === turn || note.text !== '');
  const toggleNote = () => {
    if (!noteOpen) setNoteTurn(turn);
    // A written note is sent, so it stays in sight.
    else if (note.text === '') setNoteTurn(null);
    else noteRef.current?.querySelector('textarea')?.focus();
  };
  const writeNote = (text: string) => {
    if (!note) return;
    // Emptied, the field stays while the person is in it.
    setNoteTurn(turn);
    queue.keepNote(note.id, text);
  };

  let body: ReactNode = <LoadingState />;
  if (read) {
    body = (
      <Reading read={read} headingRef={headingRef}>
        {children}
      </Reading>
    );
  } else if (unread) body = <NotRead ref={reloadRef} text={unread.text} onRetry={unread.onRetry} />;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <SetupButton open={isOpen(SETUP_VIEW)} onToggle={() => toggleView(SETUP_VIEW)} />
      {state.loaded && state.listStale && (
        <div className="shrink-0 border-b border-border/40">
          <NotRead
            text={t('screeningRead', 'listNotRead')}
            onRetry={() =>
              void records.refetch().then(({isSuccess}) => {
                // The button goes with the line.
                if (isSuccess) headingRef.current?.focus();
              })
            }
          />
        </div>
      )}
      <div className="@container/record flex min-h-0 flex-1 flex-col">
        {/* Another record is read from its top. */}
        <div key={read?.id} className="min-h-0 flex-1 overflow-y-auto">
          {body}
        </div>
      </div>
      {cover && isOpen(CRITERIA_VIEW) && (
        <CriteriaSheet ref={sheetRef} onClose={panel.close}>
          <Criteria inclusion={records.data?.inclusion_criteria} exclusion={config.exclusion_reasons} />
        </CriteriaSheet>
      )}
      {noteOpen && (
        <RecordNote
          key={turn}
          ref={noteRef}
          note={note.text}
          disabled={note.closed}
          autoFocus={noteTurn === turn}
          onNote={writeNote}
          onTyping={note.onTyping}
        />
      )}
      <AnswerBar
        {...bar}
        turn={turn}
        note={note && {open: noteOpen, disabled: note.closed, onToggle: toggleNote}}
        onCriteria={cover ? () => toggleView(CRITERIA_VIEW) : undefined}
        notSaved={
          notSaved && {
            record: notSaved.record,
            reason: (
              <>
                <p>{notSaved.reason ?? answerErrorMessage(notSaved.error)}</p>
                {decidesOn}
              </>
            ),
            onRetry: notSaved.onRetry,
            retryRef,
            onOpenSetup:
              config.can_manage && answerFailure(notSaved.error) === 'needs_setup'
                ? () => panel.show(SETUP_VIEW)
                : undefined,
          }
        }
      >
        {line}
      </AnswerBar>
      <SidePanel panel={panel} views={allViews} />
    </div>
  );
}

interface ReadingProps {
  read: ScreeningAssignmentRead;
  headingRef: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

function Reading({read, headingRef, children}: ReadingProps) {
  const {article, ai_suggestion: suggestion} = read;
  return (
    <div className="grid gap-x-10 gap-y-6 p-4 min-[50rem]:p-6 @[50rem]/record:grid-cols-[minmax(0,36rem)_10rem]">
      <article className="flex min-w-0 max-w-[36rem] flex-col gap-4 text-base wrap-anywhere">
        <RecordHeading ref={headingRef} large>
          {article.title}
        </RecordHeading>
        {article.abstract ? (
          <StructuredAbstract abstract={article.abstract} />
        ) : (
          <p className="text-muted-foreground">{t('screening', 'noAbstract')}</p>
        )}
        {suggestion && <AiSuggestionPanel suggestion={suggestion} />}
        {children}
      </article>
      <RecordDetails article={article} />
    </div>
  );
}

/** What did not load, in one line with Retry. */
function NotRead({ref, text, onRetry}: {ref?: Ref<HTMLButtonElement>; text: string; onRetry: () => void}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2 px-4 py-2 text-[13px] text-foreground">
      <p id={id}>{text}</p>
      <Button ref={ref} type="button" variant="outline" size="xs" aria-describedby={id} onClick={onRetry}>
        {t('screeningRead', 'retry')}
      </Button>
    </div>
  );
}

/** Nothing while the read is on its way: an empty list would say that the protocol has no criteria. */
function Criteria({inclusion, exclusion}: {inclusion: string[] | undefined; exclusion: string[]}) {
  return inclusion && <CriteriaView criteria={{inclusion, exclusion}} />;
}

/** Criteria where the panel would cover the page: over the answer bar, which stays in reach. */
function CriteriaSheet({ref, onClose, children}: {ref: Ref<HTMLElement>; onClose: () => void; children: ReactNode}) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const opener = document.activeElement;
    const heading = headingRef.current;
    const sheet = heading?.closest('section');
    heading?.focus();
    return () => {
      if (sheet?.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus();
    };
  }, []);
  return (
    <section
      ref={ref}
      aria-labelledby={headingId}
      className="flex max-h-[60%] shrink-0 flex-col border-t border-border bg-background"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-4 pt-2">
        <h2
          id={headingId}
          ref={headingRef}
          tabIndex={-1}
          className="text-sm font-semibold outline-hidden"
        >
          {t('screeningRead', 'criteria')}
        </h2>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          {t('screeningRead', 'closeCriteria')}
        </Button>
      </div>
      <div className="min-h-0 overflow-y-auto px-4 pb-4 pt-2">{children}</div>
    </section>
  );
}

interface RecordNoteProps {
  ref: Ref<HTMLDivElement>;
  note: string;
  disabled: boolean;
  autoFocus: boolean;
  onNote: (note: string) => void;
  onTyping?: (typing: boolean) => void;
}

/** The note of the open record. Mounted anew for each one; while it has the focus the record stays. */
function RecordNote({ref, note, disabled, autoFocus, onNote, onTyping}: RecordNoteProps) {
  const form = useDecisionNoteForm(note);
  // A field that is taken away does not always blur first.
  useEffect(() => () => onTyping?.(false), [onTyping]);
  return (
    <div ref={ref} className="shrink-0 border-t border-border/40 bg-background p-3">
      <NoteField form={form} disabled={disabled} autoFocus={autoFocus} onNote={onNote} onTyping={onTyping} />
    </div>
  );
}
