/**
 * One screening phase as two separate labelled groups: the caller's own work and the team's
 * progress. Never summed: each group prints only its own figures.
 */
import {t} from '@/lib/copy';
import type {ProjectOverviewRead} from '@/services/projectOverviewService';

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
            {t('overview', 'toScreen').replace('{{n}}', String(personal.to_screen))}
          </p>
          {personal.conflicts_for_you !== null && personal.conflicts_for_you > 0 && (
            <p className="text-[13px] text-foreground">
              {t('overview', 'conflictsToResolve').replace('{{n}}', String(personal.conflicts_for_you))}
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
