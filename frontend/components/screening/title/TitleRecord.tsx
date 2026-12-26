/**
 * The reading screen of the title/abstract queue: one record, its details, and the answer bar that
 * closes it. The queue (`useAnswerQueue`) says which record is open and what became of the last
 * ones; this screen shows it and keeps the focus where the person reads.
 *
 * The focus goes to the title of each record that opens, or to Retry when it is one that came back,
 * unless the person is in the panel, Criteria or the note. The live region is `Announcer`.
 */
import {Keyboard, ListChecks} from 'lucide-react';
import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref} from 'react';
import {useSearchParams} from 'react-router';

import {SidePanel, type SidePanelView} from '@/components/layout/SidePanel';
import {Button} from '@/components/ui/button';
import {useSetHeaderBack} from '@/contexts/HeaderActionsContext';
import {useAnswerKeys} from '@/hooks/screening/useAnswerKeys';
import {useAnswerQueue, useQueueRecord} from '@/hooks/screening/useAnswerQueue';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useIsPanelCover} from '@/hooks/use-mobile';
import {isDialogOpen} from '@/hooks/useKeyboardShortcuts';
import {useSidePanel} from '@/hooks/useSidePanel';
import {t} from '@/lib/copy';
import {recordName} from '@/lib/screening/answerQueue';
import {answerErrorMessage, answerFailure} from '@/lib/screening/errors';
import {lastRecord} from '@/lib/screening/home';
import {noticeText} from '@/lib/screening/notices';
import type {ScreeningAssignmentRead, ScreeningConfigRead} from '@/services/screeningService';

import {AiSuggestionPanel} from '../AiSuggestionPanel';
import {NoteField, useDecisionNoteForm} from '../DecisionNote';
import {LoadingState, RecordHeading} from '../ScreeningParts';
import {SetupButton} from '../SetupButton';
import {StructuredAbstract} from '../StructuredAbstract';
import {AnswerBar} from './AnswerBar';
import type {Answer} from './AnswerMark';
import {CriteriaView} from './CriteriaView';
import {KeysView} from './KeysView';
import {LastRecord} from './LastRecord';
import {RecordDetails} from './RecordDetails';

const CRITERIA_VIEW = 'criteria';
const SETUP_VIEW = 'setup';
const KEYS_VIEW = 'keys';

interface TitleRecordProps {
  projectId: string;
  config: ScreeningConfigRead;
  /** The panel views of the tab, Setup (`setup`) among them; Criteria and Keys are this screen's own. */
  views: SidePanelView[];
}

