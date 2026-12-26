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

import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';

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

/**
 * What one start asks for: a text, how it is meant, the question chosen for it, if one was, and the
 * draft it reconsiders, for another question.
 */
export interface DraftRequest {
  text: string;
  kind: 'ask' | 'draft' | 'suggest';
  choice: {draft_id: string; index: number} | null;
  again?: string;
}

/** What the person last did with the panel of another question, for the draft it reconsiders. */
export interface AgainPanel {
  draftId: string;
  /** Absent: the panel opens or not by what it has to say. */
  open?: boolean;
  /** The suggestions whose idea is being changed. */
  changing?: string;
  /** The failed suggestion that Back led past, to the questions before it. */
  back?: string;
  /** The failure that was showing when the panel was closed: another one opens it. */
  seen?: string;
  /** The idea was emptied by hand, so it is not filled in again. */
  emptied?: boolean;
}

/** A request and the id it is, or will be, sent under. */
interface SentRequest extends DraftRequest {
  id: string;
  /** Left behind by a draft that gave its text back: every tab holds this id, so it serves either kind. */
  givenBack?: true;
}

/** An answer that arrived after the account changed: it is nobody's, and nothing is said about it. */
export class AccountChanged extends Error {}

/** `answer`, unless the account has changed since it was asked for: then it rejects. */
export async function forThisAccount<T>(answer: Promise<T>): Promise<T> {
  const asked = accountNow();
  const value = await answer;
  if (accountNow() !== asked) throw new AccountChanged();
  return value;
}

/** Where the text of a project that does not exist yet is held. */
export const NEW_PROJECT = 'new-project';
/** And the name typed for one that already has records. */
export const NEW_PROJECT_NAME = 'new-project-name';

/** What the Protocol page does with the held text when it opens. */
type Arrival = 'draft' | 'hand';

interface StartTextState {
  /** Counts the accounts this page has been under: raised with every clearing of what one typed. */
  account: number;
  /** The text by project id; a project with no entry has none. */
  texts: Record<string, string>;
  /** The draft whose text was last given back, and that text, until it is dropped. */
  returned: Record<string, {draftId: string; text: string}>;
  /** The requests by project id, each kept until the server names a draft it made. */
  sent: Record<string, SentRequest[]>;
  /** The asked draft whose idea is being changed, by project. Memory only. */
  changing: Record<string, string>;
  /** The panel of another question, by project. Memory only. */
  panels: Record<string, AgainPanel>;
  /** A project is being made. One at a time, whichever entry asked: they share the typed text. */
  creating: boolean;
  /** The person has gone elsewhere since the press that claimed it. */
  left: boolean;
  /** What the page of one project does when it next opens. */
  arrival: {projectId: string; how: Arrival} | null;
  set: (projectId: string, text: string) => void;
  clear: (projectId: string) => void;
}

export const useStartTextStore = create<StartTextState>((set, get) => {
  const drop = (projectId: string) => {
    const {texts, returned} = get();
    if (texts[projectId] === undefined) return;
    set({texts: withoutKey(texts, projectId), returned: withoutKey(returned, projectId)});
    // A draft's own text: that draft does not give it back again.
    if (returned[projectId]) dismiss(returned[projectId].draftId);
  };
  // Another choice about this project's text: what was noted for it no longer holds.
  const forget = (projectId: string) => {
    if (get().arrival?.projectId === projectId) set({arrival: null});
  };
  return {
    account: 0,
    texts: {},
    returned: {},
    sent: {},
    changing: {},
    panels: {},
    arrival: null,
    creating: false,
    left: false,
    set: (projectId, text) => {
      forget(projectId);
      if (text.trim() === '') drop(projectId);
      else set({texts: {...get().texts, [projectId]: text}});
    },
    clear: (projectId) => {
      forget(projectId);
      drop(projectId);
    },
  };
});

/** The account this page is under, as a count: what is kept for one is told from another's by it. */
export const accountNow = (): number => useStartTextStore.getState().account;
/** The same, as a subscription. */
export const useAccountNow = (): number => useStartTextStore((state) => state.account);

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
  useStartTextStore.setState({
    account: accountNow() + 1,
    texts: {},
    returned: {},
    sent: {},
    changing: {},
    panels: {},
    arrival: null,
    creating: false,
    left: false,
  });
};

/** Where what is typed for another question is held: an unsent text like any other, in a place of its own. */
export const againKey = (projectId: string): string => `${projectId}:again`;

/**
 * The offer ended: what was typed for it and never sent waits where every unsent text does. It was
 * typed last, so it replaces a returned copy nobody touched; other text of the person's own stays,
 * and this one waits for the box to empty.
 */
