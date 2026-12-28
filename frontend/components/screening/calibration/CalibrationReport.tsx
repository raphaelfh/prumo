/**
 * The manager's calibration report: how the AI's suggestions compare with human decisions made on
 * the blind sample (the first records in the queue, screened while suggestions were hidden). Each
 * figure shows its 95% interval and the count it rests on, never a bare percentage; a figure with
 * no denominator says "Not enough data". It only reads: it offers no action on any record.
 */
import {useId} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {useCalibration} from '@/hooks/screening/useScreeningAi';
import {t} from '@/lib/copy';
import {formatInterval, pct} from '@/lib/screening/aiFormat';
import {screeningErrorMessage} from '@/lib/screening/errors';
import type {CalibrationKeyRead, ScreeningCalibrationRead} from '@/services/screeningService';

import {LoadingState, Notice} from '../ScreeningParts';

type Figure = CalibrationKeyRead['recall'];

const OUTCOME_KEY = {include: 'outcomeInclude', exclude: 'outcomeExclude', maybe: 'outcomeMaybe'} as const;

function outcomeLabel(outcome: string): string {
  return outcome in OUTCOME_KEY ? t('screeningAi', OUTCOME_KEY[outcome as keyof typeof OUTCOME_KEY]) : outcome;
}

const count = (value: number | null): string => (value === null ? t('screeningAi', 'notEnoughData') : String(value));

function FigureRow({label, figure, basis}: {label: string; figure: Figure; basis: (n: number) => string}) {
  return (
    <tr className="border-b border-border/40">
      <th scope="row" className="py-1.5 text-left font-normal text-foreground">
        {label}
      </th>
      {figure ? (
        <>
          <td className="py-1.5 tabular-nums text-foreground">
            <span className="font-medium">{pct(figure.value)}</span>{' '}
            <span className="text-xs text-muted-foreground">{formatInterval(figure)}</span>
          </td>
          <td className="py-1.5 text-right text-xs text-muted-foreground">{basis(figure.n)}</td>
        </>
      ) : (
        <td colSpan={2} className="py-1.5 text-muted-foreground">
          {t('screeningAi', 'notEnoughData')}
        </td>
      )}
    </tr>
  );
}

function Matrix({k}: {k: CalibrationKeyRead}) {
  return (
    <table className="w-full max-w-md text-[13px]">
      <caption className="sr-only">{t('screeningAi', 'matrixCaption')}</caption>
      <thead>
        <tr className="border-b border-border/40 text-xs text-muted-foreground">
          <th scope="col" className="py-1 text-left font-normal">
            {t('screeningAi', 'matrixCorner')}
          </th>
          <th scope="col" className="py-1 text-right font-normal">
            {t('screeningAi', 'matrixAiPositive')}
          </th>
          <th scope="col" className="py-1 text-right font-normal">
            {t('screeningAi', 'matrixAiNegative')}
          </th>
        </tr>
      </thead>
      <tbody>
        <tr className="border-b border-border/40">
          <th scope="row" className="py-1.5 text-left font-normal text-foreground">
            {t('screeningAi', 'matrixHumanPositive')}
          </th>
          <td className="py-1.5 text-right tabular-nums">{count(k.tp)}</td>
          <td className="py-1.5 text-right tabular-nums">{count(k.fn)}</td>
        </tr>
        <tr className="border-b border-border/40">
          <th scope="row" className="py-1.5 text-left font-normal text-foreground">
            {t('screeningAi', 'matrixHumanNegative')}
          </th>
          <td className="py-1.5 text-right tabular-nums">{count(k.fp)}</td>
          <td className="py-1.5 text-right tabular-nums">{count(k.tn)}</td>
        </tr>
      </tbody>
    </table>
  );
}

