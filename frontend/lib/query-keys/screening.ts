/**
 * TanStack Query keys for title/abstract screening. Every screening read of a
 * project sits under `project(projectId)`, so every screening mutation — and
 * every article write, through `invalidateScreening` — invalidates that one
 * prefix. A record read is keyed by its assignment id alone (the route carries
 * no project), so a decision invalidates it too.
 */
import type {QueryClient} from '@tanstack/react-query';

import type {ListScope} from '@/lib/scope';
import type {QueryOnOffer} from '@/lib/search/queryOnOffer';
import type {DuplicateGroupsRequest} from '@/services/duplicateGroupsService';
import type {RecordsOrder} from '@/services/searchService';
import type {components} from '@/types/api/schema';

type ScreeningPhase = components['schemas']['ScreeningRecordRow']['phase'];
type ScreeningPolicyChange = components['schemas']['ScreeningPolicyChange'];

export const screeningKeys = {
  all: ['screening'] as const,
  project: (projectId: string) => [...screeningKeys.all, 'project', projectId] as const,
  config: (projectId: string) => [...screeningKeys.project(projectId), 'config'] as const,
  /** Who decides: the stored choices and, per pair of choices, what saving them would move. */
  policy: (projectId: string) => [...screeningKeys.project(projectId), 'policy'] as const,
  policyPreview: (projectId: string, change: ScreeningPolicyChange | null) =>
    [...screeningKeys.policy(projectId), 'preview', change] as const,
  /** The project's searches: under `project`, so every import, correction and withdrawal refreshes the list. */
  searches: (projectId: string) => [...screeningKeys.project(projectId), 'searches'] as const,
  /** The search strategy: under `project`, so it is read again with the searches. A save writes it here itself. */
  strategy: (projectId: string) => [...screeningKeys.project(projectId), 'strategy'] as const,
  /** AI-suggested terms: under `project`, read again with the strategy. */
  suggestions: (projectId: string) => [...screeningKeys.project(projectId), 'suggestions'] as const,
  /**
   * PubMed's answer about a query text. Outside `project`: a screening write does not change it, and
   * reading it again would spend the person's quota.
   */
  pubmedCheck: (projectId: string, queryText: string | null) =>
    [...screeningKeys.all, 'pubmed-check', projectId, queryText] as const,
  /**
   * PubMed's answer about the query on offer in Sources, named by where it stands, never by its text.
   * Outside `project`, as the check above.
   */
  sourceCheck: (projectId: string, from?: QueryOnOffer['from'], version?: number, savedAt?: string | null) =>
    [...screeningKeys.all, 'source-check', projectId, from, version, savedAt] as const,
  /** PubMed's counts of one concept of a saved version. Outside `project` for the same reason. */
  conceptCounts: (projectId: string, strategyVersion: number, conceptId: string) =>
    [...screeningKeys.all, 'concept-counts', projectId, strategyVersion, conceptId] as const,
  /** Ten records of a query text on PubMed. Outside `project`, as the check. */
  pubmedRecords: (projectId: string, queryText: string | null, order: RecordsOrder | null, page: number) =>
    [...screeningKeys.all, 'pubmed-records', projectId, queryText, order, page] as const,
  importRun: (projectId: string, syncRunId: string) =>
    [...screeningKeys.project(projectId), 'import-run', syncRunId] as const,
  records: (projectId: string, phase?: ScreeningPhase) =>
    phase
      ? ([...screeningKeys.project(projectId), 'records', phase] as const)
      : ([...screeningKeys.project(projectId), 'records'] as const),
  /** The person's own sorting: under `project`, so the read that follows an answer refreshes it. */
  order: (projectId: string) => [...screeningKeys.project(projectId), 'order'] as const,
  /** The source each record counts under: under `project`, so an import or a named file refreshes it. */
  recordSources: (projectId: string) => [...screeningKeys.project(projectId), 'record-sources'] as const,
  prisma: (projectId: string) => [...screeningKeys.project(projectId), 'prisma'] as const,
  /** The Overview projection: under `project`, so every screening write refreshes it. */
  overview: (projectId: string) => [...screeningKeys.project(projectId), 'overview'] as const,
  /** The consensus quality summary of a scope and template: under `project`, so every screening write refreshes it. */
  qualitySummary: (projectId: string, scope: ListScope, templateId: string | null) =>
    [...screeningKeys.project(projectId), 'quality-summary', scope, templateId] as const,
  /** The facts the Methods text is built from: under `project`, so every screening write refreshes it. */
  methods: (projectId: string) => [...screeningKeys.project(projectId), 'methods'] as const,
  /** The search report: under `project`, so every import, correction and withdrawal reads it again. */
  searchReport: (projectId: string) => [...screeningKeys.project(projectId), 'search-report'] as const,
  /** Key terms: under `project`, so an answer and a change of who decides read them again. */
  terms: (projectId: string) => [...screeningKeys.project(projectId), 'terms'] as const,
  /** Beside one record, by where its answer stands: that decides whose terms the person may see. */
  recordTerms: (projectId: string, assignmentId: string, answer: string) =>
    [...screeningKeys.terms(projectId), assignmentId, answer] as const,
  /** On the home and the lists, where no record is open. */
  homeTerms: (projectId: string) => [...screeningKeys.terms(projectId), 'home'] as const,
  /** AI-suggested key terms, by the place they show at. Not under `terms`, whose reads are patched as one. */
  termSuggestions: (projectId: string, place: string) =>
    [...screeningKeys.project(projectId), 'term-suggestions', place] as const,
  /** How far the AI has read, and the line: under `project`, as an answer may move the line. */
  aiProgress: (projectId: string) => [...screeningKeys.project(projectId), 'ai-progress'] as const,
  /** How far the AI is with deciding alone: under `project`, as an answer takes a record from it. */
  aiDecisions: (projectId: string) => [...screeningKeys.project(projectId), 'ai-decisions'] as const,
  /** The records of "Check these again": under `project`, as an answer settles one. */
  aiDifferences: (projectId: string) => [...screeningKeys.project(projectId), 'ai-differences'] as const,
  /** What the AI would read. Outside `project`: the server goes through every text for it. */
  aiOffer: (projectId: string) => [...screeningKeys.all, 'ai-offer', projectId] as const,
  /**
   * The list by AI match, under AI first. Outside `project`: the server goes through every text for it,
   * and marks each record it places.
   */
  aiOrder: (projectId: string) => [...screeningKeys.all, 'ai-order', projectId] as const,
  /**
   * What the AI found, by the choice in force (`aiChoice`), the record and where its answer stands
   * (`id:answer`): another choice shows nothing of the last one. Outside `project`: the server marks a
   * result as seen each time it sends one, so no write elsewhere asks again.
   */
  aiResults: (projectId: string, choice: string, records: readonly string[]) =>
    [...screeningKeys.all, 'ai-results', projectId, choice, records] as const,
  aiFindings: (choice: string, record: string | null) => [...screeningKeys.all, 'ai-findings', choice, record] as const,
  /**
   * The random check, by whether one is open. Outside `project`: with none open the server goes through every
   * text for a manager. The answer queue has an open one read again after each answer.
   */
  aiCheck: (projectId: string, isOpen?: boolean) =>
    [...screeningKeys.all, 'ai-check', projectId, ...(isOpen === undefined ? [] : [isOpen])] as const,
  /** The kept records that the AI would have dropped: marked as seen when sent, so asked for by the result alone. */
  aiMissed: (projectId: string, checkId: string) => [...screeningKeys.all, 'ai-missed', projectId, checkId] as const,
  duplicates: (projectId: string) => [...screeningKeys.project(projectId), 'duplicates'] as const,
  duplicateStatus: (projectId: string) => [...screeningKeys.duplicates(projectId), 'status'] as const,
  duplicateGroups: (projectId: string, request: DuplicateGroupsRequest) =>
    [...screeningKeys.duplicates(projectId), 'groups', request] as const,
  duplicatesRemoved: (projectId: string) => [...screeningKeys.duplicates(projectId), 'removed'] as const,
  duplicatesRemovedIds: (projectId: string) => [...screeningKeys.duplicates(projectId), 'removed-ids'] as const,
  /** The review-scope read: under `project`, so every screening write refreshes it. */
  scope: (projectId: string, scope: ListScope) => [...screeningKeys.project(projectId), 'scope', scope] as const,
  /** What an export of `request` would include; refreshed with every screening write. */
  exportPreview: (projectId: string, request: unknown) =>
    [...screeningKeys.project(projectId), 'export-preview', request] as const,
  /** Reports chosen outside prumo: the selection read and, under it, the preview of a pending write. */
  externalSelection: (projectId: string) => [...screeningKeys.project(projectId), 'external-selection'] as const,
  externalPreview: (projectId: string, articleIds: string[]) =>
    [...screeningKeys.externalSelection(projectId), 'preview', articleIds] as const,
  /** Every study of the project with its links and overlap flags. */
  studies: (projectId: string) => [...screeningKeys.project(projectId), 'studies'] as const,
  assignment: (assignmentId: string) => [...screeningKeys.all, 'assignment', assignmentId] as const,
} as const;

/**
 * A study link was written: only the studies read and the PRISMA counts refetch. Grouping
 * reports changes no scope id, export preview, record list, article list or Overview figure,
 * so none of those is invalidated.
 */
export function invalidateStudies(queryClient: QueryClient, projectId: string): Promise<unknown> {
  return Promise.all([
    queryClient.invalidateQueries({queryKey: screeningKeys.studies(projectId)}),
    queryClient.invalidateQueries({queryKey: screeningKeys.prisma(projectId)}),
  ]);
}

/** Refetch every screening read of the project: an article was created, edited, deleted or imported. */
export function invalidateScreening(queryClient: QueryClient, projectId: string): Promise<void> {
  return queryClient.invalidateQueries({queryKey: screeningKeys.project(projectId)});
}
