/**
 * The home of a phase, Title & abstract or Full text: how many are left, one button, the last
 * record and the quiet rows; under them my last answers, or the criteria on a first visit. No
 * set-up step stands before the button, whatever is chosen. The tab holds the panel and the
 * duplicate check.
 *
 * Title & abstract says in which order this person reads, while something is left.
 *
 * Full text also says how many of what is left have no PDF, with the way to add them, and why
 * there is nothing to read: nobody has chosen, no full-text step, or nothing kept yet.
 */
import {useQuery} from '@tanstack/react-query';
import {useEffect, useRef, type ReactNode} from 'react';
import {Link, useSearchParams} from 'react-router';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {COARSE_HIT} from '@/components/ui/touch';
import {useAuth} from '@/contexts/AuthContext';
import {useAnswerQueue, useNewRefusal} from '@/hooks/screening/useAnswerQueue';
import type {DuplicateCheckRequest} from '@/hooks/screening/useDuplicates';
import {useScreeningCounts} from '@/hooks/screening/useScreeningCounts';
import {useLineMoved} from '@/hooks/screening/useLineMoved';
import {useAiOrder, useAiReading} from '@/hooks/screening/useScreeningAi';
import {useScreeningOrder} from '@/hooks/screening/useScreeningOrder';
import {screeningRecordsQueryOptions, useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useIsPhone} from '@/hooks/use-mobile';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import type {AnswerQueueState, FailedAnswer} from '@/lib/screening/answerQueue';
import {homeLine, orderLine} from '@/lib/screening/aiView';
import {answerErrorMessage, answerFailure} from '@/lib/screening/errors';
import {
  hasFullTextStep,
  homeCounts,
  isAiFirst,
  isAiMatchOn,
  isNewRecords,
  lastAnswers,
  rememberDone,
  whoDecides,
  type HomeCounts,
} from '@/lib/screening/home';
import {PLACE_PARAMS} from '@/lib/screening/place';
import {missingPdfCount} from '@/lib/screening/pdfFilter';
import {inMyQueue, isReadOnly} from '@/lib/screening/records';
import type {DuplicateCheckRead} from '@/services/duplicateGroupsService';
import type {ScreeningAiProgressRead} from '@/services/screeningAiService';
import type {
  ScreeningConfigRead,
  ScreeningOrderRead,
  ScreeningPhase,
  ScreeningRecordRow,
  ScreeningRecordsRead,
} from '@/services/screeningService';

import {BatchPdfAttachButton} from '../BatchPdfAttachDialog';
import {DuplicateCheckLine} from '../duplicates/DuplicateCheckLine';
import {LoadingState, NoFullTexts, NoRecords, Notice} from '../ScreeningParts';
import {MissingPdfsShortcut} from '../ScreeningToolbarActions';
import {CriteriaView} from './CriteriaView';
import {HomeRows, type HomeAiOrder, type HomeTerms} from './HomeRows';
import {LastAnswers} from './LastAnswers';
import {LastRecord} from './LastRecord';
import {HeldCopies, NothingLeft} from './NothingLeft';
import {lastAnswered} from './RecordFrame';
import {RecordGoneLine} from './RecordGone';
import {UnsavedLine} from './RecordRows';

const COUNT = new Intl.NumberFormat('en-US');
/** While a colleague's answer is awaited. */
const WAITING_READ_MS = 60_000;

/** It waits for an answer of mine, first or second. */
const needsMe = (row: ScreeningRecordRow) => inMyQueue(row) || row.status === 'conflict';

const isWaiting = ({left, waiting}: HomeCounts) => left === 0 && waiting > 0;

interface TitleHomeProps {
  phase: ScreeningPhase;
  projectId: string;
  config: ScreeningConfigRead;
  check: DuplicateCheckRead | undefined;
  request: DuplicateCheckRequest;
  onSetup: () => void;
  /** Setup at the AI match. */
  onAiMatch: () => void;
  terms?: HomeTerms;
  onMethods: () => void;
}

const otherPhase = (phase: ScreeningPhase) => (phase === 'full_text' ? 'title_abstract' : 'full_text');

/** Another address of Screening: the record, queue and filter of this one are dropped. */
function useGo() {
  const [, setSearchParams] = useSearchParams();
  return (view: string, extra: Record<string, string> = {}, options?: {replace: boolean}) =>
    setSearchParams((previous) => {
      const next = new URLSearchParams(previous);
      PLACE_PARAMS.forEach((name) => next.delete(name));
      next.set('screeningTab', view);
      Object.entries(extra).forEach(([name, value]) => next.set(name, value));
      return next;
    }, options);
}

