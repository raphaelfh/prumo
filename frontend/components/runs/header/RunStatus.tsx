import { useState } from 'react';
import { ChevronDown, Circle, CircleCheck, GitFork, ListChecks, Lock, UserRound } from 'lucide-react';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { t } from '@/lib/copy';
import { useRunHeader } from './RunHeaderContext';
import {
  chipFigure,
  chipState,
  stageNodeStates,
  type ChipFigure,
  type ChipState,
  type StageKey,
  type StageNode,
} from './stage';

const AVATAR = ['bg-reviewer-1', 'bg-reviewer-2', 'bg-reviewer-3', 'bg-reviewer-4', 'bg-reviewer-5'];

const DOT_BG: Record<ChipState, string> = {
  pending: 'bg-muted-foreground/50',
  extract: 'bg-info',
  consensus: 'bg-info',
  finalized: 'bg-success',
  cancelled: 'bg-destructive',
};

const CHIP_COPY: Record<ChipState, 'stagePending' | 'stageExtract' | 'stageConsensus' | 'stageFinalized' | 'stageCancelled'> = {
  pending: 'stagePending',
  extract: 'stageExtract',
  consensus: 'stageConsensus',
  finalized: 'stageFinalized',
  cancelled: 'stageCancelled',
};

/** Kind-aware stage label key — QA calls the extract stage "Assessment".
 *  StageKey ⊂ ChipState, so one lookup serves the chip AND the timeline. */
function labelKeyFor(key: StageKey | ChipState, kind: string) {
  return key === 'extract' && kind === 'qa' ? ('stageAssessment' as const) : CHIP_COPY[key as ChipState];
}

const STATE_COPY: Record<StageNode['state'], 'stageStateDone' | 'stageStateCurrent' | 'stageStateUpcoming' | 'stageStateCancelled'> = {
  done: 'stageStateDone',
  current: 'stageStateCurrent',
  future: 'stageStateUpcoming',
  cancelled: 'stageStateCancelled',
};

const ROLE_COPY = {
  manager: 'roleManager',
  reviewer: 'roleReviewer',
  consensus: 'roleConsensus',
  viewer: 'roleViewer',
} as const;

/** Anonymous reviewer dots. `className` sets the edge that separates them, which follows the surface. */
function ReviewerDots({ count, className, testId }: { count: number; className?: string; testId?: string }) {
  const shown = Math.min(count, 3);
  return (
    <span className={cn('flex shrink-0 items-center -space-x-1.5', className)} data-testid={testId} aria-hidden="true">
      {Array.from({ length: shown }).map((_, i) => (
        <span key={i} className={cn('h-3.5 w-3.5 rounded-full border border-inherit', AVATAR[i % AVATAR.length])} />
      ))}
      {count > shown && <span className="pl-2 text-[10px] text-muted-foreground">+{count - shown}</span>}
    </span>
  );
}

function NodeIcon({ node }: { node: StageNode }) {
  if (node.state === 'done') return <CircleCheck className="h-3.5 w-3.5 text-success" aria-hidden="true" />;
  if (node.state === 'current') return <span className="mx-[3.5px] h-[7px] w-[7px] rounded-full bg-info" aria-hidden="true" />;
  if (node.key === 'finalized') return <Lock className="h-3.5 w-3.5 text-muted-foreground/50" aria-hidden="true" />;
  return <Circle className={cn('h-3.5 w-3.5', node.state === 'cancelled' ? 'text-destructive' : 'text-muted-foreground/50')} aria-hidden="true" />;
}

const fill = (copy: string, done: number | string, total: number) =>
  copy.replace('{{done}}', String(done)).replace('{{total}}', String(total));

/** The figure as the chip prints it. */
function figureText(figure: ChipFigure): string {
  if (figure.kind === 'toResolve') return t('runs', 'chipToResolve').replace('{{count}}', String(figure.count));
  // FIGURE SPACE (U+2007) is one digit wide, so with `tabular-nums` the chip
  // keeps its width while the form is filled. An escape on purpose: the literal
  // character is invisible in source.
  const done = String(figure.done).padStart(String(figure.total).length, '\u2007');
  return fill(t('runs', figure.kind === 'required' ? 'chipRequired' : 'reviewersReadyHint'), done, figure.total);
}

