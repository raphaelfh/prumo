/**
 * The page of a phase, Title & abstract or Full text: its records, and one line over them with how many are left,
 * one button, which records to show, and the search. Under it stands what is worth saying, only while it is true.
 * No set-up step stands before the button, whatever is chosen. The tab holds the panel and the duplicate check.
 *
 * Which records show is in the address once somebody chose it. Until then it is what is left to screen, and all of
 * them once nothing is. Every count is of the person's own answers: a colleague's answer moves none. What the AI
 * excluded alone has its own filter and its own line, and is in none of the others but All.
 */
import {useQuery} from '@tanstack/react-query';
import {Search} from 'lucide-react';
import {useEffect, useRef, useState, type KeyboardEvent, type ReactNode} from 'react';
import {useSearchParams} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {IconButton} from '@/components/patterns/IconButton';
import {EligibilityLink} from '@/components/protocol/EligibilityLink';
import {EmptyListState, ListToolbarSearch} from '@/components/shared/list';
import {Button} from '@/components/ui/button';
import {PILL} from '@/components/ui/pill';
import {COARSE_HIT} from '@/components/ui/touch';
import {useAuth} from '@/contexts/AuthContext';
import {useAnswerQueue, useNewRefusal} from '@/hooks/screening/useAnswerQueue';
import type {DuplicateCheckRequest} from '@/hooks/screening/useDuplicates';
import {useScreeningCounts} from '@/hooks/screening/useScreeningCounts';
import {useScreeningGo} from '@/hooks/screening/useScreeningGo';
import {useAiCheck} from '@/hooks/screening/useAiCheck';
import {useAiOrder} from '@/hooks/screening/useScreeningAi';
import {screeningRecordsQueryOptions, useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {useListKeyboardShortcuts} from '@/hooks/useListKeyboardShortcuts';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {AnswerQueueState, FailedAnswer} from '@/lib/screening/answerQueue';
import {count, groupsByMatch} from '@/lib/screening/aiView';
import {answerErrorMessage, answerFailure} from '@/lib/screening/errors';
import {
  hasFullTextStep,
  homeCounts,
  isAiFirst,
  isAiMatchOn,
  isAiOnly,
  isCheckOpen,
  isNewRecords,
  rememberDone,
  whoDecides,
  type HomeCounts,
} from '@/lib/screening/home';
import {HOLDS, placesByDraw, placesByMatch, recordsOf} from '@/lib/screening/listOrder';
import {missingPdfCount, readPdfFilter, writePdfFilter, type PdfFilter} from '@/lib/screening/pdfFilter';
import {SHOWS, type Show} from '@/lib/screening/place';
import {filterRecords, inMyQueue, isReadOnly} from '@/lib/screening/records';
import {cn} from '@/lib/utils';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {ScreeningConfigRead, ScreeningPhase, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';

import {BatchPdfAttachButton} from '../BatchPdfAttachDialog';
import {CheckLine} from '../ai/CheckLine';
import {DecidingLine} from '../ai/DecidingLine';
import {NotCoveredLine} from '../ai/NotCoveredLine';
import {DuplicateCheckLine} from '../duplicates/DuplicateCheckLine';
import {LoadingState, NoFullTexts, NoRecords, Notice} from '../ScreeningParts';
import {ExportExcludedReportsButton, OpenIncludedReportsLink} from '../ScreeningToolbarActions';
import {AiReadingLines} from './AiReadingLines';
import {EnterButton} from './EnterButton';
import {LastRecord} from './LastRecord';
import {ListFrame} from './ListFrame';
import {forgetSearch, leftSearch, listKey, rememberSearch} from './listMemory';
import {lastAnswered} from './RecordFrame';
import {useOpenRecord} from './RecordRows';
import {RecordsTable} from './RecordsTable';
import {HeldCopies, SecondAnswers} from './Waiting';

/** While a colleague's answer is awaited. */
const WAITING_READ_MS = 60_000;

const SHOW_LABEL = {
  to_screen: 'showToScreen',
  answered: 'showAnswered',
  all: 'showAll',
  ai_excluded: 'showAiExcluded',
} as const;

/** It waits for an answer of mine, first or second. */
const needsMe = (row: ScreeningRecordRow) => inMyQueue(row) || row.status === 'conflict';

const isWaiting = ({left, waiting}: HomeCounts) => left === 0 && waiting > 0;

const otherPhase = (phase: ScreeningPhase) => (phase === 'full_text' ? 'title_abstract' : 'full_text');

const phaseName = (phase: ScreeningPhase) =>
  phase === 'full_text' ? t('screeningLists', 'fullText') : t('navigation', 'tabTitleAbstract');

/** How many each filter shows. */
const countEach = (rows: ScreeningRecordRow[]): Record<Show, number> => ({
  to_screen: rows.filter(HOLDS.to_screen).length,
  answered: rows.filter(HOLDS.answered).length,
  all: rows.length,
  ai_excluded: rows.filter(HOLDS.ai_excluded).length,
});

interface RecordsPageProps {
  phase: ScreeningPhase;
  projectId: string;
  config: ScreeningConfigRead;
  /** What the address asks to see; null while nobody chose. */
  show: Show | null;
  check: DuplicateCheckRead | undefined;
  request: DuplicateCheckRequest;
  onSetup: () => void;
  /** Setup at the AI match. */
  onAiMatch: () => void;
}

export function RecordsPage(props: RecordsPageProps) {
  const {phase, projectId, config, onSetup} = props;
  const go = useScreeningGo();
  const isUnchosen = whoDecides(config).title_abstract === null;
  if (phase === 'title_abstract' || (!isUnchosen && hasFullTextStep(config))) return <ReadPage {...props} />;
  return (
    <ListFrame projectId={projectId} title={phaseName(phase)}>
      {isUnchosen ? (
        <NoFullTexts onOpenTitle={() => go('title_abstract')} />
      ) : (
        <Notice
          title={t('screening', 'ftNoStepTitle')}
          body={config.can_manage ? undefined : t('screening', 'ftNoStepMember')}
        >
          {config.can_manage && (
            <Button
              size="sm"
              onClick={() => {
                // The address may name a record of the step that is not there.
                go('full_text', {}, {replace: true});
                onSetup();
              }}
            >
              {t('screeningHome', 'openSetup')}
            </Button>
          )}
        </Notice>
      )}
    </ListFrame>
  );
}

function ReadPage(props: RecordsPageProps) {
  const {phase, projectId, config} = props;
  const go = useScreeningGo();
  const viewer = isReadOnly(config);
  const records = useQuery({
    ...screeningRecordsQueryOptions(projectId, phase),
    refetchOnMount: 'always',
    refetchInterval: ({state}) =>
      !viewer && state.data && isWaiting(homeCounts(state.data.rows)) ? WAITING_READ_MS : false,
  });
  // A later read that fails leaves the list as it was.
  if (records.data && records.data.rows.length > 0) return <Page {...props} list={records.data} />;
  let body: ReactNode = <LoadingState />;
  if (records.data) {
    body =
      phase === 'full_text' ? (
        <NoFullTexts onOpenTitle={() => go('title_abstract')} />
      ) : (
        <NoRecords canImport={!viewer} />
      );
  } else if (records.isError) {
    body = <ErrorState message={t('screeningHome', 'loadError')} onRetry={() => void records.refetch()} />;
  }
  return (
    <ListFrame projectId={projectId} title={phaseName(phase)}>
      {body}
    </ListFrame>
  );
}

function Page({
  phase,
  projectId,
  config,
  show: asked,
  list,
  check,
  request,
  onSetup,
  onAiMatch,
}: RecordsPageProps & {list: ScreeningRecordsRead}) {
  const viewer = isReadOnly(config);
  const userId = useAuth().user?.id ?? '';
  const go = useScreeningGo();
  const isFullText = phase === 'full_text';
  const other = otherPhase(phase);
  const {queue, state} = useAnswerQueue(projectId, phase);
  // Read beside the queue, not as the parent had it: when a save ends both change in one render, and
  // Undo stays under the finger.
  const {rows, inclusion_criteria: inclusion, undoable} = useScreeningRecords(projectId, phase, true).data ?? list;
  const counts = useScreeningCounts(projectId, !viewer);
  const hasOther = isFullText || hasFullTextStep(config);
  // Read here too: a count of 0 may also mean not read yet, or not readable.
  const otherList = useScreeningRecords(projectId, other, !viewer && hasOther);
  const refusal = useNewRefusal(state);

  const numbers = homeCounts(rows);
  const {total, decided, decidedByAi, left, held, waiting} = numbers;
  const nothingLeft = !viewer && left === 0;
  const isNew =
    !viewer && left > 0 && isNewRecords(userId, projectId, phase, rows.filter(inMyQueue).map((r) => r.article_id), total);

  const heldKey = held.join(',');
  useEffect(() => {
    if (!nothingLeft) return;
    rememberDone(userId, projectId, phase, {held: heldKey ? heldKey.split(',') : [], total});
  }, [nothingLeft, userId, projectId, phase, heldKey, total]);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  // Which records show, and in which order.
  const isFirst = !isFullText && isAiFirst(config) && config.can_review;
  const byAi = useAiOrder(projectId, isFirst && left > 0);
  const isChecking = !isFullText && isCheckOpen(config);
  const draw = useAiCheck(projectId, config, isChecking);
  let places: ReadonlyMap<string, number> | null = null;
  if (isFirst && byAi.data) places = placesByMatch(byAi.data);
  else if (draw.data) places = placesByDraw(draw.data);
  const order = {isOwn: !isFirst && !isChecking, places};
  const holds = countEach(rows);
  let show: Show = left > 0 ? 'to_screen' : 'all';
  if (viewer) show = 'all';
  // A filter that holds nothing is none: after the last answer the list shows all.
  else if (asked && holds[asked] > 0) show = asked;

  const [searchParams, setSearchParams] = useSearchParams();
  // Of the records of the filter: a PDF filter that finds nothing in it is none, but for All, which says so.
  const missing = isFullText ? missingPdfCount(show === 'all' ? rows : rows.filter(HOLDS[show])) : 0;
  const pdfAsked = isFullText ? readPdfFilter(searchParams) : null;
  const pdf = pdfAsked === 'missing' && missing === 0 && show !== 'all' ? null : pdfAsked;
  const memory = listKey(projectId, phase);
  const [search, setSearchText] = useState(() => leftSearch(memory));
  useEffect(() => {
    forgetSearch(memory);
  }, [memory]);
  const found = filterRecords(rows, {search, pdf: null});
  const matching = search ? countEach(found) : holds;
  const inOrder = recordsOf(pdf ? filterRecords(found, {search: '', pdf}) : found, show, order);
  const groups = show === 'to_screen' && isFirst && byAi.data ? groupsByMatch(inOrder, byAi.data) : null;
  const shown = groups ? groups.flatMap((group) => group.rows) : inOrder;
  const headings =
    groups &&
    new Map(
      groups.flatMap(({name, rows: of}) =>
        name === null ? [] : [[of[0].assignment_id, fill(t('screeningAi', 'group'), {name, n: count(of.length)})]],
      ),
    );

  const [checkedIds, setCheckedIds] = useState<ReadonlySet<string>>(() => new Set());
  const uncheck = () => setCheckedIds(new Set());
  // What is checked goes with what is in the list: nothing out of sight is exported.
  const setSearch = (text: string) => {
    uncheck();
    setSearchText(text);
  };
  const setShow = (next: Show) => {
    uncheck();
    go(phase, {show: next}, {replace: true});
  };
  const setPdf = (value: PdfFilter | null) => {
    uncheck();
    setSearchParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set('show', show);
        writePdfFilter(next, value);
        return next;
      },
      {replace: true},
    );
  };

  const searchRef = useRef<HTMLInputElement>(null);
  const selectShown = () => setCheckedIds(new Set(shown.map((row) => row.article_id)));
  useListKeyboardShortcuts({
    searchInputRef: searchRef,
    // This list has no filter popover.
    filterPopoverOpen: false,
    setFilterPopoverOpen: () => {},
    selectedCount: checkedIds.size,
    deselectAll: uncheck,
    selectAll: selectShown,
    selectFiltered: selectShown,
  });
  useKeyboardShortcuts({
    enabled: true,
    bindings: [{type: 'chord', key: '/', yieldToPanel: true, handler: () => searchRef.current?.focus()}],
  });
  const onSearchKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      if (search) setSearch('');
      else event.currentTarget.blur();
    } else if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.currentTarget
        .closest('[data-list-frame]')
        ?.querySelector<HTMLElement>('[data-row-open][tabindex="0"]')
        ?.focus();
    }
  };

  const openRow = useOpenRecord(projectId, phase);
  const open = (row: ScreeningRecordRow) => {
    rememberSearch(memory, search);
    openRow(row, shown);
  };
  const openQueue = () => go(phase, {read: '1'});
  const openArticle = (articleId: string) => {
    const row = rows.find((one) => one.article_id === articleId);
    if (row) open(row);
    else go(phase, {article: articleId});
  };
  const undo = () =>
    void queue.undo().then((undone) => {
      if (undone && mounted.current) openQueue();
    });

  let main: {label: string; run: () => void} | null = null;
  let goesToDuplicates = false;
  if (left > 0 && !viewer) {
    main = {label: t('screeningHome', holds.answered > 0 ? 'continue' : 'start'), run: openQueue};
  } else if (nothingLeft && counts.second_look > 0) {
    const n = counts.second_look;
    main = {
      label: n === 1 ? t('screeningHome', 'resolveOne') : fill(t('screeningHome', 'resolveMany'), {n: count(n)}),
      run: () => go('second_look'),
    };
  } else if (nothingLeft && counts[other] > 0) {
    main = {label: t('screeningHome', isFullText ? 'openTitle' : 'openFullText'), run: () => go(other)};
  } else if (nothingLeft && held.length > 0 && config.can_manage) {
    goesToDuplicates = true;
    main = {label: t('screeningHome', 'openDuplicates'), run: () => go('duplicates')};
  }

  /** Nothing at all waits for this person, as far as is read: only then does it say so. */
  const isDone =
    nothingLeft &&
    counts.second_look === 0 &&
    held.length === 0 &&
    !rows.some(needsMe) &&
    (!hasOther || otherList.data?.rows.some(needsMe) === false) &&
    !state.unsaved;
  let title = fill(t('screeningHome', isNew ? 'arrived' : 'left'), {n: count(left)});
  if (viewer && decidedByAi > 0) {
    title = fill(t('screeningHome', 'viewerCountsAi'), {
      total: count(total),
      decided: count(decided),
      ai: count(decidedByAi),
    });
  } else if (viewer) {
    title = fill(t('screeningHome', total === 1 ? 'viewerCountsOne' : 'viewerCounts'), {
      total: count(total),
      decided: count(decided),
    });
  } else if (nothingLeft) title = t('screeningHome', isDone ? 'youAreDone' : 'noneLeft');

  const last = viewer ? null : lastAnswered({rows, undoable}, state.given);
  const hasCriteria = inclusion.length + config.exclusion_reasons.length > 0;

  const lines = (
    <>
      {state.failed && (
        <NotSaved
          failed={state.failed}
          canManage={config.can_manage}
          onRetry={() => void queue.retry()}
          onOpen={({kind, record}: FailedAnswer) => (kind === 'answer' ? openQueue() : openArticle(record.articleId))}
          onSetup={onSetup}
        />
      )}
      {refusal && <p className="text-foreground">{refusal}</p>}
      {last && !state.failed && (
        <LastRecord
          wrap
          record={last.name}
          answer={last.answer}
          reason={isFullText ? last.reason : undefined}
          onLookAgain={() => openArticle(last.articleId)}
          onUndo={last.undo ? undo : undefined}
        />
      )}
      {byAi.isMissing && (
        <Said text={t('screeningAi', 'orderFailed')} action={t('screeningHome', 'retry')} onAction={() => void byAi.refetch()} />
      )}
      {!viewer && whoDecides(config).title_abstract === null && (
        <Said
          text={t('screeningHome', 'firstAnswerSets')}
          action={config.can_manage ? t('screeningHome', 'openSetup') : undefined}
          onAction={onSetup}
        />
      )}
      {!hasCriteria && config.can_manage && (
        <p>
          {t('screeningHome', 'noCriteria')}{' '}
          <EligibilityLink className={`relative inline-block text-foreground underline ${COARSE_HIT}`}>
            {t('screeningHome', 'addCriteria')}
          </EligibilityLink>
        </p>
      )}
      {isChecking && <CheckLine projectId={projectId} config={config} />}
      {!isFullText && isAiOnly(config) && <DecidingLine projectId={projectId} config={config} />}
      {holds.ai_excluded > 0 && (
        <p>
          {holds.ai_excluded === 1
            ? t('screeningAiOnly', 'unreadOne')
            : fill(t('screeningAiOnly', 'unread'), {n: count(holds.ai_excluded)})}
        </p>
      )}
      {!isFullText && isAiOnly(config) && !isChecking && (
        <NotCoveredLine projectId={projectId} config={config} onOpen={onAiMatch} />
      )}
      {!isFullText && isAiMatchOn(config) && (
        <AiReadingLines projectId={projectId} onOpen={config.can_manage ? onAiMatch : undefined} />
      )}
      {!isFullText && config.can_manage && <DuplicateCheckLine check={check} request={request} />}
      {!viewer && (
        <HeldCopies
          held={held.length}
          canManage={config.can_manage}
          onCompare={config.can_manage && !goesToDuplicates ? () => go('duplicates') : undefined}
        />
      )}
      {nothingLeft && <SecondAnswers projectId={projectId} userId={userId} waiting={waiting} />}
      {missing > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <p>{missing === 1 ? t('screeningHome', 'noPdfOne') : fill(t('screeningHome', 'noPdfMany'), {n: count(missing)})}</p>
          <Button type="button" variant="outline" size="xs" onClick={() => setPdf(pdf === 'missing' ? null : 'missing')}>
            {pdf === 'missing' ? t('screening', 'showAllReports') : t('screeningHome', 'showMissing')}
          </Button>
          {!viewer && <BatchPdfAttachButton projectId={projectId} rows={rows} />}
        </div>
      )}
      {/* Only an old address filters to the ones that have a PDF. */}
      {pdf === 'attached' && (
        <Button type="button" variant="outline" size="xs" onClick={() => setPdf(null)}>
          {t('screening', 'showAllReports')}
        </Button>
      )}
      {nothingLeft && main === null && <OpenIncludedReportsLink projectId={projectId} />}
      {isFullText && show === 'all' && rows.some((row) => row.status === 'excluded') && (
        <ExportExcludedReportsButton rows={rows} />
      )}
    </>
  );

  /** Asked for what has no PDF, and everything has one. */
  const isComplete = pdf === 'missing' && missing === 0;
  const isElsewhere = !isComplete && show !== 'all' && found.length > 0;
  let body: ReactNode;
  // Start works meanwhile.
  if (show === 'to_screen' && (byAi.isLoading || draw.isLoading)) body = <LoadingState />;
  else if (shown.length > 0) {
    body = (
      <RecordsTable
        key={show}
        memory={memory}
        phase={phase}
        projectId={projectId}
        config={config}
        show={show}
        isChosen={asked === show}
        rows={shown}
        headings={headings ?? undefined}
        checks={{ids: checkedIds, onChange: setCheckedIds}}
        onOpen={open}
      />
    );
  } else if (isElsewhere) {
    body = (
      <EmptyListState
        icon={Search}
        title={t('screeningHome', 'noMatchHere')}
        actionLabel={fill(t('screeningHome', 'matchInAll'), {n: count(found.length)})}
        onAction={() => setShow('all')}
        className={EMPTY_CLASS}
      />
    );
  } else {
    body = (
      <EmptyListState
        icon={Search}
        title={t('screening', isComplete ? 'missingPdfsNone' : 'noRecordsMatch')}
        actionLabel={isComplete || !search ? t('screening', 'showAllReports') : t('screeningHome', 'clearSearch')}
        onAction={() => (isComplete || !search ? setPdf(null) : setSearch(''))}
        className={EMPTY_CLASS}
      />
    );
  }

  return (
    <ListFrame
      projectId={projectId}
      title={title}
      unsavedOf={other}
      lines={lines}
      beside={
        <>
          {main && <EnterButton label={main.label} onPress={main.run} className="@max-[30rem]/frame:order-2" />}
          {!viewer && (
            <div
              role="group"
              aria-label={t('screeningHome', 'showLabel')}
              className="order-last flex basis-full flex-wrap items-center gap-1 @[47.5rem]/frame:order-none @[47.5rem]/frame:basis-auto"
            >
              {/* Only where the AI excluded something. */}
              {SHOWS.filter((one) => one !== 'ai_excluded' || holds.ai_excluded > 0).map((one) => (
                <button
                  key={one}
                  type="button"
                  aria-pressed={show === one}
                  disabled={holds[one] === 0}
                  onClick={() => setShow(one)}
                  className={PILL}
                >
                  {t('screeningHome', SHOW_LABEL[one])}{' '}
                  <span className={cn('tabular-nums opacity-70', show !== one && '@max-[30rem]/frame:sr-only')}>
                    {count(matching[one])}
                  </span>
                </button>
              ))}
            </div>
          )}
          <IconButton
            label={t('screeningHome', 'searchRecords')}
            icon={<Search strokeWidth={1.5} />}
            className="@max-[30rem]/frame:order-1 @[30rem]/frame:hidden"
            onClick={() => searchRef.current?.focus()}
          />
          {/* One field at every width. Where there is no room it is out of sight until it has the focus or a text. */}
          <ListToolbarSearch
            ref={searchRef}
            placeholder={t('screening', 'listSearchPlaceholder')}
            value={search}
            onChange={setSearch}
            onKeyDown={onSearchKey}
            className={cn(
              'order-last basis-full md:min-w-0 @[30rem]/frame:order-none @[30rem]/frame:ml-auto @[30rem]/frame:w-auto @[30rem]/frame:min-w-40 @[30rem]/frame:max-w-70 @[30rem]/frame:flex-1',
              search === '' && '@max-[30rem]/frame:not-focus-within:sr-only',
            )}
          />
        </>
      }
    >
      {body}
    </ListFrame>
  );
}