export function handBackAgainText(projectId: string): void {
  const typed = startTextOf(againKey(projectId));
  if (typed === '') return;
  const {texts, returned} = useStartTextStore.getState();
  const held = texts[projectId];
  const copy = returned[projectId];
  const untouched = held !== undefined && held === copy?.text;
  if (held !== undefined && held !== typed && !untouched) return;
  // The entry goes below, so that draft is told here not to give its text back again, also when
  // what was typed reads the same.
  if (untouched) dismiss(copy.draftId);
  useStartTextStore.setState({texts: {...texts, [projectId]: typed}, returned: withoutKey(returned, projectId)});
  clearStartText(againKey(projectId));
}

export const useAgainPanel = (projectId: string): AgainPanel | undefined => useStartTextStore((state) => state.panels[projectId]);

/** What was done with the panel of another draft is forgotten. */
export function setAgainPanel(projectId: string, draftId: string, change: Omit<AgainPanel, 'draftId'>): void {
  useStartTextStore.setState((state) => {
    const held = state.panels[projectId];
    const same = held?.draftId === draftId ? held : {draftId};
    return {panels: {...state.panels, [projectId]: {...same, ...change}}};
  });
}

/** The person goes back to the box with their idea; another text already held there stays. */
export function changeIdea(projectId: string, asked: {draftId: string; text: string}): void {
  if (startTextOf(projectId) === '') keepStartText(projectId, asked.text);
  useStartTextStore.setState((state) => ({changing: {...state.changing, [projectId]: asked.draftId}}));
}

export function backToQuestions(projectId: string): void {
  useStartTextStore.setState((state) => ({changing: withoutKey(state.changing, projectId)}));
}

/** The asked draft's id while its idea is being changed, or ''. */
export const useChangingIdea = (projectId: string): string => useStartTextStore((state) => state.changing[projectId] ?? '');

/**
 * Drops the held text for good. The id a given-back draft left for it goes too: the same text typed
 * again later is a new request.
 */
export function dismissStartText(projectId: string): void {
  clearStartText(projectId);
  keepRequests(projectId, (useStartTextStore.getState().sent[projectId] ?? []).filter((request) => !request.givenBack));
}

/**
 * Claims the one creation under way: its release, or null while another holds it. A new account
 * starts free, and the previous one's late release does nothing.
 */
export function claimCreation(): (() => void) | null {
  if (useStartTextStore.getState().creating) return null;
  useStartTextStore.setState({creating: true, left: false});
  const claimed = accountNow();
  return () => {
    if (accountNow() === claimed) useStartTextStore.setState({creating: false});
  };
}
export const useCreating = (): boolean => useStartTextStore((state) => state.creating);
/** The address changed, or Back or Forward was pressed: the press under way no longer takes anybody anywhere. */
export const leaveCreation = (): void => useStartTextStore.setState({left: true});
export const creationLeft = (): boolean => useStartTextStore.getState().left;

/** Noted once, by whoever opens the page; one note at a time. A draft needs a text to send. */
export function setArrival(projectId: string, how: Arrival): void {
  if (how === 'draft' && startTextOf(projectId) === '') return;
  useStartTextStore.setState({arrival: {projectId, how}});
}

/** True once, for the arrival that was noted; it is forgotten in the same step. */
export function takeArrival(projectId: string, how: Arrival): boolean {
  const {arrival} = useStartTextStore.getState();
  if (arrival?.projectId !== projectId || arrival.how !== how) return false;
  useStartTextStore.setState({arrival: null});
  return true;
}

/** Forgets the note. With `unlessFor`, only when it is for another project. */
export function forgetArrival(unlessFor?: string): void {
  const {arrival} = useStartTextStore.getState();
  if (arrival && arrival.projectId !== unlessFor) useStartTextStore.setState({arrival: null});
}

/** Whether any project of this account holds text (blank text is never stored). */
export const anyStartText = (): boolean => Object.keys(useStartTextStore.getState().texts).length > 0;
export const useAnyStartText = (): boolean => useStartTextStore((state) => Object.keys(state.texts).length > 0);

/**
 * The id to send this under: one per text, kind, choice and reconsidered draft, so sending it again
 * can never pay for a second run. A given-back draft's id serves its text under either kind, never a
 * choice, a suggestion or a redraw: it is kept with no `again`, which every one of those carries.
 */
