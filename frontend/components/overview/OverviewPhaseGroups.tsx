/**
 * One screening phase as two separate labelled groups: the caller's own work and the team's
 * progress. Never summed: each group prints only its own figures.
 */
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type OverviewKey = Parameters<typeof t<'overview'>>[1];

/** A counted line; `one` is the singular copy key, read when n is exactly 1. */
export function count(key: OverviewKey, n: number, one?: OverviewKey) {
  return t('overview', n === 1 && one ? one : key).replace('{{n}}', String(n));
}

type Phase = NonNullable<ProjectOverviewRead['screening']['title_abstract']>;

export function OverviewPhaseGroups({phaseLabel, phase}: {phaseLabel: string; phase: Phase}) {
  const {team, personal} = phase;
  return (
    <div className="flex flex-col gap-3">
      {personal !== null && (
        <div
          role="group"
          aria-label={t('overview', 'groupYourWork').replace('{{phase}}', phaseLabel)}
          className="flex flex-col gap-1"
        >
          <p className="text-[13px] text-foreground">
            {count('toScreen', personal.to_screen)}
          </p>
          {personal.conflicts_for_you !== null && personal.conflicts_for_you > 0 && (
            <p className="text-[13px] text-foreground">
              {count('conflictsToResolve', personal.conflicts_for_you, 'conflictsToResolveOne')}
            </p>
          )}
        </div>
      )}
      <div
        role="group"
        aria-label={t('overview', 'groupTeam').replace('{{phase}}', phaseLabel)}
        className="flex flex-col gap-1"
      >
        <p className="text-[13px] text-foreground">
          {t('overview', 'teamDecided')
            .replace('{{decided}}', String(team.decided))
            .replace('{{enrolled}}', String(team.enrolled))}
        </p>
      </div>
    </div>
  );
}
