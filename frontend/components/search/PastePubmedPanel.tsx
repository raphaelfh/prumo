/** Paste a PubMed query, see what PubMed makes of it, then run it as a search of the project. */
import {useEffect, useId, useRef} from 'react';

import {PubmedCheckResult} from '@/components/search/PubmedCheckResult';
import {PubmedCredit} from '@/components/search/PubmedCredit';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useForgetRunOnClose} from '@/hooks/search/useHeldRun';
import {useCheckPubmedQuery, type useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';
import {MAX_QUERY_LENGTH, runLabel} from '@/lib/search/sources';
import type {SearchStarted} from '@/services/searchService';

interface PastePubmedPanelProps {
  projectId: string;
  text: string;
  /** Said above the box: why this text is in it. */
  note?: string;
  onTextChange: (text: string) => void;
  /** Held by the section: a run must not go with the panel. */
  run: ReturnType<typeof useRunPubmedQuery>;
  /** May be called after the panel closed. */
  onSaved: (started: SearchStarted) => void;
  onClose: () => void;
}

export function PastePubmedPanel({projectId, text, note, onTextChange, run, onSaved, onClose}: PastePubmedPanelProps) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const check = useCheckPubmedQuery(projectId);
  useForgetRunOnClose(run);
  useEffect(() => box.current?.focus(), []);

  const result = check.data;
  const outdated = result !== undefined && check.variables !== text;
  // Never cut what was pasted: part of a strategy would run as if it were the whole.
  // Counted in code points, as the server does.
  const tooLong = [...text].length > MAX_QUERY_LENGTH;
  const canRun = result !== undefined && !outdated && !tooLong && result.count <= result.limit;
  // A check saves nothing, so a lost answer to it has nothing to look for in the list.
  const error = run.error
    ? searchErrorMessage(run.error)
    : check.error && (isAnswerLost(check.error) ? t('search', 'errGeneric') : searchErrorMessage(check.error));

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 border-b border-border/40 pb-3">
      <div className="flex max-w-[36em] items-center justify-between gap-3">
        <h2 id={`${id}-title`} className={SECTION_HEADING}>
          {t('search', 'pasteOpen')}
        </h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t('common', 'close')}
        </Button>
      </div>

      <div className="grid max-w-[36em] gap-2">
        {note && <p id={`${id}-note`}>{note}</p>}
        <Label htmlFor={`${id}-query`}>{t('search', 'pasteLabel')}</Label>
        <Textarea
          ref={box}
          id={`${id}-query`}
          size="sm"
          className="min-h-24"
          value={text}
          aria-invalid={tooLong}
          aria-describedby={note && `${id}-note`}
          placeholder={t('search', 'pastePlaceholder')}
          readOnly={run.isBusy}
          onChange={(e) => {
            run.reset();
            onTextChange(e.target.value);
          }}
        />
        {tooLong && (
          <p role="alert" className="text-destructive">
            {fill(t('search', 'queryTooLong'), {n: MAX_QUERY_LENGTH.toLocaleString('en-US')})}
          </p>
        )}
        <p className="text-muted-foreground">{t('search', 'sentToPubmed')}</p>
      </div>

      {result && (
        <PubmedCheckResult
          result={result}
          askedAt={check.submittedAt}
          outdated={outdated ? t('search', 'resultOutdated') : null}
        />
      )}
      {error && (
        <p role="alert" className="max-w-[36em] break-words text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={canRun ? 'outline' : 'default'}
          disabled={text.trim() === '' || tooLong}
          // aria-disabled while busy: a disabled button would drop the focus it holds.
          aria-disabled={check.isPending || run.isBusy}
          onClick={() => {
            if (check.isPending || run.isBusy) return;
            run.reset();
            check.mutate(text);
          }}
        >
          {check.isPending ? t('search', 'checking') : t('search', 'check')}
        </Button>
        {/* A panel opened again during a run has no check, and still shows it running. */}
        {(result || run.isBusy) && (
          <Button
            size="sm"
            variant={canRun ? 'default' : 'outline'}
            disabled={!canRun && !run.isBusy}
            aria-disabled={run.isBusy}
            onClick={() => {
              if (run.isBusy) return;
              run.mutate({query: text}, {onSuccess: onSaved});
            }}
          >
            {runLabel(result?.count ?? 0, run.isBusy)}
          </Button>
        )}
      </div>

      <PubmedCredit />
    </section>
  );
}