const EMPTY_CLASS = 'flex flex-col items-center justify-center px-4 py-16';

/** One quiet sentence, with what can be done about it. */
function Said({text, action, onAction}: {text: string; action?: string; onAction: () => void}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p>{text}</p>
      {action && (
        <Button type="button" variant="outline" size="xs" onClick={onAction}>
          {action}
        </Button>
      )}
    </div>
  );
}

interface NotSavedProps {
  failed: NonNullable<AnswerQueueState['failed']>;
  canManage: boolean;
  onRetry: () => void;
  onOpen: (failed: FailedAnswer) => void;
  onSetup: () => void;
}

/** An answer the server does not have, in the place of the last record. */
function NotSaved({failed, canManage, onRetry, onOpen, onSetup}: NotSavedProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="font-medium text-foreground">{fill(t('screeningHome', 'notSaved'), {record: failed.record.name})}</p>
      <p>{answerErrorMessage(failed.error)}</p>
      <Button type="button" variant="outline" size="xs" onClick={failed.retry ? onRetry : () => onOpen(failed)}>
        {t('screeningHome', failed.retry ? 'retry' : 'openRecord')}
      </Button>
      {canManage && answerFailure(failed.error) === 'needs_setup' && (
        <Button type="button" variant="outline" size="xs" onClick={onSetup}>
          {t('screeningHome', 'openSetup')}
        </Button>
      )}
    </div>
  );
}
