import {useQueryClient} from '@tanstack/react-query';
import {useRef, type ReactNode} from 'react';
import {useSearchParams} from 'react-router';

import {AddKey, EngineWayOn} from '@/components/ai/EngineProblem';
import {engineSentence, OUTCOME_CLASS} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {useRefusalFocus} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraftState} from '@/services/protocolDraftService';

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
  problem: NonNullable<ProtocolDraftState['engine_problem']>;
  refused: boolean;
  /** The engine is the project's again, and this block is about to go: focus moves to the text. */
  onRepaired: () => void;
  /** Another way on, beside these. */
  children?: ReactNode;
}

/** Where no draft can start: why, and the ways on, in place of its button. */
export function NoEngine({projectId, state, problem, refused, onRepaired, children}: NoEngineProps) {
  const line = useRef<HTMLParagraphElement>(null);
  useRefusalFocus(line, refused);
  const connect = useConnectAgent();
  const queryClient = useQueryClient();
  const others = (
    <>
      {children}
      <Button type="button" size="sm" variant="outline" onClick={connect}>
        {t('protocolStart', 'draftConnectAgent')}
      </Button>
    </>
  );
  return (
    <div className="space-y-2">
      <p ref={line} tabIndex={-1} role="status" className={`${OUTCOME_CLASS} text-[13px] text-foreground`}>
        {engineSentence(state)}
      </p>
      {problem === 'PROTOCOL_DRAFT_LIMIT' ? (
        <AddKey projectId={projectId} variant="default">
          {others}
        </AddKey>
      ) : (
        <EngineWayOn
          problem={problem}
          projectId={projectId}
          variant="default"
          again={(act) => {
            // The button is disabled while it waits, and would drop the focus.
            line.current?.focus();
            act();
          }}
          onChanged={() => {
            // Not from somebody who went elsewhere meanwhile.
            if (document.activeElement === line.current) onRepaired();
            void queryClient.invalidateQueries({queryKey: protocolKeys.draft(projectId)});
          }}
        >
          {others}
        </EngineWayOn>
      )}
    </div>
  );
}
