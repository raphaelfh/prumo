/**
 * Why the AI cannot run, and the way on: the one block for it wherever the AI is used. The
 * sentence is `lib/ai/engineProblem`'s; a place with its own sentence takes `EngineWayOn` alone.
 */
import type {ReactNode} from 'react';

import {GuardedLink} from '@/components/layout/GuardedLink';
import {Button, type ButtonProps} from '@/components/ui/button';
import {useClearMyEngine} from '@/hooks/extraction/useLlmEngine';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {useReturnState} from '@/hooks/useWayBack';
import {engineProblemSentence, type EngineProblemCode} from '@/lib/ai/engineProblem';
import {t} from '@/lib/copy';
import {aiEngineHref, INTEGRATIONS_HREF} from '@/lib/routes';

/** Runs what a button does that goes as it is pressed, after giving the focus to what stays. */
type Again = (act: () => void) => void;

interface EngineProblemProps {
  problem: EngineProblemCode;
  projectId: string;
  again?: Again;
  /** The person uses the project's engine from now on. */
  onChanged?: () => void;
  /** Of the first button: filled where nothing else on the screen is. */
  variant?: ButtonProps['variant'];
  /** On the page with the project's engine and keys, which needs no link to itself. */
  onProjectPage?: boolean;
  /** Another way on, beside these. */
  children?: ReactNode;
}

export function EngineProblem(props: EngineProblemProps) {
  return (
    <div className="grid justify-items-start gap-2 text-[13px] text-foreground">
      <p>{engineProblemSentence(props.problem)}</p>
      <EngineWayOn {...props} />
    </div>
  );
}

const atOnce: Again = (act) => act();

export function EngineWayOn({
  problem,
  projectId,
  again = atOnce,
  onChanged,
  variant = 'outline',
  onProjectPage = false,
  children,
}: EngineProblemProps) {
  const clearMine = useClearMyEngine(projectId);
  if (problem === 'MISSING_API_KEY') {
    return (
      <AddKey projectId={projectId} variant={variant} onProjectPage={onProjectPage}>
        {children}
      </AddKey>
    );
  }
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        {problem === 'ENGINE_RETIRED' ? (
          <ChooseEngine projectId={projectId} again={again} variant={variant} onProjectPage={onProjectPage} />
        ) : (
          <Button
            type="button"
            variant={variant}
            size="sm"
            disabled={clearMine.isPending}
            onClick={() => again(() => clearMine.mutate(undefined, {onSuccess: onChanged}))}
          >
            {t('protocolStart', 'draftUseProjectEngine')}
          </Button>
        )}
        {children}
      </div>
      {clearMine.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {t('protocolStart', 'draftUseProjectEngineFailed')}
        </p>
      )}
    </>
  );
}

/**
 * A key of one's own, or a manager's for everybody. Until the role is known, and when it cannot be
 * read, it says what holds for everybody.
 */
export function AddKey({
  projectId,
  variant,
  onProjectPage = false,
  children,
}: Pick<EngineProblemProps, 'projectId' | 'variant' | 'onProjectPage' | 'children'>) {
  const {isManager} = useProjectMemberRole(projectId);
  const state = useReturnState();
  const who = !isManager ? 'whoAnyone' : onProjectPage ? 'whoHere' : 'whoManager';
  return (
    <>
      <p className="text-[13px] text-muted-foreground">{t('aiKey', who)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant={variant} size="sm">
          <GuardedLink to={INTEGRATIONS_HREF} state={state}>
            {t('aiKey', isManager && onProjectPage ? 'addMine' : 'add')}
          </GuardedLink>
        </Button>
        {isManager && !onProjectPage && (
          <Button asChild variant="outline" size="sm">
            <GuardedLink to={aiEngineHref(projectId)} state={state}>
              {t('aiKey', 'addForProject')}
            </GuardedLink>
          </Button>
        )}
        {children}
      </div>
    </>
  );
}

/** The way on when the project's engine is gone. The role is read only once somebody asks why. */
function ChooseEngine({
  projectId,
  again,
  variant,
  onProjectPage,
}: Required<Pick<EngineProblemProps, 'projectId' | 'again' | 'onProjectPage'>> & Pick<EngineProblemProps, 'variant'>) {
  const {role, isManager, loading, reload} = useProjectMemberRole(projectId);
  const state = useReturnState();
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
  // The choice itself is on that page.
  if (onProjectPage) return null;
  return (
    <Button asChild variant={variant} size="sm">
      <GuardedLink to={aiEngineHref(projectId)} state={state}>
        {t('protocolStart', 'draftChooseEngine')}
      </GuardedLink>
    </Button>
  );
}
