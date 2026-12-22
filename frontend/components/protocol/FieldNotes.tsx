import {t} from '@/lib/copy';

/** The ids a control is described by: the AI mark and the limit message, when they are there. */
export function describedBy(id: string, aiDraft: boolean, error?: string): string | undefined {
  const ids = [aiDraft ? `${id}-ai` : '', error ? `${id}-error` : ''].filter(Boolean);
  return ids.length > 0 ? ids.join(' ') : undefined;
}

/** Marks text an AI wrote and nobody has changed. */
export function AiMark({id}: {id: string}) {
  return (
    <span id={`${id}-ai`} className="text-[11px] text-muted-foreground">
      {t('protocol', 'aiDraftMark')}
    </span>
  );
}

export function FieldError({id, message}: {id: string; message?: string}) {
  if (!message) return null;
  return (
    <p id={`${id}-error`} className="text-[13px] text-destructive">
      {message}
    </p>
  );
}
