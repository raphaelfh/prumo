/**
 * The pieces of a stage card, and one screening phase as two separate labelled groups: the
 * caller's own work and the team's progress. Never summed: each group prints only its own figures.
 */
import type {ReactNode} from 'react';

import {Progress} from '@/components/ui/progress';
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type OverviewKey = Parameters<typeof t<'overview'>>[1];

/** A counted line; `one` is the singular copy key, read when n is exactly 1. */
export function count(key: OverviewKey, n: number, one?: OverviewKey) {
  return t('overview', n === 1 && one ? one : key).replace('{{n}}', String(n));
}

/** The card's one large figure. A state that is a sentence is a `State`, never a `Lead`. */
export const Lead = ({children}: {children: ReactNode}) => (
  <p className="text-xl font-semibold text-foreground">{children}</p>
);

export const State = ({children}: {children: ReactNode}) => <p className="text-[13px] text-foreground">{children}</p>;

export const Muted = ({children}: {children: ReactNode}) => (
  <p className="text-[13px] text-muted-foreground">{children}</p>
);

/** A part of a whole. The words beside it carry the figures, so it is hidden from them. */
export function Bar({part, whole}: {part: number; whole: number}) {
  if (whole <= 0) return null;
  return (
    <Progress
      aria-hidden
      value={Math.min(100, Math.max(0, (part / whole) * 100))}
      className="h-1.5 [&>div]:bg-info"
    />
  );
}

type Phase = NonNullable<ProjectOverviewRead['screening']['title_abstract']>;

/** `note` is one more muted fact about the phase, printed beside the team's progress. */
export function OverviewPhaseGroups({phaseLabel, phase, note}: {phaseLabel: string; phase: Phase; note?: string}) {
  const {team, personal} = phase;
  const decided = t('overview', 'teamDecided')
    .replace('{{decided}}', String(team.decided))
    .replace('{{enrolled}}', String(team.enrolled));
  const bar = <Bar part={team.decided} whole={team.enrolled}/>;
  return (
    <>
      {personal !== null && (
        <div
          role="group"
          aria-label={t('overview', 'groupYourWork').replace('{{phase}}', phaseLabel)}
          className="flex flex-col gap-1"
        >
          {personal.to_screen > 0 ? (
            <>
              <Lead>{count('toScreen', personal.to_screen)}</Lead>
              {personal.conflicts_for_you > 0 && <Muted>{count('forSecondLook', personal.conflicts_for_you)}</Muted>}
            </>
          ) : personal.conflicts_for_you > 0 ? (
            <Lead>{count('forSecondLook', personal.conflicts_for_you)}</Lead>
          ) : (
            <State>{t('overview', 'nothingToScreen')}</State>
          )}
        </div>
      )}
      {/* Without personal work the team's progress is the lead, above its bar. */}
      {personal !== null && bar}
      <div className="flex flex-wrap items-center gap-x-1.5">
        <div
          role="group"
          aria-label={t('overview', 'groupTeam').replace('{{phase}}', phaseLabel)}
          className="flex w-fit flex-col gap-1"
        >
          {personal === null ? <Lead>{decided}</Lead> : <Muted>{decided}</Muted>}
        </div>
        {personal !== null && note !== undefined && (
          <>
            <span aria-hidden className="text-[13px] text-muted-foreground">·</span>
            <Muted>{note}</Muted>
          </>
        )}
      </div>
      {personal === null && (
        <>
          {bar}
          {note !== undefined && <Muted>{note}</Muted>}
        </>
      )}
    </>
  );
}
