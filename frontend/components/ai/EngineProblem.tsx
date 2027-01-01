/** Why the AI cannot be asked, and the way on. */
import {GuardedLink} from '@/components/layout/GuardedLink';
import {Button} from '@/components/ui/button';
import {useClearMyEngine} from '@/hooks/extraction/useLlmEngine';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import type {SuggestionsRead} from '@/services/suggestionService';

type Problem = NonNullable<SuggestionsRead['engine_problem']>;

const PROBLEM: Record<Problem, () => string> = {
  MISSING_API_KEY: () => t('suggest', 'noKey'),
  ENGINE_RETIRED: () => t('protocolStart', 'draftEngineRetired'),
  OWN_ENGINE_RETIRED: () => t('protocolStart', 'draftOwnEngineRetired'),
  LLM_ENDPOINT_UNAVAILABLE: () => t('protocolStart', 'draftConnectionUnavailable'),
};

/** Runs what a button does that goes as it is pressed, after giving the focus to what stays. */
type Again = (act: () => void) => void;

interface EngineProblemProps {
  problem: Problem;
  projectId: string;
  again: Again;
  /** The person uses the project's engine from now on. */
  onChanged: () => void;
}

export function EngineProblem({problem, projectId, again, onChanged}: EngineProblemProps) {
  const clearMine = useClearMyEngine(projectId);
  return (
    <div className="grid justify-items-start gap-1">
      <p>{PROBLEM[problem]()}</p>
      {problem === 'MISSING_API_KEY' ? (
        <Button asChild variant="outline" size="sm">
          <GuardedLink to="/settings?tab=integrations">{t('protocolStart', 'draftAddKey')}</GuardedLink>
        </Button>
      ) : problem === 'ENGINE_RETIRED' ? (
        <ChooseEngine projectId={projectId} again={again} />
      ) : (
        <Button
          variant="outline"
          size="sm"
          disabled={clearMine.isPending}
          onClick={() => again(() => clearMine.mutate(undefined, {onSuccess: onChanged}))}
        >
          {t('protocolStart', 'draftUseProjectEngine')}
        </Button>
      )}
      {clearMine.isError && (
        <p role="alert" className="text-destructive">
          {t('protocolStart', 'draftUseProjectEngineFailed')}
        </p>
      )}
    </div>
  );
}

/** The way on when the project's engine is gone. The role is read only once somebody asks why. */
function ChooseEngine({projectId, again}: {projectId: string; again: Again}) {
  const {role, isManager, loading, reload} = useProjectMemberRole(projectId);
  if (loading) return null;
  if (role === null) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-x-2">
        <p className="text-destructive">{t('suggest', 'roleUnread')}</p>
        <Button variant="ghost" size="xs" onClick={() => again(() => void reload())}>
          {t('strategy', 'retry')}
        </Button>
      </div>
    );
  }
  if (!isManager) return <p>{t('suggest', 'managerChooses')}</p>;
  return (
    <Button asChild variant="outline" size="sm">
      <GuardedLink to={`/projects/${projectId}?tab=settings&section=ai-engine`}>{t('protocolStart', 'draftChooseEngine')}</GuardedLink>
    </Button>
  );
}
