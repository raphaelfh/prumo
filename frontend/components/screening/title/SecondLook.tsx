/**
 * The one place for what needs another reading, in both phases, with why and both answers.
 * Start (Enter) opens the first, a full-text record with its phase in the address. Who sees which
 * record is the server's rule: a row is here when the caller reads it as `conflict`, or when the server says
 * that the AI found nothing against a record they excluded. The records of the AI never hold up the others.
 */
import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {useAiDifferences} from '@/hooks/screening/useScreeningAi';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {unfitText} from '@/lib/screening/aiView';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {hasFullTextStep, isAiMatchOn} from '@/lib/screening/home';
import {isReadOnly, secondLookRows} from '@/lib/screening/records';
import {recordName} from '@/lib/screening/recordMeta';
import type {ScreeningConfigRead, ScreeningRecordRow} from '@/services/screeningService';

import {LoadingState, Notice} from '../ScreeningParts';
import {ListFrame} from './ListFrame';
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

export function SecondLook({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const viewer = isReadOnly(config);
  const hasFullText = hasFullTextStep(config);
  const title = useScreeningRecords(projectId, 'title_abstract', !viewer);
  const fullText = useScreeningRecords(projectId, 'full_text', !viewer && hasFullText);
  const reads = hasFullText ? [title, fullText] : [title];
  // A later read that fails leaves the list as it was.
  const failed = reads.find((read) => read.isError && read.data === undefined);
  const differences = useAiDifferences(projectId, !viewer && isAiMatchOn(config) && config.can_review);
  const rows = secondLookRows(title.data?.rows, hasFullText ? fullText.data?.rows : undefined, differences.data);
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

  const open = useOpenRecord(projectId, 'second_look');
  const start = () => {
    if (rows.length > 0) open(rows[0]);
  };
  useKeyboardShortcuts({
    enabled: !viewer && rows.length > 0,
    bindings: [{type: 'chord', key: 'enter', yieldToControls: true, yieldToPanel: true, ignoreRepeat: true, handler: start}],
  });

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
    if (reads.some((read) => read.isPending) || (rows.length === 0 && differences.isLoading)) return <LoadingState />;
    if (rows.length === 0 && differences.isError) return <NotLoaded onRetry={() => void differences.refetch()} />;
    if (rows.length === 0) return <Notice title={t('screeningLists', 'secondLookEmpty')} />;
    return (
      <>
        <div className="flex shrink-0 flex-wrap items-center gap-3">
          <p className="text-[13px] text-muted-foreground">
            {rows.length === 1
              ? t('screeningLists', 'secondLookOne')
              : t('screeningLists', 'secondLookMany').replace('{{n}}', rows.length.toLocaleString('en-US'))}
          </p>
          <Button type="button" size="sm" onClick={start} className="gap-2">
            {t('screeningLists', 'start')}
            <KbdBadge keys={['Enter']} className="border-primary-foreground/40 bg-transparent text-primary-foreground" />
          </Button>
        </div>
        {differences.isError && <NotLoaded onRetry={() => void differences.refetch()} />}
        <RecordRows
          memory={`${projectId}:second_look`}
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
      </>
    );
  };

  return (
    <ListFrame projectId={projectId} title={t('screeningLists', 'secondLookTitle')}>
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
