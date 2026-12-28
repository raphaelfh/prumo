/**
 * The AI-use statement on the PRISMA page: the sentences Methods has, from the same facts. Nothing while
 * they are read, when they cannot be, and when no use of AI is stored, which is not the same as none.
 */
import {Check, Copy} from 'lucide-react';
import {useId} from 'react';

import {Button} from '@/components/ui/button';
import {useMethodsFacts} from '@/hooks/reporting/useMethodsFacts';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {t} from '@/lib/copy';
import {aiUseStatement} from '@/lib/reporting/aiText';

export function AiUseStatement({projectId}: {projectId: string}) {
  const facts = useMethodsFacts(projectId);
  const {copied, copy} = useCopyToClipboard();
  const headingId = useId();
  const text = facts.data ? aiUseStatement(facts.data) : null;
  if (text === null) return null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col items-start gap-2">
      <h3 id={headingId} className="text-sm font-semibold text-foreground">
        {t('screeningAi', 'mUse')}
      </h3>
      <p className="select-text text-[13px] text-foreground wrap-anywhere">{text}</p>
      <Button size="sm" variant="outline" onClick={() => copy(text)}>
        {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
        {copied ? t('reporting', 'methodsCopied') : t('reporting', 'methodsCopy')}
      </Button>
    </section>
  );
}
