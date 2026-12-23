/**
 * What a manager has typed in the start box of each project's protocol, outside the box. The box can
 * unmount without the person having done anything (a read arrives and the protocol is no longer
 * empty), and the page can be left: the text is an unsaved edit, so it lives here until it is used,
 * dismissed or sent.
 *
 * The server gives back the text of a draft that did not work. Once that text is used or cleared,
 * the draft's id is remembered in this browser so it does not come back; the texts themselves are
 * never written to disk.
 */
import {create} from 'zustand';
import {createJSONStorage, persist} from 'zustand/middleware';

/** How many dropped drafts this browser remembers: the server offers a text for 7 days only. */
const REMEMBERED = 50;

interface StartTextState {
  /** The text by project id; a project with no entry has none. */
  texts: Record<string, string>;
  /** The draft whose text was last given back, by project id. */
  returned: Record<string, string>;
  /** Drafts whose returned text was used or cleared, newest last. */
  dismissed: string[];
  /** The account `dismissed` belongs to. */
  ownerId: string | null;
  set: (projectId: string, text: string) => void;
  clear: (projectId: string) => void;
  adoptOwner: (ownerId: string | null) => void;
}

export const useStartTextStore = create<StartTextState>()(
  persist(
    (set) => ({
      texts: {},
      returned: {},
      dismissed: [],
      ownerId: null,
      set: (projectId, text) =>
        set((state) => {
          if (text.trim() === '') return dropped(state, projectId);
          return {texts: {...state.texts, [projectId]: text}};
        }),
      clear: (projectId) => set((state) => dropped(state, projectId)),
      adoptOwner: (ownerId) => set((state) => (state.ownerId === ownerId ? state : {ownerId, dismissed: []})),
    }),
    {
      name: 'prumo:protocol-draft-dismissed',
      storage: createJSONStorage(() => localStorage),
      partialize: ({ownerId, dismissed}) => ({ownerId, dismissed}),
    },
  ),
);

/** The project's text goes; if it was a draft's returned text, that draft does not give it back again. */
function dropped(state: StartTextState, projectId: string): Partial<StartTextState> {
  const {[projectId]: text, ...texts} = state.texts;
  const draftId = state.returned[projectId];
  if (text === undefined || !draftId || state.dismissed.includes(draftId)) return {texts};
  return {texts, dismissed: [...state.dismissed, draftId].slice(-REMEMBERED)};
}

/** The text kept for this project, or ''. */
export const useStartText = (projectId: string): string => useStartTextStore((state) => state.texts[projectId] ?? '');

/** The same, for handlers and initial values (not a subscription). */
export const startTextOf = (projectId: string): string => useStartTextStore.getState().texts[projectId] ?? '';
export const keepStartText = (projectId: string, text: string): void => useStartTextStore.getState().set(projectId, text);
export const clearStartText = (projectId: string): void => useStartTextStore.getState().clear(projectId);
export const clearAllStartText = (): void => {
  useStartTextStore.setState({texts: {}, returned: {}});
};

/** Whether any project of this account holds text (blank text is never stored). */
export const anyStartText = (): boolean => Object.keys(useStartTextStore.getState().texts).length > 0;
export const useAnyStartText = (): boolean => useStartTextStore((state) => Object.keys(state.texts).length > 0);

/** A draft's text comes back to the box: once per draft, and never over a text that is held. */
export const returnStartText = (projectId: string, draftId: string, text: string): void => {
  useStartTextStore.setState((state) => {
    const seen = state.returned[projectId] === draftId || state.dismissed.includes(draftId);
    if (seen || state.texts[projectId] !== undefined) return state;
    return {texts: {...state.texts, [projectId]: text}, returned: {...state.returned, [projectId]: draftId}};
  });
};

/** The draft whose text came back, or '': the start box is drawn again from it. */
export const useReturnedDraft = (projectId: string): string => useStartTextStore((state) => state.returned[projectId] ?? '');

/** Whether the person already used or cleared this draft's text. */
export const useDraftDismissed = (draftId: string): boolean => useStartTextStore((state) => state.dismissed.includes(draftId));
