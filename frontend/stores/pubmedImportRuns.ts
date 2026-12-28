import {create} from 'zustand';

import type {RunSource} from '@/lib/search/searchErrors';

/**
 * The PubMed import a project is tracking: the dialog starts it, a tracker
 * mounted for the whole project view polls it. `settled` is set once the
 * finished run has refreshed the project, so a remount does not repeat that.
 *
 * A search's import is tracked apart, in `searchRuns`: a project may have
 * several in flight, and the dialog shows none of them.
 *
 * `refusedQueries` holds a pasted query whose run was refused, until its box has it again.
 *
 * `underWay` holds each run sent from Sources and not answered yet, with what sent it: the page that
 * sent it may be gone, and the one opened since must neither offer nor send it again.
 */
/** What starts a run in Sources: a panel, or PubMed's row. */
export type RunFrom = 'paste' | 'register' | 'plan';

interface TrackedImport {
  runId: string;
  settled: boolean;
}

interface PubmedImportRunsStore {
  ownerId: string | null;
  /** Grows with each change of person: what an earlier one asked for is not for this one. */
  signIn: number;
  runs: Record<string, TrackedImport>;
  /** AuthContext's identity boundary: another account (or none) drops every tracked run. */
  adoptOwner: (ownerId: string | null) => void;
  track: (projectId: string, runId: string) => void;
  settle: (projectId: string, runId: string) => void;
  clear: (projectId: string) => void;
  /** The live search imports of each project. */
  searchRuns: Record<string, readonly string[]>;
  trackSearch: (projectId: string, runId: string) => void;
  settleSearch: (projectId: string, runId: string) => void;
  /** By project. */
  refusedQueries: Record<string, string>;
  keepRefusedQuery: (projectId: string, query: string) => void;
  dropRefusedQuery: (projectId: string) => void;
  /** By project, one a source. */
  underWay: Record<string, Partial<Record<RunSource, RunFrom>>>;
  /** `false`: one of that source is under way, and stays. */
  takeRun: (projectId: string, source: RunSource, from: RunFrom) => boolean;
  /** `signIn`: that of the run. One of an earlier person ends nothing. */
  endRun: (projectId: string, source: RunSource, signIn: number) => void;
}

/** Session memory only: a reload drops the tracking, never the import itself. */
export const usePubmedImportRuns = create<PubmedImportRunsStore>((set, get) => ({
  ownerId: null,
  signIn: 0,
  runs: {},
  searchRuns: {},
  refusedQueries: {},
  underWay: {},
  adoptOwner: (ownerId) => {
    const {ownerId: before, signIn} = get();
    if (before === ownerId) return;
    set({ownerId, signIn: signIn + 1, runs: {}, searchRuns: {}, refusedQueries: {}, underWay: {}});
  },
  track: (projectId, runId) => set((state) => ({runs: {...state.runs, [projectId]: {runId, settled: false}}})),
  settle: (projectId, runId) =>
    set((state) =>
      state.runs[projectId]?.runId === runId ? {runs: {...state.runs, [projectId]: {runId, settled: true}}} : state,
    ),
  clear: (projectId) =>
    set((state) => {
      const runs = {...state.runs};
      delete runs[projectId];
      return {runs};
    }),
  trackSearch: (projectId, runId) =>
    set((state) => {
      const live = state.searchRuns[projectId] ?? [];
      return live.includes(runId) ? state : {searchRuns: {...state.searchRuns, [projectId]: [...live, runId]}};
    }),
  settleSearch: (projectId, runId) =>
    set((state) => ({
      searchRuns: {
        ...state.searchRuns,
        [projectId]: (state.searchRuns[projectId] ?? []).filter((id) => id !== runId),
      },
    })),
  keepRefusedQuery: (projectId, query) =>
    set((state) => ({refusedQueries: {...state.refusedQueries, [projectId]: query}})),
  dropRefusedQuery: (projectId) =>
    set((state) => {
      const refusedQueries = {...state.refusedQueries};
      delete refusedQueries[projectId];
      return {refusedQueries};
    }),
  takeRun: (projectId, source, from) => {
    const {underWay} = get();
    if (underWay[projectId]?.[source]) return false;
    set({underWay: {...underWay, [projectId]: {...underWay[projectId], [source]: from}}});
    return true;
  },
  endRun: (projectId, source, signIn) =>
    set((state) =>
      state.signIn === signIn
        ? {underWay: {...state.underWay, [projectId]: {...state.underWay[projectId], [source]: undefined}}}
        : state,
    ),
}));
