/**
 * The page of one record, for the queue and for a record opened by its address: the text with its
 * details, or at full text the PDF (`FullTextBody`), Criteria and the other panel views, the note, and
 * the answer bar that closes it. The caller says what the bar offers and what became of an answer.
 *
 * At full text Criteria is also the question for the reason of an Exclude: asked in the panel where
 * that is docked and open, else in a list that rises above the bar.
 *
 * The focus goes to the title of each record that opens, or to Retry when its answer was not saved,
 * unless the person is in the panel, Criteria or the note. It goes there too when a question closes
 * by anything but Cancel. The live region is `Announcer`.
 */
import {Keyboard, ListChecks, Underline} from 'lucide-react';
import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type Ref} from 'react';
import type {StoreApi} from 'zustand';

import {SidePanel, type SidePanelView} from '@/components/layout/SidePanel';
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {useAnswerQueue} from '@/hooks/screening/useAnswerQueue';
import type {RecordAi} from '@/hooks/screening/useRecordAi';
import type {AiResultRecord} from '@/hooks/screening/useScreeningAi';
import type {RecordTerms} from '@/hooks/screening/useRecordTerms';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useIsPanelCover} from '@/hooks/use-mobile';
import {useHeldWhile} from '@/hooks/useHeldWhile';
import {isDialogOpen} from '@/hooks/useKeyboardShortcuts';
import {BACK_CLOSES} from '@/hooks/useLeaveGuard';
import {useSidePanel} from '@/hooks/useSidePanel';
import {t} from '@/lib/copy';
import {scrollIntoPane} from '@/lib/runs/paneScroll';
import type {AnswerQueueState, GivenSettlement} from '@/lib/screening/answerQueueTypes';
import {answerErrorMessage, answerFailure} from '@/lib/screening/errors';
import {isAiFirst, isAiMatchOn, isCheckOpen, lastRecord, whoDecides} from '@/lib/screening/home';
import type {GivenReason} from '@/lib/screening/reasons';
import {recordName} from '@/lib/screening/recordMeta';
import {cn} from '@/lib/utils';
import type {ViewerState} from '@/pdf-viewer/core';
import type {
  ScreeningAssignmentRead,
  ScreeningConfigRead,
  ScreeningPhase,
  ScreeningRecordRow,
  ScreeningRecordsRead,
} from '@/services/screeningService';

import {AboutMatch} from '../ai/Findings';
import {AboutFirst} from '../ai/AboutFirst';
import {MatchTop} from '../ai/MatchTop';
import {NoteField, useDecisionNoteForm} from '../NoteField';
import {FullTextBody} from '../fulltext/FullTextBody';
import type {AddPdf} from '../fulltext/NoPdf';
import {QuestionHeading, ReasonQuestion} from '../fulltext/ReasonQuestion';
import {decisionLabel, LoadingState, RecordHeading} from '../ScreeningParts';
import {SetupButton} from '../SetupButton';
import {KeyTermsView} from '../terms/KeyTermsView';
import {MarkedText} from '../terms/MarkedText';
import {SelectionMenu} from '../terms/SelectionMenu';
import {SuggestKeyTerms} from '../terms/SuggestKeyTerms';
import {TermLine} from '../terms/TermLine';
import {AiLightContext, MarksContext} from '../terms/termLines';
import {AnswerBar, type AnswerBarProps} from './AnswerBar';
import type {Answer} from './AnswerMark';
import {CriteriaView} from './CriteriaView';
import {KeysView} from './KeysView';
import {AbstractAndDetails, RecordAbstract, RecordDetails} from './RecordDetails';
import {UnsavedLine} from './RecordRows';
import {SETUP_VIEW, SetupPlaceContext, useSetupPanel} from './setupPlace';

const CRITERIA_VIEW = 'criteria';
const TERMS_VIEW = 'terms';
const KEYS_VIEW = 'keys';

export interface RecordScreenProps {
  /** Left out, title/abstract. */
  phase?: ScreeningPhase;
  projectId: string;
  config: ScreeningConfigRead;
  /** The panel views of the tab, Setup (`setup`) among them; Criteria, Key terms and Keys are this screen's own. */
  views: SidePanelView[];
}

