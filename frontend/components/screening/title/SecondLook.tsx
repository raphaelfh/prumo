/**
 * To resolve: the one place for what needs one more decision, in both phases, with why and both answers. One
 * sentence says what comes here in this project, from who decides alone: never from what is in the list.
 * Start (Enter) opens the first, a full-text record with its phase in the address. Who sees which
 * record is the server's rule: a row is here when the caller reads it as `conflict`, or when the server says
 * that the AI found nothing against a record they excluded. The records of the AI never hold up the others.
 */
import type {ReactNode} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {useAiDifferences} from '@/hooks/screening/useScreeningAi';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count, unfitText} from '@/lib/screening/aiView';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {hasFullTextStep, homeCounts, isAiMatchOn, nextStep, whoDecides} from '@/lib/screening/home';
import {isReadOnly, secondLookRows} from '@/lib/screening/records';
import {recordName} from '@/lib/screening/recordMeta';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

import {LoadingState, Notice} from '../ScreeningParts';
import {OpenIncludedReportsLink} from '../ScreeningToolbarActions';
import {EnterButton} from './EnterButton';
import {LastSettled} from './LastSettled';
import {ListFrame} from './ListFrame';
import {listKey} from './listMemory';
import {NextStep} from './NextStep';
import {RecordRows, useOpenRecord, type RecordColumn} from './RecordRows';
import {AnswersListed, whyDiffer} from './SettleAnswers';

type Look = NonNullable<ScreeningRecordRow['second_look']>;

function why({why: reason, answers}: Look): string {
  if (reason === 'copies_differ') return t('screeningLists', 'whyCopiesDiffer');
  if (reason === 'maybe') {
    const own = answers.length === 1 && answers[0].mine && answers[0].decision === 'maybe';
    return t('screeningLists', own ? 'whyYourMaybe' : 'whyAnswerMaybe');
  }
  return whyDiffer(answers);
}

/** "Barros 2022", and which phase when it is not this one. */
function about(row: ScreeningRecordRow): string {
  const name = row.first_author
    ? recordName(row.first_author, row.publication_year, row.title)
    : row.publication_year;
  return [name, row.phase === 'full_text' ? t('screeningLists', 'fullText') : null]
    .filter((part) => part !== null)
    .join(' · ');
}

/** What comes here in this project. */
function holds(config: ScreeningConfigRead): string {
  const decides = whoDecides(config);
  const causes = [
    (decides.title_abstract === 'two_people' || decides.full_text === 'two_people') && t('screeningLists', 'causeDiffer'),
    isAiMatchOn(config) && config.can_review && t('screeningLists', 'causeAi'),
    !hasFullTextStep(config) && t('screeningLists', 'causeMaybe'),
    t('screeningLists', 'causeCopies'),
  ].filter((cause) => cause !== false);
  const last = causes.pop() ?? '';
  return fill(t('screeningLists', 'secondLookHolds'), {
    causes: causes.length === 0 ? last : fill(t('screeningLists', 'causesLast'), {first: causes.join(', '), last}),
  });
}

