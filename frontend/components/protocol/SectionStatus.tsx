import {Check} from 'lucide-react';

import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';

/**
 * After a section's name, inside its button: done, or how many needed fields are still open.
 * Registration says them as what is left to register.
 */
export function SectionStatus({left, toRegister}: {left: number; toRegister?: boolean}) {
  if (left === 0) {
    return (
      <>
        <Check className="ml-auto h-3.5 w-3.5 shrink-0 text-success" strokeWidth={1.5} aria-hidden="true" />
        <span className="sr-only">, {t('protocol', 'outlineDone')}</span>
      </>
    );
  }
  return (
    <>
      {/* The name and the status are two spans of one button: without this its name runs them together. */}
      <span className="sr-only">, </span>
      <span className="ml-auto shrink-0 text-[11px] font-normal tabular-nums text-muted-foreground in-data-[active=true]:text-foreground">
        {fillCopy(toRegister ? t('protocolFrames', 'toRegister') : t('protocol', 'outlineLeft'), {n: left})}
      </span>
    </>
  );
}
