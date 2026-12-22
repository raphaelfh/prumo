/**
 * What a manager has typed in the start box of each project's protocol, outside the box. The box can
 * unmount without the person having done anything (a read arrives and the protocol is no longer
 * empty), and the page can be left: the text is an unsaved edit, so it lives here until it is used,
 * dismissed or sent.
 */
import {create} from 'zustand';

interface StartTextState {
  /** The text by project id; a project with no entry has none. */
  texts: Record<string, string>;
  set: (projectId: string, text: string) => void;
  clear: (projectId: string) => void;
}

export const useStartTextStore = create<StartTextState>((set) => ({
  texts: {},
  set: (projectId, text) =>
    set((state) => {
      if (text.trim() === '') return {texts: withoutKey(state.texts, projectId)};
      return {texts: {...state.texts, [projectId]: text}};
    }),
  clear: (projectId) => set((state) => ({texts: withoutKey(state.texts, projectId)})),
}));

function withoutKey(texts: Record<string, string>, projectId: string): Record<string, string> {
  const {[projectId]: _dropped, ...rest} = texts;
  return rest;
}

/** The text kept for this project, or ''. */
export const useStartText = (projectId: string): string => useStartTextStore((state) => state.texts[projectId] ?? '');

/** The same, for handlers and initial values (not a subscription). */
export const startTextOf = (projectId: string): string => useStartTextStore.getState().texts[projectId] ?? '';
export const keepStartText = (projectId: string, text: string): void => useStartTextStore.getState().set(projectId, text);
export const clearStartText = (projectId: string): void => useStartTextStore.getState().clear(projectId);
export const clearAllStartText = (): void => useStartTextStore.setState({texts: {}});

/** Whether any project of this account holds text (blank text is never stored). */
export const anyStartText = (): boolean => Object.keys(useStartTextStore.getState().texts).length > 0;
export const useAnyStartText = (): boolean => useStartTextStore((state) => Object.keys(state.texts).length > 0);
