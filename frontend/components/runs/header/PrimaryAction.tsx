import { useId } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useRunHeader } from './RunHeaderContext';

export function PrimaryAction() {
  const reasonId = useId();
  const { transition, submitting } = useRunHeader();
  if (!transition) return null;
  // A gated button stays clickable: the click says the reason, or goes to what is missing.
  const reason = transition.gate.ok === false ? transition.gate.reason : null;
  const tooltipText = reason ?? ('tooltip' in transition ? transition.tooltip : undefined);
  const button = (
    <Button
      size="sm"
      onClick={() => void transition.onAdvance()}
      disabled={submitting}
      aria-disabled={reason !== null || undefined}
      aria-describedby={reason !== null ? reasonId : undefined}
      className="shrink-0 whitespace-nowrap font-medium"
    >
      {submitting ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" /> : null}
      {transition.narrowLabel ? (
        <>
          <span className="@[40rem]/headerbar:hidden" aria-hidden="true">{transition.narrowLabel}</span>
          <span className="sr-only @[40rem]/headerbar:not-sr-only">{transition.label}</span>
        </>
      ) : transition.label}
    </Button>
  );
  return (
    <div className="flex items-center gap-2">
      {reason !== null && <span id={reasonId} className="sr-only">{reason}</span>}
      {tooltipText ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent>{tooltipText}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
    </div>
  );
}
