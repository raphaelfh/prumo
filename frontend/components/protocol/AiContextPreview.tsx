import {ChevronRight} from 'lucide-react';

import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {COARSE_HIT} from '@/components/ui/touch';
import {t} from '@/lib/copy';

/** What reaches the AI of the review question: the server's limit, as the prompt applies it. */
const AI_CONTEXT_LIMIT = 4000;

/** The text the AI is sent, as the last save left it: the server owns it, the form does not change it. */
export function AiContextPreview({preview}: {preview: string | null}) {
  const counter = t('protocol', 'previewCounter')
    .replace('{{n}}', (preview?.length ?? 0).toLocaleString('en-US'))
    .replace('{{max}}', AI_CONTEXT_LIMIT.toLocaleString('en-US'));
  return (
    <Collapsible className="space-y-1.5">
      <div className="flex items-center justify-between gap-3 text-[13px]">
        <CollapsibleTrigger className={`group relative flex items-center gap-1 rounded-sm font-medium text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}>
          <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
          {t('protocol', 'previewTitle')}
        </CollapsibleTrigger>
        <span className="text-muted-foreground">{preview === null ? t('protocol', 'previewEmpty') : counter}</span>
      </div>
      {preview !== null && preview.length >= AI_CONTEXT_LIMIT && (
        <p role="alert" className="text-[13px] text-warning">
          {t('protocol', 'previewLimit')}
        </p>
      )}
      <CollapsibleContent>
        <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-muted/50 p-3 font-sans text-[13px] text-foreground">
          {preview ?? t('protocol', 'previewEmpty')}
        </pre>
      </CollapsibleContent>
    </Collapsible>
  );
}
