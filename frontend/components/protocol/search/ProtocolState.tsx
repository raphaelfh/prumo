/** Whether the protocol holds the strategy of this view, and what to do when it does not. */
import {MoreHorizontal} from 'lucide-react';
import {useRef, useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {QUIET_LINK} from '@/components/protocol/draftCopy';
import {CompareDialog} from '@/components/protocol/search/CompareDialog';
import {UseProtocolStrategyDialog} from '@/components/protocol/search/UseProtocolStrategyDialog';
import {ViewMenu} from '@/components/search/strategy/ViewMenu';
import {Button} from '@/components/ui/button';
import {DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import type {useProtocolQuery} from '@/hooks/protocol/useProtocolQuery';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {t} from '@/lib/copy';
import {focusableUntilBlur, focusedOpener, returnFocus} from '@/lib/dialogOpener';
import {searchState} from '@/lib/protocol/searchState';
import type {StrategyDocument} from '@/lib/search/strategyDocument';

const WORDS = {none: 'notYet', same: 'same', typed: 'different', different: 'different'} as const;

/** The protocol's document in the place of the current one, whose known articles and peer review stay. */
function inPlaceOf(current: StrategyDocument | null, frozen: StrategyDocument): StrategyDocument {
  if (!current) return frozen;
  const next = {
    ...frozen,
    known_articles: current.known_articles,
    ...(current.peer_review ? {peer_review: current.peer_review} : {}),
  };
  // The server refuses any other pair.
  return {...next, version: next.peer_review ? 2 : 1};
}

interface ProtocolStateProps {
  draft: StrategyDraft;
  query: ReturnType<typeof useProtocolQuery>;
  /** Of the line, for what points at it. */
  id: string;
  visible: boolean;
  /** The view, made able to take the focus when what had it is gone. */
  region: () => HTMLElement | null;
}

export function ProtocolState({draft, query: held, id, visible, region}: ProtocolStateProps) {
  const {document: working, saved, page} = draft;
  const {data: read, isError, refetch} = held;
  // The two texts, and the document, as they were when asked for: a save that ends meanwhile changes neither.
  const [comparing, setComparing] = useState<{inProtocol: string; inSearch: string} | null>(null);
  const [offered, setOffered] = useState<StrategyDocument | null>(null);
  const status = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const replaced = useRef(false);

  const query = working ? (saved?.query_text ?? '') : '';
  const state = read && !isError ? searchState(read, query) : null;
  // Nothing here and nothing there.
  const words = isError ? 'unread' : state && !(state === 'none' && query === '') ? WORDS[state] : null;
  const usable = page?.can_review && read?.origin === 'saved' ? read.document : null;

  return (
    <div className="flex max-w-[36em] flex-wrap items-start gap-x-1">
      {/* Always there, so that each change of its words is spoken. It holds nothing else. */}
      <div ref={status} id={id} role="status" className="min-w-0 py-0.5 text-muted-foreground">
        {words && (
          // On touch as high as the buttons beside it.
          <p className={words === 'different' ? '[@media(pointer:coarse)]:leading-8' : undefined}>{t('protocolSearch', words)}</p>
        )}
        {words && read?.question_changed && !isError && <p>{t('protocolSearch', 'questionChanged')}</p>}
      </div>
      {isError && (
        <Button
          variant="ghost"
          size="xs"
          onClick={() => {
            // This button goes as the read starts.
            focusableUntilBlur(status.current)?.focus();
            void refetch();
          }}
        >
          {t('strategy', 'retry')}
        </Button>
      )}
      {read && words === 'different' && (
        <div className="flex items-center gap-x-1">
          <Button
            variant="link"
            size="xs"
            className={QUIET_LINK}
            onClick={(event) => {
              opener.current = event.currentTarget;
              setComparing({inProtocol: read.query_text ?? read.protocol_text, inSearch: query});
            }}
          >
            {t('protocolSearch', 'compare')}
          </Button>
          {usable && (
            <ViewMenu visible={visible}>
              <DropdownMenuTrigger asChild>
                <IconButton
                  label={t('protocolSearch', 'menuLabel')}
                  size="icon-xs"
                  icon={<MoreHorizontal strokeWidth={1.5} aria-hidden="true" />}
                />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem
                  className="text-[13px] [@media(pointer:coarse)]:min-h-11"
                  disabled={draft.conflict !== null}
                  onSelect={() => {
                    opener.current = focusedOpener();
                    replaced.current = false;
                    setOffered(usable);
                  }}
                >
                  {t('protocolSearch', 'useTheirs')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </ViewMenu>
          )}
        </div>
      )}
      <CompareDialog
        // A dialog is not hidden with the view: it waits.
        open={visible && comparing !== null}
        inProtocol={comparing?.inProtocol ?? ''}
        inSearch={comparing?.inSearch ?? ''}
        onClose={() => setComparing(null)}
        onCloseAutoFocus={(event) => returnFocus(event, opener.current, region)}
      />
      <UseProtocolStrategyDialog
        open={visible && offered !== null}
        onClose={() => setOffered(null)}
        onConfirm={() => {
          if (offered) replaced.current = draft.replace(inPlaceOf(working, offered));
          setOffered(null);
        }}
        // Replaced, the menu goes with the difference: the view takes the focus.
        onCloseAutoFocus={(event) => returnFocus(event, replaced.current ? null : opener.current, region)}
      />
    </div>
  );
}