/** What this person settled is said only while it stands: a colleague may have settled the record again. */
export function settlementStands(settled: GivenSettlement, rows: readonly ScreeningRecordRow[] | undefined): boolean {
  const row = rows?.find((one) => one.assignment_id === settled.record.id);
  return (
    row?.outcome_kind === 'arbitrated' &&
    row.outcome === settled.decision &&
    row.outcome_exclusion_reason === settled.exclusionReason
  );
}

/**
 * The last record as `LastRecord` names it. The answer on its way is the last one, before the list knows it.
 * What was settled after the last answer comes before that one, and has no Undo: a new ruling corrects it.
 * `stored`: where its answer stands, for the AI match; null while that is not stored, or a colleague's is waited for.
 */
export function lastAnswered(
  data: Pick<ScreeningRecordsRead, 'rows' | 'undoable'> | undefined,
  {given, settled}: Pick<AnswerQueueState, 'given' | 'settled'>,
) {
  const ruled = settled?.isNewest && settlementStands(settled, data?.rows) ? settled : null;
  const newest = given ?? ruled;
  if (newest) {
    const {record, decision, exclusionReason: reason} = newest;
    return {
      name: record.name,
      articleId: record.articleId,
      answer: decision as Answer,
      reason,
      settled: !given,
      undo: given !== null,
      stored: null,
    };
  }
  const last = data ? lastRecord(data.rows, data.undoable) : null;
  return (
    last && {
      name: recordName(last.row.first_author, last.row.publication_year, last.row.title),
      articleId: last.row.article_id,
      answer: last.row.my_decision as Answer,
      reason: last.row.my_exclusion_reason,
      settled: false,
      undo: last.undo,
      stored: last.row.status === 'waiting' ? null : answeredRow(last.row),
    }
  );
}

/** An answered row, as its AI result is asked for. */
export const answeredRow = (row: ScreeningRecordRow): AiResultRecord => ({
  id: row.assignment_id,
  answer: `${row.status}:${row.my_answered_at ?? ''}`,
});

/**
 * What both record screens stand on: the queue, the list, the panel, the last record and the way to another
 * address. `opened`: the article of a record opened by its address. Where the person had answered it, Criteria
 * is open, as what the AI found stands there.
 */
