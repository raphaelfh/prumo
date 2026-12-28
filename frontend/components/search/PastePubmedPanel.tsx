/** Paste a PubMed query, see what PubMed makes of it, then run it as a search of the project. */
import {useEffect, useId, useRef} from 'react';

import {MayGo} from '@/components/search/MayGo';
import type {Unread} from '@/components/search/PubmedPlan';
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
import {isAnswerLost, runErrorMessage, RunNotSent, searchErrorMessage, tooLargeMessage} from '@/lib/search/searchErrors';
import {MAX_QUERY_LENGTH, runLabel} from '@/lib/search/sources';

/** Why the unedited query of *Update search* cannot run now. */
export type UpdateHold = 'stale' | 'asking' | 'unread';

/** The box is named by the action that opened it. */
export type BoxTitle = 'pasteOpen' | 'updateSearch' | 'repeatExact' | 'splitAndRun';

interface PastePubmedPanelProps {
  projectId: string;
  text: string;
  /** What opened the box. */
  title: BoxTitle;
  /** Said above the box: why this text is in it. */
  notes: string[];
  /** The box was opened by *Update search*: what holds its run back. */
  update: {hold: UpdateHold | null} | null;
  /** While it holds an update back, the panel is the place that says it. */
  unread: Unread | null;
  /** PubMed's row is running: one run of PubMed at a time. */
  rowBusy: boolean;
  onTextChange: (text: string) => void;
  /** Held by the section: a run must not go with the panel. */
  run: ReturnType<typeof useRunPubmedQuery>;
  onRun: (query: string) => void;
  onClose: () => void;
}

export function PastePubmedPanel(props: PastePubmedPanelProps) {
  const {projectId, text, title, notes, update, unread, rowBusy, onTextChange, run, onRun, onClose} = props;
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
  const hold = run.isBusy ? null : (update?.hold ?? (rowBusy ? 'running' : null));
  const holdId = hold === 'unread' ? unread?.id : `${id}-hold`;
  // That the two could not be read is said by the line on what holds the run back, for as long as it is true.
  // So is that the query changed, by the line on the box itself.
  const heldSays =
    run.error instanceof RunNotSent &&
    (hold === 'unread' || run.error.reason === 'unread' || (hold === 'stale' && run.error.reason === 'query'));
  const runError = heldSays ? null : run.error;
  // A check saves nothing, so a lost answer to it has nothing to look for in the list.
  const error = runError
    ? runErrorMessage(runError)
    : check.error && (isAnswerLost(check.error) ? t('search', 'errGeneric') : searchErrorMessage(check.error));

  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3 border-b border-border/40 pb-3">
      <div className="flex max-w-[36em] items-center justify-between gap-3">
        <h2 id={`${id}-title`} className={SECTION_HEADING}>
          {t('search', title)}
        </h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t('common', 'close')}
        </Button>
      </div>

      <div className="grid max-w-[36em] gap-2">
        {notes.length > 0 && (
          <div id={`${id}-notes`}>
            {notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </div>
        )}
        <Label htmlFor={`${id}-query`}>{t('search', 'pasteLabel')}</Label>
        <Textarea
          ref={box}
          id={`${id}-query`}
          size="sm"
          className="min-h-24"
          value={text}
          aria-invalid={tooLong}
          aria-describedby={notes.length > 0 ? `${id}-notes` : undefined}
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
          // How to split it is said above the box already.
          overLimit={title === 'splitAndRun' ? tooLargeMessage(result.count, result.limit) : undefined}
        />
      )}
      {error && (
        <p role="alert" className="max-w-[36em] break-words text-destructive">
          {error}
        </p>
      )}

      {/* There from the start: a status that arrives with its words is not read out. */}
      {update && (
        <div role="status" className="max-w-[36em]">
          {hold === 'stale' && <p id={holdId}>{t('search', 'updateStale')}</p>}
        </div>
      )}
      {unread && hold === 'unread' && (
        <div role="alert" className="flex max-w-[36em] flex-wrap items-center gap-x-2 text-destructive">
          <p id={holdId}>{unread.text}</p>
          <MayGo onGone={() => box.current?.focus()}>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => {
                run.reset();
                unread.onRetry();
              }}
            >
              {t('search', 'retry')}
            </Button>
          </MayGo>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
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
            aria-disabled={run.isBusy || hold !== null}
            aria-describedby={hold ? holdId : undefined}
            onClick={() => {
              if (!run.isBusy && hold === null) onRun(text);
            }}
          >
            {runLabel(result?.count ?? 0, run.isBusy)}
          </Button>
        )}
        {result && (hold === 'asking' || hold === 'running') && (
          <p id={holdId} className="text-muted-foreground">
            {t('search', hold === 'asking' ? 'checking' : 'running')}
          </p>
        )}
      </div>

      <PubmedCredit />
    </section>
  );
}