export function TitleHome(props: TitleHomeProps) {
  const {phase, projectId, config, onSetup} = props;
  const go = useGo();
  const isUnchosen = whoDecides(config).title_abstract === null;
  let body;
  if (phase === 'title_abstract' || (!isUnchosen && hasFullTextStep(config))) body = <ReadHome {...props} />;
  else {
    body = (
      <WithoutRows {...props}>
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
      </WithoutRows>
    );
  }
  return (
    <>
      {/* The home itself says what became of the answers of its own phase. */}
      <UnsavedLine projectId={projectId} only={otherPhase(phase)} className="px-4 pt-4 sm:px-6" />
      {body}
    </>
  );
}

/** What the home says where it has no rows, under what else is worth saying. */
function WithoutRows({phase, projectId, children}: Pick<TitleHomeProps, 'phase' | 'projectId'> & {children: ReactNode}) {
  return (
    <>
      <UnsavedLine projectId={projectId} only={phase} className="px-4 pt-4 sm:px-6" />
      <RecordGoneLine className="px-4 pt-4 text-[13px] sm:px-6" />
      {children}
    </>
  );
}

function ReadHome(props: TitleHomeProps) {
  const {phase, projectId, config} = props;
  const go = useGo();
  const viewer = isReadOnly(config);
  const records = useQuery({
    ...screeningRecordsQueryOptions(projectId, phase),
    refetchOnMount: 'always',
    refetchInterval: ({state}) =>
      !viewer && state.data && isWaiting(homeCounts(state.data.rows)) ? WAITING_READ_MS : false,
  });

  // Asked for beside the records, so that its row does not come after the others.
  const {data: order} = useScreeningOrder(projectId, phase === 'title_abstract' && config.can_review);
  const {data: reading} = useAiReading(projectId, phase === 'title_abstract' && isAiMatchOn(config));

  if (records.data === undefined) {
    return (
      <WithoutRows {...props}>
        {records.isError ? (
          <ErrorState message={t('screeningHome', 'loadError')} onRetry={() => void records.refetch()} />
        ) : (
          <LoadingState />
        )}
      </WithoutRows>
    );
  }
  if (records.data.rows.length === 0) {
    return (
      <WithoutRows {...props}>
        {phase === 'full_text' ? (
          <NoFullTexts onOpenTitle={() => go('title_abstract')} />
        ) : (
          <NoRecords canImport={!viewer} />
        )}
      </WithoutRows>
    );
  }
  return <Home {...props} list={records.data} order={order} reading={reading} />;
}

interface HomeProps extends TitleHomeProps {
  list: ScreeningRecordsRead;
  order: ScreeningOrderRead | undefined;
  reading: ScreeningAiProgressRead | undefined;
}