export function SecondLook({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const viewer = isReadOnly(config);
  const hasFullText = hasFullTextStep(config);
  const titleAbstract = useScreeningRecords(projectId, 'title_abstract', !viewer);
  const fullText = useScreeningRecords(projectId, 'full_text', !viewer && hasFullText);
  const reads = hasFullText ? [titleAbstract, fullText] : [titleAbstract];
  // A later read that fails leaves the list as it was.
  const failed = reads.find((read) => read.isError && read.data === undefined);
  const differences = useAiDifferences(projectId, !viewer && isAiMatchOn(config) && config.can_review);
  const rows = secondLookRows(titleAbstract.data?.rows, hasFullText ? fullText.data?.rows : undefined, differences.data);
  /** Why it is here, the AI's reason last. */
  const reasons = (row: ScreeningRecordRow) => {
    const found = differences.data?.find((one) => one.assignment_id === row.assignment_id);
    const ofAi = found && unfitText({kind: 'nothing_against', criteria: found.unclear});
    return (
      <>
        {row.second_look && <span className="block text-foreground">{why(row.second_look)}</span>}
        {/* Whole in Criteria of the record. */}
        {ofAi && <span className="line-clamp-2 text-foreground wrap-anywhere">{ofAi}</span>}
      </>
    );
  };
  const answers = (row: ScreeningRecordRow) => {
    if (row.second_look) return <AnswersListed answers={row.second_look.answers} />;
    const decision = row.my_decision ?? row.outcome;
    return decision && <AnswersListed answers={[{mine: row.my_decision !== null, reviewer_name: null, decision}]} />;
  };

  const openRow = useOpenRecord(projectId, 'second_look');
  const open = (row: ScreeningRecordRow) => openRow(row, rows);

  const columns: RecordColumn[] = [
    {
      header: t('screeningLists', 'columnWhy'),
      className: 'w-[30%]',
      cell: reasons,
    },
    {
      header: t('screeningLists', 'columnAnswers'),
      className: 'w-[28%]',
      cell: answers,
    },
  ];

  const isLoading = reads.some((read) => read.isPending) || (rows.length === 0 && differences.isLoading);
  const isEmpty = !viewer && !failed && !isLoading && rows.length === 0 && !differences.isError;
  const titles = homeCounts(titleAbstract.data?.rows ?? []);
  const step = isEmpty
    ? nextStep('second_look', {
        second_look: 0,
        title_abstract: titles.left,
        full_text: homeCounts(hasFullText ? (fullText.data?.rows ?? []) : []).left,
        duplicates: config.can_manage ? titles.held.length : 0,
      })
    : null;

  const body = () => {
    if (viewer) return <Notice title={t('screeningLists', 'secondLookViewer')} />;
    if (failed) {
      return (
        <ErrorState
          title={t('screening', 'loadErrorTitle')}
          message={screeningErrorMessage(failed.error)}
          onRetry={() => reads.forEach((read) => void read.refetch())}
        />
      );
    }
    if (isLoading) return <LoadingState />;
    if (rows.length === 0 && differences.isError) return <NotLoaded onRetry={() => void differences.refetch()} />;
    if (rows.length === 0) return null;
    return (
      <RecordRows
        memory={listKey(projectId, 'second_look')}
        rows={rows}
        subtitle={about}
        columns={columns}
        card={(row) => ({
          body: (
            <span className="flex flex-col gap-0.5 text-[13px]">
              {row.phase === 'full_text' && (
                <span className="text-muted-foreground">{t('screeningLists', 'fullText')}</span>
              )}
              {reasons(row)}
              {answers(row)}
            </span>
          ),
        })}
        onOpen={open}
      />
    );
  };

  let title = t('screeningLists', 'secondLookTitle');
  if (rows.length > 0) title = fill(t('screeningLists', 'secondLookMany'), {n: count(rows.length)});
  else if (isEmpty) title = t('screeningLists', 'secondLookEmpty');
  let main: ReactNode = null;
  if (rows.length > 0) main = <EnterButton label={t('screeningHome', 'start')} onPress={() => open(rows[0])} />;
  else if (step) main = <NextStep view={step} toResolve={0} />;
  return (
    <ListFrame
      projectId={projectId}
      title={title}
      beside={main}
      lines={
        !viewer && (
          <>
            <LastSettled projectId={projectId} config={config} />
            <p>{holds(config)}</p>
            {rows.length > 0 && differences.isError && <NotLoaded onRetry={() => void differences.refetch()} />}
            {isEmpty && step === null && <OpenIncludedReportsLink projectId={projectId} />}
          </>
        )
      }
    >
      {body()}
    </ListFrame>
  );
}

/** What the AI put here is not read: the others are still all here. */
function NotLoaded({onRetry}: {onRetry: () => void}) {
  return (
    <p className="flex shrink-0 items-center gap-2 text-[13px] text-foreground">
      {t('screeningAi', 'notLoaded')}
      <Button type="button" variant="outline" size="xs" onClick={onRetry}>
        {t('screeningLists', 'retry')}
      </Button>
    </p>
  );
}
