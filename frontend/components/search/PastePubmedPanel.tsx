/** Paste a PubMed query, see what PubMed makes of it, then run it as a search of the project. */
import {useEffect, useId, useRef} from 'react';

import {PubmedCheckResult} from '@/components/search/PubmedCheckResult';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useCheckPubmedQuery, useRunPubmedQuery} from '@/hooks/search/usePubmedSearch';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';
import type {PubmedSearchStarted} from '@/services/searchService';

/** The server's cap. */
const MAX_QUERY_LENGTH = 50_000;

interface PastePubmedPanelProps {
  projectId: string;
  text: string;
  onTextChange: (text: string) => void;
  onSaved: (started: PubmedSearchStarted) => void;
  onClose: () => void;
}

export function PastePubmedPanel({projectId, text, onTextChange, onSaved, onClose}: PastePubmedPanelProps) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const check = useCheckPubmedQuery(projectId);
  const run = useRunPubmedQuery(projectId);
  useEffect(() => box.current?.focus(), []);

  const result = check.data;
  const outdated = result !== undefined && check.variables !== text;
  const canRun = result !== undefined && !outdated && result.count <= result.limit;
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
        <Label htmlFor={`${id}-query`}>{t('search', 'pasteLabel')}</Label>
        <Textarea
          ref={box}
          id={`${id}-query`}
          size="sm"
          className="min-h-24"
          value={text}
          maxLength={MAX_QUERY_LENGTH}
          placeholder={t('search', 'pastePlaceholder')}
          readOnly={run.isPending}
          onChange={(e) => {
            run.reset();
            onTextChange(e.target.value);
          }}
        />
        <p className="text-muted-foreground">{t('search', 'sentToPubmed')}</p>
      </div>

      {result && <PubmedCheckResult result={result} askedAt={check.submittedAt} outdated={outdated} />}
      {error && (
        <p role="alert" className="max-w-[36em] break-words text-destructive">
          {error}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={canRun ? 'outline' : 'default'}
          disabled={text.trim() === '' || check.isPending || run.isPending}
          onClick={() => {
            run.reset();
            check.mutate(text);
          }}
        >
          {check.isPending ? t('search', 'checking') : t('search', 'check')}
        </Button>
        {result && (
          <Button
            size="sm"
            variant={canRun ? 'default' : 'outline'}
            disabled={!canRun || run.isPending}
            onClick={() => run.mutate(text, {onSuccess: onSaved})}
          >
            {run.isPending
              ? t('search', 'running')
              : result.count === 0
                ? t('search', 'runZero')
                : fill(t('search', 'run'), {n: result.count.toLocaleString('en-US')})}
          </Button>
        )}
      </div>

      <p className="max-w-[36em] text-muted-foreground">
        {t('search', 'credit')}{' '}
        <a
          className="underline underline-offset-2 hover:text-foreground"
          href="https://www.ncbi.nlm.nih.gov/home/about/policies/"
          target="_blank"
          rel="noreferrer"
        >
          {t('search', 'creditLink')}
        </a>
      </p>
    </section>
  );
}
