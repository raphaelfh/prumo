/**
 * The one place for what needs another reading, in both phases, with why and both answers.
 * Start (Enter) opens the first. A full-text record opens in the full-text view. Who sees which
 * record is the server's rule: a row is here when the caller reads it as `conflict`.
 */
import {ErrorState} from '@/components/patterns/ErrorState';
import {Button} from '@/components/ui/button';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {useScreeningRecords} from '@/hooks/screening/useScreeningRecords';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {t} from '@/lib/copy';
import {recordName} from '@/lib/screening/answerQueue';
import {screeningErrorMessage} from '@/lib/screening/errors';
import {isReadOnly, sortRecords} from '@/lib/screening/records';
import type {ScreeningConfigRead, ScreeningRecordRow, ScreeningRecordsRead} from '@/services/screeningService';

import {LoadingState, Notice, decisionLabel} from '../ScreeningParts';
import {AnswerMark} from './AnswerMark';
import {RecordRows, UnsavedLine, useOpenRecord, type RecordColumn} from './RecordRows';

type Look = NonNullable<ScreeningRecordRow['second_look']>;

const nameOf = (name: string | null) => name ?? t('screeningLists', 'unnamed');

function why({why: reason, answers}: Look): string {
  if (reason === 'copies_differ') return t('screeningLists', 'whyCopiesDiffer');
  if (reason === 'maybe') {
    const own = answers.length === 1 && answers[0].mine && answers[0].decision === 'maybe';
    return t('screeningLists', own ? 'whyYourMaybe' : 'whyAnswerMaybe');
  }
  const others = answers.filter((answer) => !answer.mine).map((answer) => nameOf(answer.reviewer_name));
  if (others.length < answers.length) {
    return t('screeningLists', 'whyYouDiffer').replace('{{name}}', () => others[0] ?? t('screeningLists', 'unnamed'));
  }
  const [first = t('screeningLists', 'unnamed'), second = t('screeningLists', 'unnamed')] = others;
  return t('screeningLists', 'whyTheyDiffer')
    .replace('{{first}}', () => first.charAt(0).toUpperCase() + first.slice(1))
    .replace('{{second}}', () => second);
}

function Answers({look}: {look: Look}) {
  return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5">
      {look.answers.map(({mine, reviewer_name, decision}, index) => (
        <span key={index} className="flex items-center gap-1 text-foreground">
          {decision !== 'not_retrieved' && <AnswerMark answer={decision} />}
          {t('screeningLists', 'answerOf')
            .replace('{{name}}', () => (mine ? t('screeningLists', 'you') : nameOf(reviewer_name)))
            .replace('{{answer}}', () => decisionLabel(decision))}
        </span>
      ))}
    </span>
  );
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

const conflicts = (read: ScreeningRecordsRead | undefined) =>
  sortRecords(read?.rows.filter((row) => row.status === 'conflict') ?? [], 'queue', 'asc');

export function SecondLook({projectId, config}: {projectId: string; config: ScreeningConfigRead}) {
  const viewer = isReadOnly(config);
  const hasFullText = config.full_text_reviewer_count !== null;
  const title = useScreeningRecords(projectId, 'title_abstract', !viewer);
  const fullText = useScreeningRecords(projectId, 'full_text', !viewer && hasFullText);
  const reads = hasFullText ? [title, fullText] : [title];
  // A later read that fails leaves the list as it was.
  const failed = reads.find((read) => read.isError && read.data === undefined);
  const rows = [...conflicts(title.data), ...(hasFullText ? conflicts(fullText.data) : [])];

  const openRecord = useOpenRecord(projectId, 'second_look');
  const open = (row: ScreeningRecordRow) => openRecord(row, row.phase === 'full_text' ? 'full_text' : 'second_look');
  const start = () => {
    if (rows.length > 0) open(rows[0]);
  };
  useKeyboardShortcuts({
    enabled: !viewer && rows.length > 0,
    bindings: [{type: 'chord', key: 'enter', yieldToControls: true, ignoreRepeat: true, handler: start}],
  });

  const columns: RecordColumn[] = [
    {
      header: t('screeningLists', 'columnWhy'),
      className: 'w-[30%]',
      cell: (row) => row.second_look && <span className="text-foreground">{why(row.second_look)}</span>,
    },
    {
      header: t('screeningLists', 'columnAnswers'),
      className: 'w-[28%]',
      cell: (row) => row.second_look && <Answers look={row.second_look} />,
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
    if (reads.some((read) => read.isPending)) return <LoadingState />;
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
                {row.second_look && (
                  <>
                    <span className="text-foreground">{why(row.second_look)}</span>
                    <Answers look={row.second_look} />
                  </>
                )}
              </span>
            ),
          })}
          onOpen={open}
        />
      </>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2">
      <UnsavedLine projectId={projectId} />
      <h2 className="shrink-0 text-base font-semibold text-foreground">{t('screeningLists', 'secondLookTitle')}</h2>
      {body()}
    </div>
  );
}
