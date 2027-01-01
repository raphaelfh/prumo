import {useQueryClient} from '@tanstack/react-query';
import {useRef} from 'react';
import {useSearchParams} from 'react-router';

import {GuardedLink} from '@/components/layout/GuardedLink';
import {engineSentence, OUTCOME_CLASS} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {useClearMyEngine} from '@/hooks/extraction/useLlmEngine';
import {useRefusalFocus} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraftState} from '@/services/protocolDraftService';

/** The way on from each problem: a key is added in one's own settings, an engine is chosen in the project's, and an
 * own choice that is gone gives way to the project's engine on the spot. */
const WAY_ON = {
  MISSING_API_KEY: 'draftSetUp',
  PROTOCOL_DRAFT_LIMIT: 'draftAddKey',
  ENGINE_RETIRED: 'draftChooseEngine',
  OWN_ENGINE_RETIRED: 'draftUseProjectEngine',
  LLM_ENDPOINT_UNAVAILABLE: 'draftUseProjectEngine',
} as const satisfies Record<NonNullable<ProtocolDraftState['engine_problem']>, string>;

/** Opens the connect dialog, which reads the address; every other part of the address stays. Replaced,
 * not added: Back would open the dialog again. */
export function useConnectAgent(): () => void {
  const [, setSearchParams] = useSearchParams();
  return () =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('connect', 'agent');
        return next;
      },
      {replace: true},
    );
}

interface NoEngineProps {
  projectId: string;
  state: ProtocolDraftState;
  problem: keyof typeof WAY_ON;
  refused: boolean;
  /** The engine is the project's again, and this block is about to go: focus moves to the text. */
  onRepaired: () => void;
}

/** Where no draft can start: why, and the ways on, in place of its button. */
export function NoEngine({projectId, state, problem, refused, onRepaired}: NoEngineProps) {
  const line = useRef<HTMLParagraphElement>(null);
  useRefusalFocus(line, refused);
  const connect = useConnectAgent();
  const queryClient = useQueryClient();
  const clearMine = useClearMyEngine(projectId);
  const wayOn = WAY_ON[problem];
  const backToProjectEngine = () => {
    // The button is disabled while it waits, and would drop the focus.
    line.current?.focus();
    clearMine.mutate(undefined, {
      onSuccess: () => {
        // Not from somebody who went elsewhere meanwhile.
        if (document.activeElement === line.current) onRepaired();
        void queryClient.invalidateQueries({queryKey: protocolKeys.draft(projectId)});
      },
    });
  };
  return (
    <div className="space-y-2">
      <p ref={line} tabIndex={-1} role="status" className={`${OUTCOME_CLASS} text-[13px] text-foreground`}>
        {engineSentence(state)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {wayOn === 'draftUseProjectEngine' ? (
          <Button type="button" size="sm" disabled={clearMine.isPending} onClick={backToProjectEngine}>
            {t('protocolStart', wayOn)}
          </Button>
        ) : (
          <Button asChild size="sm">
            <GuardedLink to={wayOn === 'draftChooseEngine' ? `/projects/${projectId}?tab=settings&section=ai-engine` : '/settings?tab=integrations'}>
              {t('protocolStart', wayOn)}
            </GuardedLink>
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={connect}>
          {t('protocolStart', 'draftConnectAgent')}
        </Button>
      </div>
      {clearMine.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {t('protocolStart', 'draftUseProjectEngineFailed')}
        </p>
      )}
    </div>
  );
}
