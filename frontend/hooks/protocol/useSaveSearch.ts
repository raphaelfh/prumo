/**
 * The save of the strategy to the protocol, held above the pane that asks for it. One that ends while
 * the view is hidden, or its page gone, as anything but saved is told by a message that leads back.
 */
import {useEffect, useRef, useState} from 'react';
import {toast} from 'sonner';

import {useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SearchSaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useGuardedNavigate} from '@/hooks/useLeaveGuard';
import {t} from '@/lib/copy';
import {SEARCH_KEYS} from '@/lib/protocol/searchSave';
import {searchViewLink} from '@/lib/protocol/view';
import type {ProtocolQueryRead} from '@/services/strategyService';
import {accountNow, forThisAccount, useStartTextStore} from '@/stores/protocolStartText';

export interface SaveSearch {
  save(): void;
  /** This save is on its way. */
  running: boolean;
  outcome: 'saved' | 'failed' | null;
}

const toastId = (projectId: string) => `search-save-${projectId}`;

/** Names no query, field value or concept: it is read anywhere in the app. */
function tellLeft(projectId: string, kind: SearchSaveOutcome['kind'], openSearch: () => void): void {
  const why = kind === 'typed' || kind === 'clash' ? 'leftChoose' : kind === 'invalid' ? 'leftRefused' : 'saveFailed';
  const id = toastId(projectId);
  const account = accountNow();
  // It goes with the account it was told to.
  const stop = useStartTextStore.subscribe((now) => {
    if (now.account === account) return;
    stop();
    toast.dismiss(id);
  });
  toast.error(t('protocolSearch', 'leftNotSaved'), {
    id,
    description: t('protocolSearch', why),
    duration: Infinity,
    onDismiss: () => stop(),
    action: {
      label: t('protocolSearch', 'openSearch'),
      onClick: (event) => {
        // The page there may ask first: the message goes once Search is open.
        event.preventDefault();
        openSearch();
      },
    },
  });
}

/** `query`: what the protocol holds, compared with this strategy. Until it is read nothing is saved. */
export function useSaveSearch(
  doc: ProtocolDocumentApi,
  draft: StrategyDraft,
  query: ProtocolQueryRead | undefined,
  visible: boolean,
): SaveSearch {
  const {projectId} = doc;
  const guardedNavigate = useGuardedNavigate();
  // An error elsewhere on the page is not of this save.
  const goToFirstError = useGoToFirstError(doc, SEARCH_KEYS);
  const [running, setRunning] = useState(false);
  const [ended, setEnded] = useState<{outcome: 'saved' | 'failed'; version: number} | null>(null);
  const inFlight = useRef(false);
  // What a save that ends finds: the view as it is then, not as it was at the press.
  const now = useRef({visible, goToFirstError});
  useEffect(() => {
    now.current = {visible, goToFirstError};
  });
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  useEffect(() => {
    // On screen again: the message that led here is answered.
    if (visible) toast.dismiss(toastId(projectId));
  }, [visible, projectId]);

  const version = draft.saved?.row_version;
  // The strategy was edited: what was saved is no longer what is on screen.
  if (ended?.outcome === 'saved' && (draft.unsaved || version !== ended.version)) setEnded(null);

  const end = (kind: SearchSaveOutcome['kind'], sent: number) => {
    if (kind === 'saved') return setEnded({outcome: 'saved', version: sent});
    const seen = now.current.visible && !gone.current;
    if (!seen) tellLeft(projectId, kind, () => guardedNavigate(searchViewLink(projectId)));
    // The field says what is wrong with it.
    const atField = seen && kind === 'invalid' && now.current.goToFirstError();
    if (!atField) setEnded({outcome: 'failed', version: sent});
  };

  const save = () => {
    if (inFlight.current || !query || version === undefined) return;
    inFlight.current = true;
    setRunning(true);
    setEnded(null);
    toast.dismiss(toastId(projectId));
    const release = () => {
      inFlight.current = false;
      setRunning(false);
    };
    const base = doc.ledger.read.base_version;
    void forThisAccount(doc.saveSearch({strategyVersion: version, placement: null, base, keep: []})).then(
      ({kind}) => {
        release();
        end(kind, version);
      },
      // The account changed: nobody is there to be told.
      release,
    );
  };

  return {save, running, outcome: ended?.outcome ?? null};
}
