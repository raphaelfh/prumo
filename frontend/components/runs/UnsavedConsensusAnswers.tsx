/**
 * What somebody wrote in consensus and could not save, once the row it was written in is gone: the article
 * was published, or this person may not settle it any more. The text stays here to be copied.
 */
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import type { ConsensusDraft, ConsensusDrafts } from '@/hooks/runs/useConsensusDrafts';
import { t } from '@/lib/copy';
import { answerText } from '@/lib/runs/answerText';

function textOf({ value, rationale, field }: ConsensusDraft): string {
  const reason = rationale.trim();
  return [
    answerText(value, field),
    reason ? t('consensus', 'resolvedRationale').replace('{{text}}', () => reason) : null,
  ].filter(Boolean).join('\n');
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(t('protocolStart', 'textCopied'));
  } catch {
    toast.error(t('common', 'copyFailed'));
  }
}

/** `placed`: the coordinates whose row is on screen, where the editor itself shows the text. */
export function UnsavedConsensusAnswers({ drafts, placed }: { drafts: ConsensusDrafts; placed: ReadonlySet<string> }) {
  const lost = drafts.typed.filter((key) => !placed.has(key));
  if (lost.length === 0) return null;
  return (
    <section
      aria-label={t('consensus', 'unsavedTitle')}
      className="max-h-[40vh] space-y-3 overflow-y-auto border-b border-warning/30 bg-warning/5 px-4 py-2 text-sm"
    >
      <h2 className="text-xs font-medium text-warning">{t('consensus', 'unsavedTitle')}</h2>
      {lost.map((key) => {
        const draft = drafts.open[key];
        const text = textOf(draft);
        return (
          <div key={key} className="space-y-1">
            <p className="text-xs text-muted-foreground">{draft.question}</p>
            <p className="whitespace-pre-wrap wrap-anywhere">{text}</p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => void copy(text)}>{t('consensus', 'unsavedCopy')}</Button>
              <Button size="sm" variant="ghost" onClick={() => drafts.close(key)}>{t('consensus', 'unsavedDiscard')}</Button>
            </div>
          </div>
        );
      })}
    </section>
  );
}