export function TitleRecord({projectId, config, views}: TitleRecordProps) {
  const [, setSearchParams] = useSearchParams();
  const {queue, state} = useAnswerQueue(projectId);
  const {open, turn, failed, notice, given, notes} = state;
  const note = (open && notes[open.id]) ?? '';
  const record = useQueueRecord(state);
  const records = useScreeningRecords(projectId, 'title_abstract', true);
  const cover = useIsPanelCover();
  const panel = useSidePanel('screening-record', {start: CRITERIA_VIEW, openFirst: true});

  const read = open && record.data?.id === open.id ? record.data : null;
  const unreadable = open !== null && read === null && record.isError;

  const headingRef = useRef<HTMLHeadingElement>(null);
  const retryRef = useRef<HTMLButtonElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);

  const shown = read !== null || unreadable ? turn : null;
  useLayoutEffect(() => {
    if (shown === null || isDialogOpen()) return;
    const active = document.activeElement;
    const keeps = [noteRef.current, sheetRef.current, document.getElementById(panel.id)];
    if (keeps.some((place) => place?.contains(active))) return;
    (retryRef.current ?? reloadRef.current ?? headingRef.current)?.focus();
  }, [shown, unreadable, panel.id]);

  /** Another address of Title & abstract. */
  const go = (extra: Record<string, string>, options?: {replace: boolean}) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      ['article', 'status', 'read'].forEach((name) => next.delete(name));
      next.set('screeningTab', 'title_abstract');
      Object.entries(extra).forEach(([name, value]) => next.set(name, value));
      return next;
    }, options);
  const goHome = () => go({});
  // `read` stays, so that its Back returns to the queue.
  const lookAgain = (articleId: string) => go({read: '1', article: articleId});
  useSetHeaderBack({label: t('navigation', 'tabTitleAbstract'), onBack: goHome});

  // The home says that nothing is left. The empty queue is no place to come back to.
  const done = state.loaded && open === null;
  const leaveDone = useRef(goHome);
  useEffect(() => {
    leaveDone.current = () => go({}, {replace: true});
  });
  useEffect(() => {
    if (done) leaveDone.current();
  }, [done]);

  // The turn at which the person opened the note: the next record does not start in its field.
  const [noteTurn, setNoteTurn] = useState<number | null>(null);
  const noteOpen = noteTurn === turn || note !== '';
  const toggleNote = () => {
    if (!noteOpen) setNoteTurn(turn);
    // A written note is sent, so it stays in sight.
    else if (note === '') setNoteTurn(null);
    else noteRef.current?.querySelector('textarea')?.focus();
  };

  const isOpen = (view: string) => panel.open && panel.view === view;
  const toggleView = (view: string) => (isOpen(view) ? panel.close() : panel.show(view));

  const last = records.data ? lastRecord(records.data.rows, records.data.undoable) : null;
  // The answer on its way is the last one, before the list knows it.
  const lastShown = given
    ? {name: given.record.name, articleId: given.record.articleId, answer: given.decision as Answer, undo: true}
    : last && {
        name: recordName(last.row.first_author, last.row.publication_year, last.row.title),
        articleId: last.row.article_id,
        answer: last.row.my_decision as Answer,
        undo: last.undo,
      };
  const lookAgainAtLast = lastShown ? () => lookAgain(lastShown.articleId) : undefined;
  const undo = () => void queue.undo();

  const here = failed !== null && failed.kind === 'answer' && failed.record.id === open?.id;
  let retry: (() => void) | undefined;
  if (failed?.retry) retry = () => void queue.retry();
  // A changed answer is given again on its own page.
  else if (failed && failed.kind !== 'answer') retry = () => lookAgain(failed.record.articleId);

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

  const {give, waits} = useAnswerKeys({
    // Nothing is answered while an undo or a Retry is about to open another record.
    subject: read !== null && !state.leaving ? turn : null,
    openView: openView?.label ?? null,
    onAnswer: (decision) => {
      if (open) queue.answer(open.id, {decision, note, aiSuggestionId: read?.ai_suggestion?.id});
    },
    onRetry: retry,
    onUndo: undo,
    onNext: () => queue.step(1),
    onPrevious: () => queue.step(-1),
    onLookAgain: lookAgainAtLast,
    onBack: goHome,
    onKeys: () => toggleView(KEYS_VIEW),
  });

  let body: ReactNode = <LoadingState />;
  if (read) body = <Reading read={read} headingRef={headingRef} />;
  else if (unreadable) {
    body = <NotRead ref={reloadRef} text={t('screeningRead', 'recordNotLoaded')} onRetry={() => void record.refetch()} />;
  } else if (!state.loaded && records.isError) {
    body = <NotRead text={t('screeningHome', 'loadError')} onRetry={() => void records.refetch()} />;
  }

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
        <div key={open?.id} className="min-h-0 flex-1 overflow-y-auto">
          {body}
        </div>
      </div>
      {cover && isOpen(CRITERIA_VIEW) && (
        <CriteriaSheet ref={sheetRef} onClose={panel.close}>
          <Criteria inclusion={records.data?.inclusion_criteria} exclusion={config.exclusion_reasons} />
        </CriteriaSheet>
      )}
      {open && noteOpen && (
        <RecordNote
          key={turn}
          ref={noteRef}
          note={note}
          autoFocus={noteTurn === turn}
          onNote={(text) => queue.keepNote(open.id, text)}
          onTyping={queue.hold}
        />
      )}
      <AnswerBar
        answers={{onAnswer: give, unsaved: here ? (failed.decision as Answer) : undefined}}
        note={open ? {open: noteOpen, onToggle: toggleNote} : undefined}
        onCriteria={cover ? () => toggleView(CRITERIA_VIEW) : undefined}
        notSaved={
          failed
            ? {
                record: here ? undefined : failed.record.name,
                reason: answerErrorMessage(failed.error),
                onRetry: retry,
                retryRef,
                onOpenSetup:
                  config.can_manage && answerFailure(failed.error) === 'needs_setup'
                    ? () => panel.show(SETUP_VIEW)
                    : undefined,
              }
            : undefined
        }
        refusal={notice?.kind === 'refused' || notice?.kind === 'gone' ? noticeText(notice) : null}
        waits={waits}
        saving={state.saving}
      >
        {lastShown && (
          <LastRecord
            record={lastShown.name}
            answer={lastShown.answer}
            onLookAgain={() => lookAgain(lastShown.articleId)}
            onUndo={lastShown.undo ? undo : undefined}
          />
        )}
      </AnswerBar>
      <SidePanel panel={panel} views={allViews} />
    </div>
  );
}

function Reading({read, headingRef}: {read: ScreeningAssignmentRead; headingRef: Ref<HTMLHeadingElement>}) {
  const {article, ai_suggestion: suggestion} = read;
  return (
    <div className="grid gap-x-10 gap-y-6 p-4 @[35rem]/record:p-6 @[50rem]/record:grid-cols-[minmax(0,36rem)_10rem]">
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
          className="rounded-sm text-sm font-semibold focus-visible:outline-2 focus-visible:outline-ring"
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
  autoFocus: boolean;
  onNote: (note: string) => void;
  onTyping: (typing: boolean) => void;
}

/** The note of the open record. Mounted anew for each one; while it has the focus the record stays. */
function RecordNote({ref, note, autoFocus, onNote, onTyping}: RecordNoteProps) {
  const form = useDecisionNoteForm(note);
  // A field that is taken away does not always blur first.
  useEffect(() => () => onTyping(false), [onTyping]);
  return (
    <div ref={ref} className="shrink-0 border-t border-border/40 bg-background p-3">
      <NoteField form={form} autoFocus={autoFocus} onNote={onNote} onTyping={onTyping} />
    </div>
  );
}