export function requestIdOf(projectId: string, {text, kind, choice, again}: DraftRequest): string {
  const requests = useStartTextStore.getState().sent[projectId] ?? [];
  const same = requests.filter(
    (request) =>
      request.text === text &&
      request.again === again &&
      request.choice?.draft_id === choice?.draft_id &&
      request.choice?.index === choice?.index,
  );
  const known = same.find((request) => request.kind === kind) ?? same.find((request) => request.givenBack);
  if (known) return known.id;
  const id = crypto.randomUUID();
  keepRequests(projectId, [...requests, {text, kind, choice, again, id}]);
  return id;
}

/** 'draft' for a text given back by a draft that was told not to ask, or still unsettled as one; else 'ask'. */
export function kindFor(projectId: string, text: string): 'ask' | 'draft' {
  const requests = useStartTextStore.getState().sent[projectId] ?? [];
  return requests.some((request) => request.text === text && request.kind === 'draft' && !request.choice && !request.again)
    ? 'draft'
    : 'ask';
}

function keepRequests(projectId: string, requests: SentRequest[]): void {
  useStartTextStore.setState((state) => ({sent: {...state.sent, [projectId]: requests}}));
}

/** Whether no draft of this request has been seen yet. */
export const useUnsettled = (projectId: string, requestId: string | undefined): boolean =>
  useStartTextStore((state) => (state.sent[projectId] ?? []).some((request) => request.id === requestId));

export const gaveNothing = (draft: ProtocolDraft): boolean =>
  draft.status === 'failed' || draft.status === 'nothing' || (draft.status === 'asked' && !draft.ask);

/**
 * What the server says of my drafts. The one a request made settles that request: running, done or
 * with questions, the server has the text and this browser lets go of it. One that gave nothing
 * gives its text back, once, and never over another text.
 */
export function settleDrafts(projectId: string, state: ProtocolDraftState): void {
  // `kept` is the older: its text may already have been started over by `draft`, in another tab.
  for (const draft of [state.kept, state.draft]) if (draft?.mine) settle(projectId, draft);
  // A change of an idea ends with its questions: a new start, a save or a finished draft took them.
  const changing = useStartTextStore.getState().changing[projectId];
  if (changing && ![state.draft, state.kept].some((draft) => draft?.ask?.draft_id === changing)) backToQuestions(projectId);
}

function settle(projectId: string, draft: ProtocolDraft): void {
  const {texts, returned, sent} = useStartTextStore.getState();
  const requests = sent[projectId] ?? [];
  const request = requests.find(({id}) => id === draft.request_id);
  const others = requests.filter((other) => other !== request);
  const held = texts[projectId];
  if (request) keepRequests(projectId, others);
  // The server has what was typed for another question.
  if (request?.again && startTextOf(againKey(projectId)) === request.text) clearStartText(againKey(projectId));
  // A suggestion's or a redraw's idea is in the panel while another question is offered, and its
  // text comes in a later read once it is not. Until then the box's text is none of its business,
  // and a copy it gave back earlier, still untouched, is taken back.
  const another = draft.kind === 'suggest' || draft.replaces;
  if (another && draft.input_text === null) {
    if (returned[projectId]?.draftId === draft.id && held === returned[projectId].text) {
      useStartTextStore.setState({texts: withoutKey(texts, projectId), returned: withoutKey(returned, projectId)});
      keepRequests(projectId, others.filter((other) => other.id !== draft.id));
    }
    return;
  }
  if (draft.ask || !gaveNothing(draft)) {
    if (request && held === request.text) clearStartText(projectId);
    return;
  }
  // Its request was let go of when it was first read, without the text: the box may still hold it.
  const echo = another && held === draft.input_text && returned[projectId]?.draftId !== draft.id && !isDismissed(draft.id);
  if (held !== undefined && held !== request?.text && !echo) return;
  if (held === undefined && isDismissed(draft.id)) return;
  const text = held ?? draft.input_text;
  if (text === null) return;
  useStartTextStore.setState({
    texts: {...texts, [projectId]: text},
    returned: {...returned, [projectId]: {draftId: draft.id, text}},
  });
  // Starting over is a new request, under the failed draft's own id: another tab that was given the
  // same text asks under it too, so both make one run and each knows the other's.
  // A draft of a request made here is the last word on how its text is sent: no other kind stays beside it.
  const rest = request ? others.filter((other) => other.choice || other.again || other.text !== text) : others;
  keepRequests(projectId, [...rest, {text, kind: draft.kind === 'ask' || draft.kind === 'suggest' ? 'ask' : 'draft', choice: null, id: draft.id, givenBack: true}]);
}

/** The draft whose text is held, word for word as it came back, or ''. */
export const useReturnedDraft = (projectId: string): string =>
  useStartTextStore((state) => {
    const returned = state.returned[projectId];
    return returned && state.texts[projectId] === returned.text ? returned.draftId : '';
  });
