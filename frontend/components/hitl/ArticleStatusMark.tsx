/**
 * An article's status as a mark and a word, and the legend that explains each.
 * Same words in the rows, the filter and the dashboard (`statusLabel`).
 */
import {Circle, CircleCheck, CircleCheckBig, GitCompareArrows, Info, Users, type LucideIcon} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import type {ArticleStanding} from '@/hooks/hitl/useArticleStatuses';
import {t} from '@/lib/copy';
import type {ArticleStatus} from '@/lib/hitl/articleStatus';
import type {NextStep} from '@/lib/runs/nextStep';

const STATUS_COPY = {
  open: {label: 'statusOpen', hint: 'statusOpenHint'},
  todo: {label: 'statusTodo', hint: 'statusTodoHint'},
  in_progress: {label: 'statusInProgress', hint: 'statusInProgressHint'},
  finished: {label: 'statusFinished', hint: 'statusFinishedHint'},
  ready: {label: 'statusReady', hint: 'statusReadyHint'},
  consensus: {label: 'statusConsensus', hint: 'statusConsensusHint'},
  published: {label: 'statusPublished', hint: 'statusPublishedHint'},
} as const satisfies Record<ArticleStatus, {label: string; hint: string}>;

export const statusLabel = (status: ArticleStatus): string => t('hitl', STATUS_COPY[status].label);

const MARK: Record<Exclude<ArticleStatus, 'in_progress'>, {icon: LucideIcon; className: string}> = {
  open: {icon: Circle, className: 'text-muted-foreground/60'},
  todo: {icon: Circle, className: 'text-muted-foreground/60'},
  finished: {icon: CircleCheck, className: 'text-info'},
  ready: {icon: GitCompareArrows, className: 'text-warning'},
  consensus: {icon: Users, className: 'text-warning'},
  published: {icon: CircleCheckBig, className: 'text-success'},
};

const RADIUS = 5.5;
const AROUND = 2 * Math.PI * RADIUS;

function ShareRing({percent}: {percent: number}) {
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 shrink-0 -rotate-90 text-info" aria-hidden="true">
      <circle cx="7" cy="7" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="2" className="opacity-25" />
      <circle
        cx="7" cy="7" r={RADIUS} fill="none" stroke="currentColor" strokeWidth="2"
        strokeDasharray={AROUND} strokeDashoffset={AROUND * (1 - percent / 100)}
      />
    </svg>
  );
}

function Mark({status, percent}: Pick<ArticleStanding, 'status' | 'percent'>) {
  if (status === 'in_progress') return <ShareRing percent={percent} />;
  const {icon: Icon, className} = MARK[status];
  return <Icon className={`size-3.5 shrink-0 ${className}`} aria-hidden="true" />;
}

const NEXT_COPY = {
  publish: 'nextPublish',
  consensus: 'nextConsensus',
  manager: 'nextManager',
} as const satisfies Record<NextStep, string>;

/** The line under the status. What is missing goes before who acts next: it is the next thing to do. */
function lineUnder({status, next, unanswered}: ArticleStanding): string | null {
  if (unanswered > 0) {
    const one = unanswered === 1;
    const key = status === 'published' ? (one ? 'unansweredOne' : 'unansweredMany') : one ? 'yourUnansweredOne' : 'yourUnansweredMany';
    return t('hitl', key).replace('{{n}}', String(unanswered));
  }
  return next && t('hitl', NEXT_COPY[next]);
}

export function ArticleStatusMark(standing: ArticleStanding) {
  const {status, percent} = standing;
  const line = lineUnder(standing);
  const mark = (
    <span className="inline-flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[12px] text-foreground">
      <Mark status={status} percent={percent} />
      <span className="truncate tabular-nums">
        {status === 'in_progress' ? `${statusLabel(status)} · ${percent}%` : statusLabel(status)}
      </span>
    </span>
  );
  if (!line) return mark;
  return (
    <span className="flex min-w-0 flex-col">
      {mark}
      <span className={`pl-5 text-[11px] leading-tight ${standing.unanswered > 0 ? 'text-warning' : 'text-muted-foreground'}`}>
        {line}
      </span>
    </span>
  );
}

/** What each status means. A popover, not a tooltip: it also opens by touch. */
export function ArticleStatusLegend({statuses}: {statuses: readonly ArticleStatus[]}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <IconButton size="icon-xs" label={t('hitl', 'statusLegend')} icon={<Info />} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <dl className="space-y-2.5">
          {statuses.map((status) => (
            <div key={status} className="flex items-start gap-2">
              <span className="mt-0.5"><Mark status={status} percent={40} /></span>
              <div>
                <dt className="text-[13px] font-medium">{statusLabel(status)}</dt>
                <dd className="text-[12px] text-muted-foreground">{t('hitl', STATUS_COPY[status].hint)}</dd>
              </div>
            </div>
          ))}
        </dl>
      </PopoverContent>
    </Popover>
  );
}