function Home({phase, projectId, config, list, order, reading, check, request, onSetup, onAiMatch, terms, onMethods}: HomeProps) {
  const viewer = isReadOnly(config);
  const userId = useAuth().user?.id ?? '';
  const phone = useIsPhone();
  const go = useGo();
  const isFullText = phase === 'full_text';
  const other = otherPhase(phase);
  const {queue, state} = useAnswerQueue(projectId, phase);
  // Read beside the queue, not as the parent had it: when a save ends both change in one render, and
  // Undo stays under the finger.
  const {rows, inclusion_criteria: inclusion, undoable} =
    useScreeningRecords(projectId, phase, true).data ?? list;
  // The protocol's own exclusion reasons: the read's may be the usual ones, which are no criteria.
  const criteria = {inclusion, exclusion: config.exclusion_reasons};
  const counts = useScreeningCounts(projectId, !viewer);
  const hasOther = isFullText || hasFullTextStep(config);
  // Read here too: a count of 0 may also mean not read yet, or not readable.
  const otherList = useScreeningRecords(projectId, other, !viewer && hasOther);
  const refusal = useNewRefusal(state);

  const numbers = homeCounts(rows);
  const {total, answered, decided, left, held} = numbers;
  const nothingLeft = !viewer && left === 0;
  const queued = rows.filter(inMyQueue);
  const newRecords =
    !viewer && left > 0 && isNewRecords(userId, projectId, phase, queued.map((r) => r.article_id), total);
  const withoutPdf = isFullText ? missingPdfCount(queued) : 0;
  const missing = isFullText ? missingPdfCount(rows) : 0;

  const heldKey = held.join(',');
  useEffect(() => {
    if (!nothingLeft) return;
    rememberDone(userId, projectId, phase, {held: heldKey ? heldKey.split(',') : [], total});
  }, [nothingLeft, userId, projectId, phase, heldKey, total]);

  // Off, or read only for another view, it is not of this home.
  const aiReading = phase === 'title_abstract' && isAiMatchOn(config) ? reading : undefined;
  const isFirst = phase === 'title_abstract' && isAiFirst(config);
  const byAi = useAiOrder(projectId, isFirst && config.can_review && left > 0);
  let orderRow: ScreeningOrderRead | HomeAiOrder | undefined;
  // Under AI first nobody reads by their own sorting.
  if (left > 0 && !isFirst) orderRow = order;
  else if (left > 0 && config.can_review) {
    orderRow = {
      text: orderLine(byAi.data, byAi.isMissing),
      onRetry: byAi.isMissing ? () => void byAi.refetch() : undefined,
    };
  }
  const moved = useLineMoved(projectId, aiReading?.line, aiReading !== undefined);

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const openQueue = () => go(phase, {read: '1'});
  const lookAgain = (article: string) => go(phase, {article});

  const undo = () =>
    void queue.undo().then((undone) => {
      if (undone && mounted.current) openQueue();
    });

  const answeredBefore = rows.some((row) => row.my_decision !== null);
  let main: {label: string; run: () => void} | null = null;
  if (left > 0 && !viewer) {
    main = {label: t('screeningHome', answeredBefore ? 'continue' : 'start'), run: openQueue};
  } else if (nothingLeft) {
    if (counts.second_look > 0) main = {label: t('screeningHome', 'openSecondLook'), run: () => go('second_look')};
    else if (counts[other] > 0) {
      main = {label: t('screeningHome', isFullText ? 'openTitle' : 'openFullText'), run: () => go(other)};
    }
    else if (held.length > 0 && config.can_manage) {
      main = {label: t('screeningHome', 'openDuplicates'), run: () => go('duplicates')};
    }
  }
  useKeyboardShortcuts({
    bindings: [
      {
        type: 'chord',
        key: 'Enter',
        yieldToControls: true,
        yieldToPanel: true,
        ignoreRepeat: true,
        handler: () => main?.run(),
      },
    ],
    enabled: main !== null,
  });

  const last = viewer ? null : lastAnswered({rows, undoable}, state.given);
  const answers = viewer ? [] : lastAnswers(rows);
  const hasCriteria = criteria.inclusion.length + criteria.exclusion.length > 0;

  const words = (one: 'ftLeftOne' | 'newOne' | 'ftNewOne', many: 'ftLeftMany' | 'newMany' | 'ftNewMany') =>
    left === 1 ? t('screeningHome', one) : t('screeningHome', many).replace('{{n}}', COUNT.format(left));
  let headline = isFullText
    ? words('ftLeftOne', 'ftLeftMany')
    : t('screeningHome', 'left').replace('{{n}}', COUNT.format(left));
  if (viewer) {
    headline = t('screeningHome', 'viewerCounts')
      .replace('{{total}}', COUNT.format(total))
      .replace('{{decided}}', COUNT.format(decided));
  } else if (newRecords) {
    headline = isFullText ? words('ftNewOne', 'ftNewMany') : words('newOne', 'newMany');
  }

  return (
    <div className="@container p-4 sm:p-6">
      <RecordGoneLine className="mb-4 text-[13px]" />
      <div
        data-testid="home-grid"
        className="grid grid-cols-1 gap-x-10 gap-y-8 @[40rem]:grid-cols-[minmax(0,20rem)_minmax(0,1fr)] @[60rem]:gap-x-16"
      >
        <div className="flex min-w-0 flex-col items-start gap-3">
          {nothingLeft ? (
            <NothingLeft
              projectId={projectId}
              userId={userId}
              numbers={numbers}
              phase={phase}
              toResolve={counts.second_look}
              otherLeft={counts[other]}
              done={
                held.length === 0 &&
                !rows.some(needsMe) &&
                (!hasOther || otherList.data?.rows.some(needsMe) === false) &&
                !state.unsaved
              }
              canManage={config.can_manage}
            />
          ) : (
            <h1 className="text-2xl font-semibold text-foreground">{headline}</h1>
          )}
          {!viewer && left > 0 && (
            <div className="flex flex-col gap-1 text-sm text-muted-foreground">
              {withoutPdf > 0 && (
                <p className="text-foreground">
                  {t('screeningHome', 'ftSplit')
                    .replace('{{n}}', COUNT.format(left - withoutPdf))
                    .replace('{{m}}', COUNT.format(withoutPdf))}
                </p>
              )}
              <p>{t('screeningHome', isFullText ? 'ftIntro' : 'intro')}</p>
              {isFullText && <HeldCopies count={held.length} canManage={config.can_manage} />}
            </div>
          )}
          {!hasCriteria && config.can_manage && (
            <p className="text-[13px] text-muted-foreground">
              {t('screeningHome', 'noCriteria')}{' '}
              <Link
                to={{search: '?tab=protocol&section=eligibility'}}
                className={`relative inline-block text-foreground underline ${COARSE_HIT}`}
              >
                {t('screeningHome', 'addCriteria')}
              </Link>
            </p>
          )}
          {main && (
            <Button type="button" size="default" className="mt-1 w-full gap-2 @[28rem]:w-auto" onClick={main.run}>
              {main.label}
              <KbdBadge keys={['Enter']} className="border-primary-foreground/40 bg-transparent text-primary-foreground" />
            </Button>
          )}
          {!viewer && (
            <div className="w-full min-w-0 empty:hidden">
              {state.failed ? (
                <NotSaved
                  failed={state.failed}
                  canManage={config.can_manage}
                  onRetry={() => void queue.retry()}
                  onOpen={({kind, record}: FailedAnswer) => (kind === 'answer' ? openQueue() : lookAgain(record.articleId))}
                  onSetup={onSetup}
                />
              ) : (
                last && (
                  <LastRecord
                    wrap
                    record={last.name}
                    answer={last.answer}
                    reason={isFullText ? last.reason : undefined}
                    onLookAgain={() => lookAgain(last.articleId)}
                    onUndo={last.undo ? undo : undefined}
                  />
                )
              )}
            </div>
          )}
          <p className="text-[13px] text-foreground empty:hidden">
            {refusal}
          </p>
        </div>

        <div className="flex min-w-0 flex-col gap-3">
          {config.can_manage && <DuplicateCheckLine check={check} request={request} />}
          <HomeRows
            decides={whoDecides(config)[phase]}
            isAiFirst={isFirst}
            order={orderRow}
            ai={
              aiReading && {
                text: moved ?? homeLine(aiReading, whoDecides(config).title_abstract === 'two_people'),
                onOpen: onAiMatch,
              }
            }
            answered={viewer ? decided : answered}
            total={total}
            onSetup={onSetup}
            onAllRecords={() => (isFullText ? go('full_text', {list: '1'}) : go('all_records'))}
            terms={terms}
            onMethods={onMethods}
          />
          {isFullText && (
            <div className="flex flex-wrap gap-2 empty:hidden">
              {!viewer && <BatchPdfAttachButton projectId={projectId} rows={rows} />}
              {missing > 0 && (
                <MissingPdfsShortcut count={missing} onToggle={() => go('full_text', {list: '1', pdf: 'missing'})} />
              )}
            </div>
          )}
        </div>

        {!viewer && (
          <div className="min-w-0 empty:hidden @[40rem]:col-span-2">
            {answers.length === 0
              ? !answeredBefore && hasCriteria && <CriteriaView criteria={criteria} />
              : !phone && <LastAnswers rows={answers} onOpen={lookAgain} />}
          </div>
        )}
      </div>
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
    <div className="flex flex-col items-start gap-1 text-[13px]">
      <p className="font-medium text-foreground">
        {t('screeningHome', 'notSaved').replace('{{record}}', () => failed.record.name)}
      </p>
      <p className="text-muted-foreground">{answerErrorMessage(failed.error)}</p>
      <div className="flex flex-wrap gap-2">
        {failed.retry ? (
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            {t('screeningHome', 'retry')}
          </Button>
        ) : (
          <Button type="button" variant="outline" size="xs" onClick={() => onOpen(failed)}>
            {t('screeningHome', 'openRecord')}
          </Button>
        )}
        {canManage && answerFailure(failed.error) === 'needs_setup' && (
          <Button type="button" variant="outline" size="xs" onClick={onSetup}>
            {t('screeningHome', 'openSetup')}
          </Button>
        )}
      </div>
    </div>
  );
}