/** The figure in full words, for the chip's accessible name. */
function figureLabel(figure: ChipFigure): string {
  if (figure.kind === 'toResolve') return figureText(figure);
  return fill(t('runs', figure.kind === 'required' ? 'statusRequiredFields' : 'chipReadyLabel'), figure.done, figure.total);
}

/**
 * RunHeader.RunStatus — the unified status cluster (spec 2026-07-02, figure
 * and dots per spec 2026-12-29).
 *
 * One stage chip, which never drops, carrying the one figure that matters to
 * this person (`chipFigure`) and the anonymous reviewer dots. It opens the
 * status popover: kind-aware 3-node timeline with role-voiced explainers, field
 * progress, reviewer counts, arbitrator-only divergences, the caller's role
 * with the blind reveal, and the revision note.
 *
 * The chip's `aria-label` replaces its content, so it must say everything the
 * chip can show at ANY width.
 *
 * Divergence UI keys off the arbitrator capability derived from the context
 * `role` — never off divergence data merely arriving empty (blind reviewers'
 * data is server-scrubbed, but the gate must not rely on that alone).
 *
 * Optionally controlled (`open`/`onOpenChange`) so the Cmd-K palette's
 * "View run status" action can drive it; uncontrolled by default.
 */
export function RunStatus({ open, onOpenChange }: { open?: boolean; onOpenChange?: (o: boolean) => void }) {
  const { kind, stage, isRevision, role, alone, isBlind, canReveal, onReveal, progress, reviewers, onJumpToDivergence } = useRunHeader();
  const [uncontrolled, setUncontrolled] = useState(false);
  const actualOpen = open ?? uncontrolled;
  const setOpen = (o: boolean) => {
    onOpenChange?.(o);
    if (open === undefined) setUncontrolled(o);
  };

  const cs = chipState(stage);
  const chipLabel = t('runs', labelKeyFor(cs, kind));
  const isArbiter = role === 'manager' || role === 'consensus';
  // Alone there is nothing to compare; a consensus begun before that is still told.
  const nodes = stageNodeStates(stage).filter((node) => node.key !== 'consensus' || !alone || stage === 'consensus');
  const hasReviewers = reviewers.count > 0 && !alone;
  // A viewer waits for the published answers, whoever gave them.
  const tellsBlind = !!role && role !== 'viewer' && isBlind && !alone;
  const showDivergent = isArbiter && reviewers.unresolved > 0;
  const figure = chipFigure({ stage, role, progress, reviewers });
  const explainFor = (key: StageKey): string => {
    if (key === 'finalized') return t('runs', role === 'viewer' ? 'stageExplainFinalizedViewer' : 'stageExplainFinalized');
    if (key === 'consensus') return t('runs', isArbiter ? 'stageExplainConsensusArbiter' : 'stageExplainConsensus');
    if (role === 'viewer') return t('runs', 'stageExplainExtractViewer');
    if (alone) return t('runs', 'stageExplainExtractAlone');
    return t('runs', isArbiter ? 'stageExplainExtractArbiter' : 'stageExplainExtract');
  };
  // A blind caller is sent their own answers only, so what they see counts nobody.
  const answered = hasReviewers && !isBlind && t('runs', 'reviewersAnswered')
    .replace('{{count}}', String(reviewers.count))
    .replace('{{required}}', String(reviewers.required));
  const finished = (copy: 'reviewersReadyHint' | 'chipReadyLabel') =>
    hasReviewers && reviewers.ready != null && reviewers.readyTotal != null && fill(t('runs', copy), reviewers.ready, reviewers.readyTotal);
  const reviewersLine = answered
    ? [answered, finished('reviewersReadyHint')].filter(Boolean).join(' · ')
    : finished('chipReadyLabel');

  const differLabel = t('runs', 'reviewersDiffer').replace('{{count}}', String(reviewers.unresolved));
  const chipName = [
    t('runs', 'runStatusChipLabel').replace('{{stage}}', chipLabel),
    figure && figureLabel(figure),
    showDivergent && figure?.kind !== 'toResolve' && differLabel,
    figure?.kind !== 'ready' && answered,
  ]
    .filter(Boolean)
    .join(', ');

  return (
    <Popover open={actualOpen} onOpenChange={setOpen}>
      <div className="mr-auto flex min-w-0 shrink-0 items-center @[40rem]/headerbar:mr-0">
        <PopoverTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={chipName}
            data-testid="run-stage-current"
            data-stage={cs}
            className="shrink-0 gap-1.5 font-medium"
          >
            <span className={cn('h-[7px] w-[7px] rounded-full', DOT_BG[cs])} aria-hidden="true" />
            {/* Shown on the phone's second row (status sits alone on its left) and
                on the wide bar; folded only at 40-64rem, where one row holds it all. */}
            <span className="@[40rem]/headerbar:hidden @[64rem]/headerbar:inline">{chipLabel}</span>
            {figure && (
              <span
                className={cn(
                  'font-normal tabular-nums @[64rem]/headerbar:inline',
                  // The phone's row has room for a reviewer's own count only.
                  figure.kind === 'required' ? '@[40rem]/headerbar:hidden' : 'hidden',
                  figure.kind === 'toResolve' ? 'text-warning' : 'text-muted-foreground',
                )}
              >
                {figureText(figure)}
              </span>
            )}
            {reviewers.count > 1 && (
              <ReviewerDots
                count={reviewers.count}
                testId="run-status-dots"
                className="hidden border-background @[80rem]/headerbar:flex"
              />
            )}
            <ChevronDown className="hidden h-3 w-3 text-muted-foreground @[64rem]/headerbar:block" aria-hidden="true" />
            {showDivergent && (
              <span
                className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-warning ring-2 ring-background"
                data-testid="run-status-divergent"
                aria-hidden="true"
              />
            )}
          </Button>
        </PopoverTrigger>
      </div>
      <PopoverContent
        align="start"
        className="w-72 p-0 text-[13px]"
        aria-label={t('runs', 'runStatusLabel')}
        data-testid="run-status-popover"
      >
        <ol className="flex flex-col gap-2.5 border-b px-4 py-3">
          {nodes.map((node) => (
            <li key={node.key} className="flex items-start gap-2.5" data-state={node.state}>
              <span className="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center">
                <NodeIcon node={node} />
              </span>
              <span className="min-w-0">
                <span className={cn('font-medium', node.state === 'current' ? 'text-foreground' : 'text-muted-foreground')}>
                  {t('runs', labelKeyFor(node.key, kind))}
                </span>
                <span className="sr-only">
                  {', '}
                  {t('runs', node.key === 'finalized' && node.state === 'future' ? 'stageStateLocked' : STATE_COPY[node.state])}
                </span>
                <span className="mt-0.5 block text-xs text-muted-foreground">{explainFor(node.key)}</span>
              </span>
            </li>
          ))}
        </ol>
        <div className="flex flex-col gap-2 px-4 py-3 text-muted-foreground">
          {/* QA passes an empty progress vector (its publish gate has no
              per-field completeness) — "0 of 0" would be noise, hide it. */}
          {progress.total > 0 && (
            <div className="flex items-center gap-2">
              <ListChecks className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              {fill(t('runs', 'statusRequiredFields'), progress.completed, progress.total)}
            </div>
          )}
          {reviewersLine && (
            <div className="flex items-center gap-2">
              <ReviewerDots count={reviewers.count} className="border-popover" />
              <span>{reviewersLine}</span>
            </div>
          )}
          {showDivergent && (
            <div className="flex items-center gap-2">
              <GitFork className="h-3.5 w-3.5 shrink-0 text-warning" strokeWidth={1.5} aria-hidden="true" />
              {differLabel}
              {onJumpToDivergence && (
                <Button size="xs" variant="outline" className="ml-auto" onClick={() => { setOpen(false); onJumpToDivergence(); }}>
                  {t('runs', 'statusViewDivergence')}
                </Button>
              )}
            </div>
          )}
          {role && (
            <div className="flex items-center gap-2">
              <UserRound className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <span>
                {t('runs', 'statusYourRole').replace('{{role}}', t('common', ROLE_COPY[role]))}
                {tellsBlind && ` · ${t('runs', 'blindSuffix')}`}
              </span>
              {canReveal && onReveal && (
                <Button size="xs" variant="outline" className="ml-auto" onClick={() => { setOpen(false); onReveal(); }}>
                  {t('runs', 'reveal')}
                </Button>
              )}
            </div>
          )}
          {tellsBlind && (
            <div className="text-xs">{t('runs', 'blindExplainer')}</div>
          )}
          {isRevision && (
            <div className="text-xs">{t('runs', 'statusRevisionNote')}</div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
