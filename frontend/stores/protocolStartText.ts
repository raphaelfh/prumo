/**
 * What a manager has typed in the start box of each project's protocol, outside the box. The box can
 * unmount without the person having done anything (a read arrives and the protocol is no longer
 * empty), and the page can be left: the text is an unsaved edit, so it lives here until it is used,
 * dismissed or sent. It is kept in memory only, never written to disk.
 *
 * The server gives back the text of a draft that did not work. Once that text is used or cleared,
 * the draft's id, and nothing else, is remembered in this browser so it does not come back.
 */
import {create} from 'zustand';

/** How many dropped drafts this browser remembers: the server offers a text for 7 days only. */
const REMEMBERED = 50;
const DISMISSED_KEY = 'prumo:protocol-draft-dismissed';

interface Dismissed {
  /** The account the ids belong to; null until one is known. */
  ownerId: string | null;
  /** Drafts whose returned text was used or cleared, newest last. */
  ids: string[];
}

/**
 * Storage that never throws: full or blocked, the ids are remembered by this tab alone. It must not,
 * above all, stop the sign-in code before it clears the caches.
 */
function stored(): Dismissed {
  try {
    const value = JSON.parse(localStorage.getItem(DISMISSED_KEY) ?? 'null') as Partial<Dismissed> | null;
    return {ownerId: value?.ownerId ?? null, ids: Array.isArray(value?.ids) ? value.ids : []};
  } catch {
    return {ownerId: null, ids: []};
  }
}

function write(value: Dismissed): void {
  useDismissedDrafts.setState(value);
  try {
    localStorage.setItem(DISMISSED_KEY, JSON.stringify(value));
  } catch {
    // Full or blocked: the state above still holds it.
  }
}

export const useDismissedDrafts = create<Dismissed>(() => stored());

/** The ids of `list` when it belongs to `ownerId` or to nobody yet. */
const idsFor = (list: Dismissed, ownerId: string | null): string[] =>
  list.ownerId === null || ownerId === null || list.ownerId === ownerId ? list.ids : [];

/** What this tab and the others hold for one account, oldest first, without repeats. */
function merged(ownerId: string | null, ...more: string[]): string[] {
  const all = [...idsFor(stored(), ownerId), ...idsFor(useDismissedDrafts.getState(), ownerId), ...more];
  return [...new Set(all)].slice(-REMEMBERED);
}

/** The account now signed in. Signing out keeps the list; another account starts an empty one. */
export const adoptDraftOwner = (ownerId: string | null): void => {
  if (ownerId !== null) write({ownerId, ids: merged(ownerId)});
};

function dismiss(draftId: string): void {
  const ownerId = useDismissedDrafts.getState().ownerId ?? stored().ownerId;
  write({ownerId, ids: merged(ownerId, draftId)});
}

const isDismissed = (draftId: string): boolean => merged(useDismissedDrafts.getState().ownerId).includes(draftId);

/** A text on its way to the server whose arrival is not yet known. */
export interface SentText {
  text: string;
  /** The latest draft when it was sent: null for none, undefined when the state had not been read. */
  before: string | null | undefined;
}

interface StartTextState {
  /** The text by project id; a project with no entry has none. */
  texts: Record<string, string>;
  /** The draft whose text was last given back, by project id. */
  returned: Record<string, string>;
  sent: Record<string, SentText>;
  set: (projectId: string, text: string) => void;
  clear: (projectId: string) => void;
}

export const useStartTextStore = create<StartTextState>((set, get) => {
  const drop = (projectId: string) => {
    const {texts, returned} = get();
    if (texts[projectId] === undefined) return;
    set({texts: withoutKey(texts, projectId)});
    // A draft's own text: that draft does not give it back again.
    if (returned[projectId]) dismiss(returned[projectId]);
  };
  return {
    texts: {},
    returned: {},
    sent: {},
    set: (projectId, text) => {
      if (text.trim() === '') drop(projectId);
      else set({texts: {...get().texts, [projectId]: text}});
    },
    clear: drop,
  };
});

function withoutKey<T>(record: Record<string, T>, projectId: string): Record<string, T> {
  const {[projectId]: _dropped, ...rest} = record;
  return rest;
}

/** The text kept for this project, or ''. */
export const useStartText = (projectId: string): string => useStartTextStore((state) => state.texts[projectId] ?? '');

/** The same, for handlers and initial values (not a subscription). */
export const startTextOf = (projectId: string): string => useStartTextStore.getState().texts[projectId] ?? '';
export const keepStartText = (projectId: string, text: string): void => useStartTextStore.getState().set(projectId, text);
export const clearStartText = (projectId: string): void => useStartTextStore.getState().clear(projectId);
export const clearAllStartText = (): void => {
  useStartTextStore.setState({texts: {}, returned: {}, sent: {}});
};

/** Whether any project of this account holds text (blank text is never stored). */
export const anyStartText = (): boolean => Object.keys(useStartTextStore.getState().texts).length > 0;
export const useAnyStartText = (): boolean => useStartTextStore((state) => Object.keys(state.texts).length > 0);

/**
 * A draft's text comes back to the box: once per draft, and never over another text. A held text
 * that is the same is that draft's from now on.
 */
export const returnStartText = (projectId: string, draftId: string, text: string): void => {
  const {texts, returned} = useStartTextStore.getState();
  if (returned[projectId] === draftId || isDismissed(draftId)) return;
  const held = texts[projectId];
  if (held !== undefined && held.trim() !== text.trim()) return;
  useStartTextStore.setState({
    texts: {...texts, [projectId]: held ?? text},
    returned: {...returned, [projectId]: draftId},
  });
};

export const noteSentText = (projectId: string, sent: SentText): void => {
  useStartTextStore.setState((state) => ({sent: {...state.sent, [projectId]: sent}}));
};
export const forgetSentText = (projectId: string): void => {
  useStartTextStore.setState((state) => ({sent: withoutKey(state.sent, projectId)}));
};
export const sentTextOf = (projectId: string): SentText | undefined => useStartTextStore.getState().sent[projectId];
/** Whether a POST's outcome is still unknown. */
export const useUnsettledText = (projectId: string): boolean => useStartTextStore((state) => state.sent[projectId] !== undefined);

/** The draft whose text came back, or ''. */
export const useReturnedDraft = (projectId: string): string => useStartTextStore((state) => state.returned[projectId] ?? '');

/** Whether the person already used or cleared this draft's text. */
export const useDraftDismissed = (draftId: string): boolean => useDismissedDrafts((state) => state.ids.includes(draftId));

// Another tab of this browser wrote its list: take it in.
window.addEventListener('storage', (event) => {
  if (event.key !== DISMISSED_KEY) return;
  const {ownerId} = useDismissedDrafts.getState();
  useDismissedDrafts.setState({ids: merged(ownerId)});
});
