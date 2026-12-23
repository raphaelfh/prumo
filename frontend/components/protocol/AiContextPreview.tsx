import {ChevronRight} from 'lucide-react';

import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {COARSE_HIT} from '@/components/ui/touch';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {AI_CONTEXT_LIMIT} from '@/lib/protocol/rules';

/** Says that the text for the AI is cut, when it is: the rule and the words once, for both views. */
export function AiLimitWarning({preview}: {preview: string | null}) {
  if (preview === null || preview.length < AI_CONTEXT_LIMIT) return null;
  return (
    <p role="alert" className="text-[13px] text-warning">
      {fillCopy(t('protocol', 'previewLimit'), {max: AI_CONTEXT_LIMIT.toLocaleString('en-US')})}
    </p>
  );
}

/** The text the AI is sent, as the last save left it: the server owns it, the form does not change it. */
export function AiContextPreview({preview}: {preview: string | null}) {
  const max = AI_CONTEXT_LIMIT.toLocaleString('en-US');
  const counter = fillCopy(t('protocol', 'previewCounter'), {n: (preview?.length ?? 0).toLocaleString('en-US'), max});
  return (
    <Collapsible className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <CollapsibleTrigger className={`group relative flex items-center gap-1 rounded-sm font-medium text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}>
          <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
          {t('protocol', 'previewTitle')}
        </CollapsibleTrigger>
        <span className="text-muted-foreground">{preview === null ? t('protocol', 'previewEmpty') : counter}</span>
      </div>
      <AiLimitWarning preview={preview} />
      <CollapsibleContent>
        <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 font-sans text-[13px] text-foreground">
          {preview ?? t('protocol', 'previewEmpty')}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
}