function Outside({k}: {k: CalibrationKeyRead}) {
  const rows = [
    [t('screeningAi', 'outsideNoAbstract'), k.no_abstract],
    [t('screeningAi', 'outsideFailed'), k.failed],
    [t('screeningAi', 'outsideNotRun'), k.not_run],
  ] as const;
  return (
    <div className="flex flex-col gap-1">
      <h4 className="text-sm font-semibold text-foreground">{t('screeningAi', 'outsideTitle')}</h4>
      <table className="w-full max-w-md text-[13px]">
        <tbody>
          {rows.map(([label, n]) => (
            <tr key={label} className="border-b border-border/40">
              <th scope="row" className="py-1 text-left font-normal text-muted-foreground">
                {label}
              </th>
              <td className="py-1 text-right tabular-nums">{count(n)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Disagreements({k}: {k: CalibrationKeyRead}) {
  const listed = k.disagreements ?? [];
  const withheld = k.disagreements_withheld ?? 0;
  return (
    <div className="flex flex-col gap-2">
      <h4 className="text-sm font-semibold text-foreground">{t('screeningAi', 'disagreementsTitle')}</h4>
      {listed.length === 0 && withheld === 0 && (
        <p className="text-[13px] text-muted-foreground">{t('screeningAi', 'disagreementsNone')}</p>
      )}
      {listed.length > 0 && (
        <ul className="flex flex-col gap-3">
          {listed.map((d) => (
            <li key={d.assignment_id} className="flex flex-col gap-1 text-[13px]">
              <span className="font-medium text-foreground">{d.title}</span>
              <span className="text-muted-foreground">
                {t('screeningAi', 'humanSide')}: {outcomeLabel(d.human_decision)}
                {d.human_reasons.length > 0 && ' · '}
                {d.human_reasons.map((reason, i) => (
                  <span key={reason}>
                    {i > 0 && ', '}
                    <span>{reason}</span>
                  </span>
                ))}
              </span>
              <span className="text-muted-foreground">
                {t('screeningAi', 'aiSide')}: {outcomeLabel(d.ai_suggestion)}
                {' · '}
                <span>{d.ai_reason}</span>
              </span>
            </li>
          ))}
        </ul>
      )}
      {withheld > 0 && (
        <p className="text-xs text-muted-foreground">
          {t('screeningAi', 'disagreementsWithheld').replace('{{n}}', String(withheld))}
        </p>
      )}
    </div>
  );
}

function KeyBlock({k}: {k: CalibrationKeyRead}) {
  const heading = t('screeningAi', 'keyHeading')
    .replace('{{model}}', k.engine.model)
    .replace('{{version}}', k.prompt.version)
    .replace('{{revision}}', String(k.prompt.protocol_revision));
  return (
    <div className="flex flex-col gap-4">
      <h3 className="text-sm font-semibold text-foreground">{heading}</h3>
      <Matrix k={k} />
      <table className="w-full max-w-md text-[13px]">
        <caption className="sr-only">{t('screeningAi', 'figuresCaption')}</caption>
        <tbody>
          <FigureRow
            label={t('screeningAi', 'recall')}
            figure={k.recall}
            basis={(n) => t('screeningAi', n === 1 ? 'figureBasisHumanPositiveOne' : 'figureBasisHumanPositive').replace('{{n}}', String(n))}
          />
          <FigureRow
            label={t('screeningAi', 'specificity')}
            figure={k.specificity}
            basis={(n) => t('screeningAi', n === 1 ? 'figureBasisHumanNegativeOne' : 'figureBasisHumanNegative').replace('{{n}}', String(n))}
          />
        </tbody>
      </table>
      <Outside k={k} />
      <Disagreements k={k} />
    </div>
  );
}

function ReportBody({report}: {report: ScreeningCalibrationRead}) {
  if (report.keys.length === 0 || report.prefix_size === null) {
    return <Notice title={t('screeningAi', 'calibrationEmptyTitle')} body={t('screeningAi', 'calibrationEmptyBody')} />;
  }
  return (
    <>
      <p className="text-xs text-muted-foreground">
        {t('screeningAi', 'calibrationPrefixNote').replace('{{n}}', String(report.prefix_size))}
      </p>
      <p className="text-xs text-muted-foreground">{t('screeningAi', 'calibrationSortedNote')}</p>
      {report.keys.map((k) => (
        <KeyBlock key={`${k.engine.provider}:${k.engine.model}:${k.prompt.name}:${k.prompt.version}:${k.prompt.protocol_revision}`} k={k} />
      ))}
    </>
  );
}

export function CalibrationReport({projectId}: {projectId: string}) {
  const query = useCalibration(projectId);
  const headingId = useId();

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-4">
      <h2 id={headingId} className="text-sm font-semibold text-foreground">
        {t('screeningAi', 'calibrationHeading')}
      </h2>
      {query.isPending && <LoadingState />}
      {query.isError && (
        <ErrorState
          title={t('screeningAi', 'calibrationLoadError')}
          message={screeningErrorMessage(query.error)}
          onRetry={() => void query.refetch()}
        />
      )}
      {query.isSuccess && <ReportBody report={query.data} />}
    </section>
  );
}
