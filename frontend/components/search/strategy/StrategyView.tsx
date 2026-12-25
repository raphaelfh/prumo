/** The Strategy view: the ways in, the document, how its saving goes, and a conflict. */
import {useRef, useState} from 'react';

import {ErrorState} from '@/components/patterns/ErrorState';
import {ConceptList} from '@/components/search/strategy/ConceptList';
import {StartOverDialog} from '@/components/search/strategy/StartOverDialog';
import {StrategyConflictDialog} from '@/components/search/strategy/StrategyConflictDialog';
import {StrategySkeleton} from '@/components/search/strategy/StrategySkeleton';
import {StrategyStart} from '@/components/search/strategy/StrategyStart';
import {TextStrategyEditor} from '@/components/search/strategy/TextStrategyEditor';
import {Button} from '@/components/ui/button';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {t} from '@/lib/copy';
import {focusableUntilBlur, focusedOpener, returnFocus} from '@/lib/dialogOpener';
import {newBlocksStrategy} from '@/lib/search/strategyDocument';

interface StrategyViewProps {
  projectId: string;
  draft: StrategyDraft;
  visible: boolean;
  onLogSearch: () => void;
}

/** Outside the component: there the React Compiler reads a call named `use...` as a hook. */
const takeTheirs = (draft: StrategyDraft) => draft.useTheirs();

export function StrategyView({projectId, draft, visible, onLogSearch}: StrategyViewProps) {
  const {page, document: strategyDocument, saved, state, conflict, revision} = draft;
  // *Paste a PubMed query*: an editor with no document until a good query is in it.
  const [pasting, setPasting] = useState<number | null>(null);
  const [startingOver, setStartingOver] = useState(false);
  // The conflict whose dialog was closed without a choice.
  const [dismissed, setDismissed] = useState<StrategyDraft['conflict']>(null);
  const root = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);

  if (!page) {
    return (
      <div hidden={!visible} className="p-2 text-[13px]">
        {draft.loadFailed ? (
          <ErrorState
            title={t('strategy', 'loadErrorTitle')}
            message={t('search', 'loadErrorMessage')}
            onRetry={draft.reload}
          />
        ) : (
          <StrategySkeleton />
        )}
      </div>
    );
  }

  const canReview = page.can_review;
  const textDocument = strategyDocument?.mode === 'text' ? strategyDocument : null;
  const writing = strategyDocument !== null || pasting === revision;
  const focusRoot = () => focusableUntilBlur(root.current);
  const status =
    state === 'saving' || state === 'waiting'
      ? t('strategy', 'saving')
      : state !== 'saved' || draft.unsaved
        ? t('strategy', 'notSaved')
        : saved && strategyDocument
          ? t('strategy', 'savedNow')
          : t('strategy', 'noStrategy');

  return (
    <div ref={root} hidden={!visible} className="space-y-3 p-2 text-[13px]">
      {!canReview && <p className="max-w-[36em] text-muted-foreground">{t('strategy', 'readOnly')}</p>}
      {conflict && (
        <div role="status" className="flex max-w-[36em] flex-wrap items-center gap-x-2 text-destructive">
          <p>{t('strategy', 'conflictBar')}</p>
          <Button ref={bar} variant="outline" size="xs" onClick={() => setDismissed(null)}>
            {t('strategy', 'conflictOpen')}
          </Button>
        </div>
      )}
      {!writing && canReview ? (
        <StrategyStart
          disabled={conflict !== null}
          onBuild={() => {
            draft.edit(newBlocksStrategy(page.concepts));
            focusRoot()?.focus();
          }}
          onPaste={() => setPasting(revision)}
          onLogSearch={onLogSearch}
        />
      ) : (
        <>
          <div className="flex max-w-[36em] flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <p role="status" className="text-muted-foreground">
                {canReview ? status : !writing && t('strategy', 'noStrategy')}
              </p>
              {state === 'failed' && (
                <Button variant="ghost" size="xs" onClick={draft.retry}>
                  {t('strategy', 'retry')}
                </Button>
              )}
            </div>
            {canReview && strategyDocument && (
              <Button
                variant="ghost"
                size="sm"
                disabled={conflict !== null}
                onClick={() => {
                  opener.current = focusedOpener();
                  setStartingOver(true);
                }}
              >
                {t('strategy', 'startOver')}
              </Button>
            )}
          </div>
          {strategyDocument?.mode === 'blocks' ? (
            <ConceptList
              key={revision}
              projectId={projectId}
              document={strategyDocument}
              page={page}
              saved={saved}
              locked={conflict !== null}
              onEdit={draft.edit}
            />
          ) : (
            writing && (
              <TextStrategyEditor
                key={revision}
                document={textDocument}
                saved={saved}
                readOnly={!canReview || conflict !== null}
                autoFocus={pasting === revision}
                onEdit={draft.edit}
                onRefused={draft.holdText}
              />
            )
          )}
        </>
      )}
      <StartOverDialog
        open={startingOver}
        onClose={() => setStartingOver(false)}
        onConfirm={() => {
          setStartingOver(false);
          setPasting(null);
          draft.startOver();
        }}
        onCloseAutoFocus={(event) =>
          returnFocus(event, opener.current, () => root.current?.querySelector<HTMLElement>('[data-start-build]'))
        }
      />
      {conflict && (
        <StrategyConflictDialog
          conflict={conflict}
          // Not over the other view: the bar waits here.
          open={visible && dismissed !== conflict}
          onClose={() => setDismissed(conflict)}
          onUseTheirs={() => {
            setPasting(null);
            takeTheirs(draft);
            // The dialog goes with the conflict, before it can give the focus back itself.
            queueMicrotask(() => focusRoot()?.focus());
          }}
          onOpenAutoFocus={() => {
            opener.current = focusedOpener();
          }}
          // Closed without a choice: onto the bar, which is how it is opened again.
          onCloseAutoFocus={(event) => returnFocus(event, bar.current, () => opener.current)}
        />
      )}
    </div>
  );
}
