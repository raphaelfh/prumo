/**
 * How far the AI is with deciding alone, for a manager, with Continue when it stalled. Over the list only while
 * something is to go; on the page of the result also what it came to. The end is said once, and the records are read again.
 */
import {useEffect, useRef} from 'react';
import {useQueryClient} from '@tanstack/react-query';

import {Button} from '@/components/ui/button';
import {useAiDecisions, useWriteAiDecisions} from '@/hooks/screening/useAiDecisions';
import {t} from '@/lib/copy';
import {invalidateScreening} from '@/lib/query-keys/screening';
import {decidingLine} from '@/lib/screening/aiDecides';
import {checkErrorMessage} from '@/lib/screening/aiOnly';
import {announce} from '@/lib/screening/announce';
import {isCheckOpen} from '@/lib/screening/home';
import type {ScreeningConfigRead} from '@/services/screeningService';

interface DecidingLineProps {
  projectId: string;
  config: ScreeningConfigRead;
  /** Also once it is done. */
  hasEnd?: boolean;
}

export function DecidingLine({projectId, config, hasEnd = false}: DecidingLineProps) {
  const read = useAiDecisions(projectId, config, true);
  const write = useWriteAiDecisions(projectId);
  const queryClient = useQueryClient();
  const line = read && decidingLine(read, isCheckOpen(config));
  const left = read?.to_go;

  const wasLeft = useRef(false);
  const text = line?.text;
  useEffect(() => {
    if (left === undefined || text === undefined) return;
    if (left === 0 && wasLeft.current) {
      announce(text);
      void invalidateScreening(queryClient, projectId);
    }
    wasLeft.current = left > 0;
  }, [left, text, queryClient, projectId]);

  if (!line || (left === 0 && !hasEnd)) return null;
  return (
    <div data-news={line.canContinue || read.paused ? undefined : ''} className="flex flex-wrap items-center gap-2">
      <p className="tabular-nums">{line.text}</p>
      {line.canContinue && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="text-foreground"
          aria-disabled={write.isBusy}
          onClick={() => write.mutate({action: 'continue'})}
        >
          {t('screeningAiOnly', 'continue')}
        </Button>
      )}
      {write.isError && (
        <p role="alert" className="text-destructive">
          {checkErrorMessage(write.error)}
        </p>
      )}
    </div>
  );
}