export function useRecordScreen(
  {phase = 'title_abstract', projectId, config, views}: RecordScreenProps,
  opened: string | null = null,
) {
  const {queue, state} = useAnswerQueue(projectId, phase);
  const records = useScreeningRecords(projectId, phase, true);
  const cover = useIsPanelCover();
  const hasLine = phase === 'title_abstract' && isAiMatchOn(config);
  /** What the AI found may be for this person. */
  const hasMatch = hasLine && config.can_review;
  /** A random check is open: it gives the order, and says how far it is. */
  const isChecking = phase === 'title_abstract' && isCheckOpen(config);
  /** AI first: what the AI found comes with the record. */
  const isFirst = hasMatch && isAiFirst(config);
  /** Where the panel would cover the text, Criteria stands under it then, on the page. */
  const isUnderText = isFirst && cover;
  /** By the person or by the AI alone, as the list first had it: an answer given here leaves the record. */
  const [wasAnswered, setWasAnswered] = useState<boolean | null>(null);
  const openedRow = opened === null ? undefined : records.data?.rows.find((row) => row.article_id === opened);
  if (wasAnswered === null && openedRow) {
    setWasAnswered(openedRow.outcome_kind === 'ai' || (openedRow.my_decision !== null && openedRow.status !== 'waiting'));
  }
  const held = useSidePanel('screening-record', {
    start: CRITERIA_VIEW,
    openFirst: true,
    needsStart: isFirst ? !cover : hasMatch && wasAnswered === true,
  });
  const [criteriaAsked, setCriteriaAsked] = useState(0);
  const criteriaRef = useRef<HTMLHeadingElement>(null);
  // After the panel has given the page back.
  useEffect(() => {
    if (criteriaAsked === 0 || !criteriaRef.current) return;
    criteriaRef.current.focus({preventScroll: true});
    scrollIntoPane(criteriaRef.current);
  }, [criteriaAsked]);
  const isVisiting = held.open && held.view !== CRITERIA_VIEW;
  const showUnderText = () => {
    if (isVisiting) held.close();
    setCriteriaAsked((asked) => asked + 1);
  };
  /** With Criteria under the text the panel has only the other views, and what asks for Criteria goes there. */
  const panel = isUnderText
    ? {
        ...held,
        open: isVisiting,
        show: (view: string) => (view === CRITERIA_VIEW ? showUnderText() : held.show(view)),
        toggle: isVisiting ? held.close : showUnderText,
      }
    : held;
  const setup = useSetupPanel(panel);

  const criteria = records.data?.inclusion_criteria && {
    inclusion: records.data.inclusion_criteria,
    exclusion: config.exclusion_reasons,
  };

  const isOpen = (view: string) => panel.open && panel.view === view;
  const toggleView = (view: string) => (isOpen(view) ? panel.close() : panel.show(view));

  // What Criteria, the first view, and Key terms hold is of the open record: `RecordFrame` fills them in.
  const otherViews: SidePanelView[] = [
    {id: TERMS_VIEW, label: t('keyTerms', 'view'), icon: Underline, shortcut: ['W'], content: null},
    ...views,
    {
      id: KEYS_VIEW,
      label: t('screeningRead', 'keysView'),
      icon: Keyboard,
      shortcut: ['?'],
      content: <KeysView phase={phase} hasLine={hasLine} hasShowNow={hasMatch && !isFirst && whoDecides(config).title_abstract !== 'two_people'} />,
    },
  ];
  const openView = panel.open ? otherViews.find(({id}) => id === panel.view) : undefined;

  const go = useScreeningGo();

  const lastShown = lastAnswered(records.data, state);

  const headingRef = useRef<HTMLHeadingElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  /** The menu over selected words, where there is one. */
  const openMenuRef = useRef<() => boolean>(null);
  /** What the scroll keys move: the PDF or its text, while the focus is on the title or nowhere. */
  const scrollBox = () => {
    const active = document.activeElement;
    if (active !== document.body && active !== headingRef.current) return null;
    return bodyRef.current?.querySelector<HTMLElement>('[data-pdf-viewer-body], [data-reader-scroll]') ?? null;
  };

  return {
    phase,
    projectId,
    config,
    queue,
    state,
    records,
    criteria,
    cover,
    panel,
    otherViews,
    /** The name of the view that makes the answer keys wait. */
    openView: openView?.label ?? null,
    isOpen,
    toggleView,
    /** Criteria stands over the page, above the answer bar: this closes it, as Esc and Back do before they leave. */
    closeSheet: cover && isOpen(CRITERIA_VIEW) ? panel.close : undefined,
    setupPlace: setup.place,
    /** Left out where the AI reads nothing. */
    openAtLine: hasLine ? setup.openAtLine : undefined,
    toggleKeys: () => toggleView(KEYS_VIEW),
    /** Words that are selected are what is meant: then their menu opens instead. */
    toggleTerms: () => {
      if (!openMenuRef.current?.()) toggleView(TERMS_VIEW);
    },
    openMenuRef,
    go,
    lastShown,
    hasMatch,
    isFirst,
    isChecking,
    isUnderText,
    criteriaRef,
    /** Criteria, for what the AI found there. */
    criteriaPlace: {lists: criteria, isOpen: isUnderText || isOpen(CRITERIA_VIEW), open: panel.toggle},
    headingRef,
    bodyRef,
    scrollBox,
  };
}

interface RecordFrameProps {
  screen: ReturnType<typeof useRecordScreen>;
  /** Null until its text is there. */
  read: ScreeningAssignmentRead | null;
  /**
   * What did not load, in the place of the text. `focus`: Retry takes the focus. `isList`: it is the
   * list, so no line over the text says it too.
   */
  unread?: {text: string; focus?: boolean; isList?: boolean; onRetry: () => void};
  /** The order of the records did not load, so they come in the usual one: said over the text. */
  noOrder?: {text: string; onRetry: () => Promise<{isSuccess: boolean}>};
  /** Changes each time a record opens or comes back: then the focus moves, and an opened empty note closes. */
  turn: number;
  terms: RecordTerms;
  ai: RecordAi;
  /** How many records wait where the person goes through them: "12 left". Left out on one that is only looked at. */
  left?: string;
  /** One line over the record, which stays from record to record. */
  above?: ReactNode;
  /** Under the text; with a PDF, in Abstract and details. */
  children?: ReactNode;
  /**
   * Full text only. `titleAnswer`: the person's own of title/abstract, or `ai` where the AI kept the record alone. `given`: the reasons in use, which
   * the question marks. `said`: one sentence over the text. `addPdf`: where the bar does not hold it.
   */
  fullText?: {
    hasPdf: boolean;
    titleAnswer: Answer | 'ai' | null;
    given?: readonly GivenReason[];
    said?: string | null;
    addPdf?: AddPdf;
  };
  /** Full text only: the question for the reason of an Exclude. `isRefused`: see `AnswerBar`. */
  question?: {asked: boolean; isRefused: boolean; onPick: (reason: string) => void; onCancel: () => void};
  /**
   * Left out where the record takes no answer. `closed`: its answer is being saved and another record
   * may open, whose answer keys would get what is typed. `onTyping`: whether the field has the focus.
   */
  note?: {id: string; text: string; closed: boolean; onTyping?: (typing: boolean) => void};
  bar: Pick<AnswerBarProps, 'answers' | 'onChangeReason' | 'askRef' | 'onSkip' | 'refusal' | 'waits' | 'saving'>;
  /** The answer that is not saved. No `error`: `reason` says why. */
  notSaved?: {record?: string; error?: unknown; reason?: string; onRetry?: () => void};
  /** What the person decides on, when `line` holds it: it stays in sight while the line says "Not saved". */
  decidesOn?: ReactNode;
  /** What the bar's line holds with nothing to say. */
  line: ReactNode;
}

