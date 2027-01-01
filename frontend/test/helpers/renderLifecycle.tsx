/**
 * The shared run lifecycle hook over a stubbed transport. A test file that uses this mocks
 * `@/integrations/api`, `sonner`, `@/lib/copy`, `@/services/hitlConfigService` and
 * `@/integrations/supabase/client` itself: `vi.mock` is hoisted per file.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import { vi } from "vitest";

import { apiClient } from "@/integrations/api";
import { useRunLifecycleScreen, type UseRunLifecycleScreenArgs } from "@/hooks/runs/useRunLifecycleScreen";
import { runsKeys, type RunViewResponse } from "@/hooks/runs/types";
import type { RunScreenKind } from "@/lib/runs/runScreenKind";

import { BLIND_PERMISSIONS, makeRunView } from "./runScreenFixtures";

export const api = vi.mocked(apiClient);
export const order: string[] = [];

export function routeApi(failing: Record<string, Error> = {}) {
  api.mockImplementation(async (url: string, init?: { method?: string; body?: unknown }) => {
    order.push(url);
    const action = url.split("/").pop() ?? "";
    if (failing[action]) throw failing[action];
    if (action === "reviewers") return { reviewers: [] };
    if (action === "reopen") return { id: "run-2" };
    if (action === "view") return makeRunView();
    return init?.body ?? {};
  });
}

export interface Options {
  view?: RunViewResponse;
  permissions?: typeof BLIND_PERMISSIONS;
  saveNow?: () => Promise<unknown>;
  finalizedRunId?: string | null;
  ownLeft?: number;
  questions?: UseRunLifecycleScreenArgs["questions"];
  unkept?: UseRunLifecycleScreenArgs["unkept"];
  unanswered?: number;
  values?: Record<string, unknown>;
  goToNextGap?: UseRunLifecycleScreenArgs["goToNextGap"];
  goToFirst?: UseRunLifecycleScreenArgs["goToFirst"];
  requiredCoords?: string[];
}

/** The moves of the list, with the article it names next: null when nothing is left, undefined when it cannot tell. */
export const makeMoves = (next: string | null | undefined) => ({
  findNextToDo: vi.fn(async (): Promise<{ id: string; title: string } | null | undefined> =>
    (next == null ? next : { id: next, title: `Title ${next}` })),
  goToArticle: vi.fn(),
  goToOverview: vi.fn(),
  exit: vi.fn(),
});

export function renderLifecycle(kind: RunScreenKind, opts: Options = {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 60_000 }, mutations: { retry: false } },
  });
  const invalidate = vi.spyOn(queryClient, "invalidateQueries");
  const spies = {
    worklist: makeMoves("art-2"),
    refetchSession: vi.fn(async () => undefined),
    refreshReaders: vi.fn(async () => undefined),
    keepPublished: vi.fn(async () => {
      order.push("keep");
      return true;
    }),
    saveNow: vi.fn(
      opts.saveNow ??
        (async () => {
          order.push("flush");
        }),
    ),
  };
  const view = "view" in opts ? opts.view : makeRunView();
  // The page holds the run, and a read of a moment ago counts as fresh there.
  if (view) queryClient.setQueryData(runsKeys.detail(view.run.id), view);
  const kindTerms =
    kind === "extraction"
      ? { kind, ownLeft: opts.ownLeft ?? 0 }
      : { kind, unanswered: opts.unanswered ?? 0 };
  const args = {
    ...kindTerms,
    questions: opts.questions ?? [],
    unkept: opts.unkept ?? [],
    projectId: "p1",
    runId: view ? view.run.id : null,
    runDetail: view,
    permissions: opts.permissions ?? BLIND_PERMISSIONS,
    currentUserId: "reviewer-1",
    values: opts.values ?? {},
    goToNextGap: opts.goToNextGap ?? (() => null),
    goToFirst: opts.goToFirst ?? (() => undefined),
    requiredCoords: opts.requiredCoords ?? [],
    finalizedRunId: opts.finalizedRunId,
    ...spies,
  } as UseRunLifecycleScreenArgs;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  const { result, rerender, unmount } = renderHook((props: UseRunLifecycleScreenArgs) => useRunLifecycleScreen(props), {
    wrapper,
    initialProps: args,
  });
  const change = (patch: Partial<UseRunLifecycleScreenArgs>) =>
    rerender({ ...args, ...patch } as UseRunLifecycleScreenArgs);
  return { result, invalidate, change, unmount, ...spies };
}

/** A question of the form with no answer. */
export const gap = (fieldId: string, kind: "required" | "optional" = "required") =>
  ({ instanceId: "i1", fieldId, sectionId: "s1", label: fieldId, place: "Section", gap: kind });
export const coord = (fieldId: string) => ({ instanceId: "i1", fieldId });

export const posted = (action: string) =>
  api.mock.calls.find(([url]) => url === `/api/v1/runs/run-1/${action}`);

/** Before each test. */
export function resetLifecycleApi() {
  vi.clearAllMocks();
  order.length = 0;
  routeApi();
}