export function RecordFrame(props: RecordFrameProps) {
  return (
    <MarksContext value={props.terms.drawn}>
      <AiLightContext value={props.ai.light}>
        <Frame {...props} />
      </AiLightContext>
    </MarksContext>
  );
}

function Frame({
  screen,
  read,
  unread,
  noOrder,
  turn,
  terms,
  ai,
  left,
  above,
  children,
  fullText,
  question,
  note,
  bar,
  notSaved,
  decidesOn,
  line,
}: RecordFrameProps) {
  const {phase, projectId, config, queue, state, records, criteria, cover, panel, setupPlace, otherViews, isOpen, toggleView, closeSheet, headingRef, bodyRef, openMenuRef, isFirst, isUnderText, criteriaRef} =
    screen;
  const retryRef = useRef<HTMLButtonElement>(null);
  const reloadRef = useRef<HTMLButtonElement>(null);
  const noteRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);
  const viewerRef = useRef<StoreApi<ViewerState>>(null);

  const asked = question?.asked === true;
  const wasAsked = useRef(asked);
  // Before the effect below, which may choose Retry. Cancel, and a view that was opened, take the focus after it.
  useLayoutEffect(() => {
    const isClosed = wasAsked.current && !asked;
    wasAsked.current = asked;
    if (isClosed && !isDialogOpen()) (retryRef.current ?? headingRef.current)?.focus();
  }, [asked, headingRef]);

  const reloads = read === null && unread?.focus === true;
  const shown = read !== null || reloads ? turn : null;
  useLayoutEffect(() => {
    if (shown === null || isDialogOpen()) return;
    const active = document.activeElement;
    const keeps = [noteRef.current, sheetRef.current, document.getElementById(panel.id)];
    if (keeps.some((place) => place?.contains(active))) return;
    (retryRef.current ?? reloadRef.current ?? headingRef.current)?.focus();
  }, [shown, reloads, panel.id, headingRef]);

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

  // As `useAnswerKeys` holds its digits: no number changes under the person.
  const listed = useHeldWhile(asked, {criteria, reasons: read?.exclusion_reasons ?? [], given: fullText?.given});
  const questionId = useId();
  const underTextId = useId();
  const isInPanel = !cover && isOpen(CRITERIA_VIEW);
  const heading = asked && listed.criteria ? <QuestionHeading id={questionId} criteria={listed.criteria} /> : undefined;
  const titleAnswer = fullText?.titleAnswer ? <TitleAnswer answer={fullText.titleAnswer} /> : null;
  /** Criteria in the panel or above the bar. Only one of them asks. */
  const criteriaIn = (asks: boolean) => {
    // Nothing while the read is on its way: an empty list would say that the protocol has no criteria.
    if (!criteria) return null;
    const openTerms = (
      <Button type="button" variant="ghost" size="sm" className="self-start" onClick={() => panel.show(TERMS_VIEW)}>
        <Underline strokeWidth={1.5} aria-hidden="true" />
        {t('keyTerms', 'view')}
        <KbdBadge keys={['W']} />
      </Button>
    );
    if (phase === 'title_abstract') {
      return (
        <div className="flex flex-col gap-3">
          <MatchTop key={read?.id} top={ai.top} showNow={ai.showNow} retry={ai.retry} buttonRef={ai.buttonRef} />
          <CriteriaView criteria={criteria} terms={{...terms, onCriterion: ai.onCriterion}} findings={ai.findings} />
          {ai.found && <AboutMatch found={ai.found} result={ai.result} />}
          {isFirst && <AboutFirst />}
          {openTerms}
        </div>
      );
    }
    return (
      read &&
      listed.criteria && (
        <div className="flex flex-col gap-4">
          <ReasonQuestion
            criteria={listed.criteria}
            reasons={listed.reasons}
            given={listed.given}
            asked={asks}
            headingId={questionId}
            onPick={(reason) => question?.onPick(reason)}
            found={terms.found}
          />
          {!asked && openTerms}
          {fullText?.hasPdf && !asked && (
            <AbstractAndDetails article={read.article} given={children}>
              {cover && titleAnswer}
            </AbstractAndDetails>
          )}
        </div>
      )
    );
  };
  const criteriaView: SidePanelView = {
    id: CRITERIA_VIEW,
    label: t('screeningRead', 'criteria'),
    icon: ListChecks,
    inPage: true,
    onChosenInPage: isUnderText ? () => criteriaRef.current?.focus({preventScroll: true}) : undefined,
    heading: isInPanel ? heading : undefined,
    content: <div className="p-3">{criteriaIn(asked && isInPanel)}</div>,
  };

  const findInPdf = (word: string) => {
    viewerRef.current?.getState().actions.openSearch(word);
    // The PDF and Criteria are back, and the answer keys work.
    panel.close();
  };
  const termsView = (
    <KeyTermsView terms={terms.panel} panelId={panel.id} onFind={read && fullText?.hasPdf ? findInPdf : undefined}>
      {/* A closed view stays mounted: these ask the server, so they go with it. */}
      {isOpen(TERMS_VIEW) && <SuggestKeyTerms terms={terms.panel} />}
    </KeyTermsView>
  );

  let body: ReactNode = <LoadingState />;
  if (read && fullText) {
    body = (
      <FullTextBody
        projectId={projectId}
        read={read}
        hasPdf={fullText.hasPdf}
        canRetry={config.can_review}
        titleAnswer={titleAnswer}
        isNarrow={cover}
        asked={asked}
        headingRef={headingRef}
        viewerRef={viewerRef}
        left={left}
        said={fullText.said}
        addPdf={fullText.addPdf}
      >
        {children}
      </FullTextBody>
    );
  } else if (read) {
    body = (
      <Reading read={read} left={left} headingRef={headingRef}>
        {children}
        {isUnderText && (
          <section aria-labelledby={underTextId} className="border-t border-border/40 pt-4">
            {/* What stands in it keeps the inset of the panel: here it lines up with the text. */}
            <div className="-mx-2 flex flex-col gap-2">
              <h2 id={underTextId} ref={criteriaRef} tabIndex={-1} className="px-2 text-sm font-semibold outline-hidden">
                {t('screeningRead', 'criteria')}
              </h2>
              {criteriaIn(false)}
            </div>
          </section>
        )}
      </Reading>
    );
  } else if (unread) body = <NotRead ref={reloadRef} text={unread.text} onRetry={unread.onRetry} />;

  return (
    <div className="flex h-full min-h-0 flex-col" {...(asked || closeSheet ? BACK_CLOSES : undefined)}>
      <SetupButton open={isOpen(SETUP_VIEW)} onToggle={() => toggleView(SETUP_VIEW)} />
      {state.loaded && state.listStale && !unread?.isList && (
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
      {noOrder && !unread && (
        <div className="shrink-0 border-b border-border/40">
          <NotRead
            text={noOrder.text}
            onRetry={() =>
              void noOrder.onRetry().then(({isSuccess}) => {
                if (isSuccess) headingRef.current?.focus();
              })
            }
          />
        </div>
      )}
      <UnsavedLine
        projectId={projectId}
        only={phase === 'full_text' ? 'title_abstract' : 'full_text'}
        className="border-b border-border/40 px-4 py-2"
      />
      {above && <div className="shrink-0 border-b border-border/40 px-4 py-1.5 empty:hidden">{above}</div>}
      <div ref={bodyRef} className="@container/record relative flex min-h-0 flex-1 flex-col">
        {/* Another record is read from its top. With a PDF its viewer scrolls, not the page. */}
        <div key={read?.id} className={cn('min-h-0 flex-1', !(read && fullText?.hasPdf) && 'overflow-y-auto')}>
          {body}
        </div>
        {terms.line && !asked && !(terms.isInCriteria ? isUnderText || isOpen(CRITERIA_VIEW) : isOpen(TERMS_VIEW)) && (
          <TermLine
            note={terms.line}
            onGone={terms.dismiss}
            isOwnScroll={terms.isOwnScroll}
            onDone={() => headingRef.current?.focus()}
          />
        )}
      </div>
      {read && !asked && terms.targets.length > 0 && (
        <SelectionMenu key={`menu-${read.id}`} targets={terms.targets} onPick={terms.onAdd} bodyRef={bodyRef} openRef={openMenuRef} />
      )}
      {(closeSheet || (asked && !isInPanel)) && (
        <CriteriaSheet
          ref={sheetRef}
          question={heading && {id: questionId, heading}}
          onClose={closeSheet}
        >
          {criteriaIn(asked)}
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
        hasReasons={phase === 'full_text'}
        asking={question?.asked ? {above: !isInPanel, isRefused: question.isRefused, onCancel: question.onCancel} : undefined}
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
      <SetupPlaceContext value={setupPlace}>
        <SidePanel
          panel={panel}
          views={[criteriaView, ...otherViews.map((view) => (view.id === TERMS_VIEW ? {...view, content: termsView} : view))]}
        />
      </SetupPlaceContext>
    </div>
  );
}

interface ReadingProps {
  read: ScreeningAssignmentRead;
  left?: string;
  headingRef: Ref<HTMLHeadingElement>;
  children: ReactNode;
}

function Reading({read, left, headingRef, children}: ReadingProps) {
  const {article} = read;
  return (
    <div className="grid gap-x-10 gap-y-6 p-4 min-[50rem]:p-6 @[50rem]/record:grid-cols-[minmax(0,36rem)_10rem]">
      <article className="flex min-w-0 max-w-[36rem] flex-col gap-4 text-base wrap-anywhere">
        <div className="flex flex-col gap-1">
          {left && <p className="text-[13px] text-muted-foreground tabular-nums">{left}</p>}
          <RecordHeading ref={headingRef}>
            <MarkedText text={article.title} source="title" />
          </RecordHeading>
        </div>
        <RecordAbstract article={article} />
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

function TitleAnswer({answer}: {answer: Answer | 'ai'}) {
  if (answer === 'ai') return <span>{t('screeningRead', 'titleKeptByAi')}</span>;
  return <span>{t('screeningRead', 'titleAnswerIs').replace('{{answer}}', decisionLabel(answer))}</span>;
}

interface CriteriaSheetProps {
  ref: Ref<HTMLElement>;
  /** While the reason is asked, in the place of the heading and Close. */
  question?: {id: string; heading: ReactNode};
  /** Left out where it is there for the question alone. */
  onClose?: () => void;
  children: ReactNode;
}

/** Criteria, or the question, where the panel does not show them: over the answer bar, which stays in reach. */
function CriteriaSheet({ref, question, onClose, children}: CriteriaSheetProps) {
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const isCriteria = onClose !== undefined;
  useLayoutEffect(() => {
    const heading = headingRef.current;
    if (!isCriteria || !heading) return;
    const opener = document.activeElement;
    const sheet = heading.closest('section');
    heading.focus();
    return () => {
      if (sheet?.contains(document.activeElement) && opener instanceof HTMLElement) opener.focus();
    };
  }, [isCriteria]);
  return (
    <section
      ref={ref}
      aria-labelledby={question?.id ?? headingId}
      // On a short screen with the note open it gives up height, so that the answers stay whole.
      className="relative flex max-h-[60%] min-h-0 flex-col border-t border-border bg-background"
    >
      <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 px-4 pt-2">
        {question?.heading ?? (
          <>
            <h2 id={headingId} ref={headingRef} tabIndex={-1} className="text-sm font-semibold outline-hidden">
              {t('screeningRead', 'criteria')}
            </h2>
            <Button type="button" variant="ghost" size="sm" onClick={onClose}>
              {t('screeningRead', 'closeCriteria')}
            </Button>
          </>
        )}
      </div>
      <div className="scroll-shadow min-h-0 overflow-y-auto px-4 pb-4 pt-2">{children}</div>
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
