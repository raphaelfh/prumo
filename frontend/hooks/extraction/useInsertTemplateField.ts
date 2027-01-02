/**
 * Serialized insert queue for the grid's ghost-row Enter-chain (B-5
 * Task 4). The panel keeps the OPTIMISTIC rows (pending state merged
 * into the tree before `buildTemplateTree` — never `setQueryData` on the
 * shared template-entity-types cache, which the worklist/dashboard read);
 * this hook owns the writes and the five concurrency rules:
 *
 *   1. every insert reports back by CLIENT KEY (`onConfirmed`) so the
 *      panel can reconcile its pending row with the server id
 *   2. structure invalidation is SUPPRESSED while the queue is non-empty
 *      and fires ONCE on drain (a 5-field chain must not race the
 *      pending rows with 10 refetches)
 *   3. `sort_order` is computed at DEQUEUE time — session base + inserts
 *      already committed into the section this session
 *   4. the collision suffix sees IN-QUEUE names (there is NO unique
 *      constraint on `(entity_type_id, name)`; a stale suffix would
 *      insert silent duplicates) — a collision never dead-ends mid-chain
 *   5. an edit on a still-pending row queues BEHIND its insert by client
 *      key and runs against the returned server id
 *
 * The queue lives at MODULE scope — no try/finally in the hook
 * body (React Compiler `all_errors`); the async plumbing chains through
 * module-level functions, which the compiler never touches.
 *
 * B-4 invariant (migrated from the late field-management hook's
 * republish test): inserts are draft edits — NOTHING here republishes.
 *
 * @module hooks/extraction/useInsertTemplateField
 */

import {useState} from 'react';
import {toast} from 'sonner';

import {dropRewritten, keepRefusedEdit, savesSent, wasDeleted} from '@/hooks/extraction/useFieldSaves';
import {
  useTemplateConfigCaches,
  type TemplateConfigCaches,
} from '@/hooks/extraction/useTemplateRepublish';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {isNoConnection} from '@/lib/error-utils';
import {uniqueKey} from '@/lib/extraction/slug';
import {withNewFields} from '@/lib/extraction/structureRows';
import {insertField, unansweredQuestion, updateField} from '@/services/extractionFieldService';
import {
  changeRefusedQuestion,
  keepRefusedQuestion,
  savesAccount,
  trackTemplateWrite,
  withChanges,
  type RefusedQuestion,
} from '@/stores/templateSaves';
import {
  ExtractionFieldSchema,
  type ExtractionField,
  type ExtractionFieldInsert,
  type ExtractionFieldUpdate,
} from '@/types/extraction';

export interface EnqueueInsertArgs {
  entityTypeId: string;
  /** Trimmed, non-empty label from the ghost editor. */
  label: string;
  /** The label of its first try, when it is sent again. */
  firstLabel?: string;
  /** Field names already COMMITTED in the section (fetched rows). Names
   * queued this session are tracked by the queue itself (rule 4). */
  existingNames: readonly string[];
  /** Max sort_order among committed fields in the section (fetched rows). */
  baseSortOrder: number;
}

export interface EnqueuedInsert {
  /** Panel-local identity of the optimistic row until the drain refetch. */
  clientKey: string;
  /** The collision-suffixed snake_case key the row will be inserted with. */
  name: string;
}

export interface UseInsertTemplateFieldArgs {
  projectId: string;
  templateId: string;
  /** The server confirmed a queued insert: reconcile the pending row
   * (client key → server row) and remap any focus coordinate. */
  onConfirmed: (clientKey: string, field: ExtractionField) => void;
  /** The insert failed: drop the row. What was typed waits in `templateSaves`. */
  onFailed: (clientKey: string) => void;
  /** The queue drained AND the one structure refetch landed: confirmed
   * pending rows are now served by the cache and can be pruned. */
  onDrained: () => void;
}

// ---------------------------------------------------------------------------
// Module-scope queue (one Configuration panel is mounted at a time)
// ---------------------------------------------------------------------------

interface SessionDeps {
  projectId: string;
  /** The typed field endpoints are template-scoped (B-7). */
  templateId: string;
  /** Whose form this is (`savesAccount`): nothing queued in it is sent for another person. */
  account: number;
  confirmStructure: TemplateConfigCaches['confirmStructure'];
  invalidateStructure: TemplateConfigCaches['invalidateStructure'];
  isListed: TemplateConfigCaches['isListed'];
  onConfirmed: UseInsertTemplateFieldArgs['onConfirmed'];
  onFailed: UseInsertTemplateFieldArgs['onFailed'];
  onDrained: UseInsertTemplateFieldArgs['onDrained'];
}

type AskedQuestion = Pick<RefusedQuestion, 'sectionId' | 'label' | 'firstLabel'>;

interface QueueSession {
  /** Refreshed on every enqueue so late confirmations use live callbacks. */
  deps: SessionDeps;
  /** ONE toast per session for tasks that THREW (services return
   * ErrorResult, so a rejection is an unexpected bug/network wedge). */
  taskErrorToastShown: boolean;
  /** Names queued or committed this session, per section (rule 4). */
  takenNames: Map<string, Set<string>>;
  /** What each queued insert asked for: its section (a key EDIT on a
   * still-pending row must land in that section's takenNames, rule 4) and
   * its name, for what is said and kept when it is refused. */
  askedByClientKey: Map<string, AskedQuestion>;
  /** What was changed in it since: it waits with the question if that is refused. */
  changesByClientKey: Map<string, ExtractionFieldUpdate>;
  /** Committed max sort_order per section, frozen at first enqueue. */
  sortBase: Map<string, number>;
  /** Inserts committed this session, per section (rule 3). */
  committedCount: Map<string, number>;
  /** Client key → the row the server holds, for updates queued behind inserts (rule 5). */
  rowByClientKey: Map<string, ExtractionField>;
  /** Queued-but-unfinished tasks; 0 after a task ⇒ drain. */
  activeTasks: number;
}

let session: QueueSession | null = null;
let queueTail: Promise<void> = Promise.resolve();
let clientKeySeq = 0;
/** The rows of the sessions that ended: a control that still knew the client key may save after that. */
const landed = new Map<string, ExtractionField>();
/** Resolves once every new question sent so far has its answer, and the list shows it. */
export const questionsSent = (): Promise<void> => queueTail;

function ensureSession(deps: SessionDeps): QueueSession {
  // A queue left behind by another account ends by itself, sending nothing.
  if (session?.deps.account === deps.account) {
    session.deps = deps;
    return session;
  }
  const opened: QueueSession = {
    deps,
    taskErrorToastShown: false,
    takenNames: new Map(),
    askedByClientKey: new Map(),
    changesByClientKey: new Map(),
    sortBase: new Map(),
    committedCount: new Map(),
    rowByClientKey: new Map(),
    activeTasks: 0,
  };
  session = opened;
  return opened;
}

/**
 * A task THREW (services return ErrorResult, so this is unexpected):
 * swallow the rejection so the tail chain recovers — an unhandled
 * rejection here would strand `activeTasks`, kill the drain, and chain
 * every later enqueue onto a rejected promise (silent data loss until
 * reload). Insert tasks carry their client key so the panel drops the
 * orphaned optimistic row; update tasks pass null (their row survives).
 */
function failTask(s: QueueSession, clientKey: string | null, error: unknown): void {
  console.error('[useInsertTemplateField] queued task threw:', error);
  const message = error instanceof Error ? error.message : String(error);
  if (!s.taskErrorToastShown) {
    s.taskErrorToastShown = true;
    const copyKey = clientKey ? 'errors_addField' : 'errors_updateField';
    toast.error(`${t('extraction', copyKey)}: ${message}`);
  }
  if (clientKey) refuseInsert(s, clientKey, message);
}

/** The question is not in the form: its text stays, with the reason, until the person is done with it. */
function refuseInsert(
  s: QueueSession,
  clientKey: string,
  reason: string,
  requestId: string | null = null,
): void {
  const asked = s.askedByClientKey.get(clientKey);
  const {templateId, account, isListed, onFailed} = s.deps;
  // With its section deleted, there is no row left to show it in.
  if (asked && account === savesAccount() && isListed(asked.sectionId)) {
    const question = {clientKey, ...asked, changes: {}, reason, requestId};
    keepRefusedQuestion(templateId, withChanges(question, s.changesByClientKey.get(clientKey) ?? {}));
  }
  onFailed(clientKey);
}

function enqueueTask(
  s: QueueSession,
  clientKey: string | null,
  task: () => Promise<void>,
): void {
  s.activeTasks += 1;
  const done = queueTail.then(task).catch((error: unknown) => failTask(s, clientKey, error));
  // Publish waits for a question on its way, like for any other change.
  void trackTemplateWrite(s.deps.templateId, () => done);
  queueTail = done.then(() => finishTask(s));
}

async function finishTask(s: QueueSession): Promise<void> {
  s.activeTasks -= 1;
  if (s.activeTasks > 0) return;
  // Drain (rule 2): ONE structure invalidation for the whole chain. It
  // resolves when its read failed too, so what the list does not serve yet is
  // put in it: by onDrained it holds every confirmed row.
  await s.deps.invalidateStructure();
  if (s.activeTasks > 0) return; // new work joined while the refetch ran
  const rows = s.rowByClientKey;
  await s.deps.confirmStructure((read) => withNewFields(read, [...rows.values()]));
  if (s.activeTasks > 0) return;
  if (session === s) session = null;
  for (const [clientKey, row] of rows) landed.set(clientKey, row);
  s.deps.onDrained();
}

async function runInsert(
  s: QueueSession,
  clientKey: string,
  {sectionId: entityTypeId, label, firstLabel}: AskedQuestion,
  name: string,
): Promise<void> {
  const {projectId, templateId, account, isListed} = s.deps;
  if (account !== savesAccount()) return;
  if (!isListed(entityTypeId)) {
    s.deps.onFailed(clientKey);
    return;
  }

  // Rule 3: dequeue-time sort_order — the frozen committed base plus
  // every insert this session already landed in the section.
  const sortOrder =
    (s.sortBase.get(entityTypeId) ?? 0) + (s.committedCount.get(entityTypeId) ?? 0) + 1;

  // Ghost-insert defaults; same shape the late add-field dialog submitted.
  const zodResult = ExtractionFieldSchema.safeParse({
    name,
    label,
    description: null,
    field_type: 'text',
    is_required: false,
    validation_schema: {},
    sort_order: sortOrder,
  });
  if (!zodResult.success) {
    toast.error(
      t('extraction', 'errors_validationPrefix').replace(
        '{{message}}',
        zodResult.error.issues[0].message,
      ),
    );
    refuseInsert(s, clientKey, zodResult.error.issues[0].message);
    return;
  }

  const newField: ExtractionFieldInsert = {
    entity_type_id: entityTypeId,
    name: zodResult.data.name,
    label: zodResult.data.label,
    description: null,
    field_type: zodResult.data.field_type,
    is_required: zodResult.data.is_required,
    validation_schema: zodResult.data.validation_schema ?? {},
    allowed_values: null,
    unit: null,
    allowed_units: null,
    sort_order: zodResult.data.sort_order,
  };

  const result = await insertField(projectId, templateId, newField, firstLabel);
  if (!result.ok) {
    console.error('[useInsertTemplateField] insert failed:', result.error);
    const isNoManager = result.error instanceof ApiError && result.error.status === 403;
    let reason = isNoManager ? t('extraction', 'errors_noPermissionAddField') : result.error.message;
    if (await wasDeleted(s.deps, entityTypeId, result.error)) reason = t('templateConfig', 'sectionGone');
    // Without an answer nobody knows whether it was added: another try finds it if it was.
    toast.error(
      isNoConnection(result.error)
        ? reason
        : t('templateConfig', 'questionNotAdded').replace('{{field}}', label).replace('{{reason}}', reason),
    );
    refuseInsert(s, clientKey, reason, unansweredQuestion(templateId, newField, firstLabel));
    return;
  }

  s.committedCount.set(entityTypeId, (s.committedCount.get(entityTypeId) ?? 0) + 1);
  s.rowByClientKey.set(clientKey, result.data);
  s.deps.onConfirmed(clientKey, result.data);
  // An earlier try had arrived, and its question still has the label it was sent with.
  if (label !== firstLabel && result.data.label !== label) await runUpdate(s, clientKey, {label});
}

async function runUpdate(
  s: QueueSession,
  clientKey: string,
  updates: ExtractionFieldUpdate,
): Promise<void> {
  const row = s.rowByClientKey.get(clientKey) ?? landed.get(clientKey);
  if (!row) return; // its insert was refused: the edit waits with the question
  const {projectId, templateId, account, isListed, confirmStructure} = s.deps;
  // The other half of the same choice may be on its way for a question that is there already.
  await savesSent();
  // A row of this session may not be in the list yet; an earlier one that is not there was deleted.
  const listed = s.rowByClientKey.has(clientKey) ? row.entity_type_id : row.id;
  if (account !== savesAccount() || !isListed(listed)) return;
  const result = await updateField(projectId, templateId, row.id, updates);
  if (result.ok) {
    s.rowByClientKey.set(clientKey, {...row, ...updates});
    dropRewritten(templateId, row.id, updates);
  } else {
    console.error('[useInsertTemplateField] pending-row update failed:', result.error);
    // The row exists by now: its refused edit waits under its real id.
    // The list may not show it yet, and what waits for a question the list lacks is forgotten.
    await confirmStructure((rows) => withNewFields(rows, [row]));
    const label = updates.label ?? s.askedByClientKey.get(clientKey)?.label ?? '';
    await keepRefusedEdit(s.deps, {rowId: row.id, label}, updates, result.error);
  }
}

function enqueueInsertTask(args: EnqueueInsertArgs, deps: SessionDeps): EnqueuedInsert {
  const s = ensureSession(deps);
  if (!s.sortBase.has(args.entityTypeId)) {
    s.sortBase.set(args.entityTypeId, args.baseSortOrder);
  }
  let taken = s.takenNames.get(args.entityTypeId);
  if (!taken) {
    taken = new Set();
    s.takenNames.set(args.entityTypeId, taken);
  }
  // Rule 4: the suffix must see IN-QUEUE names, not just committed ones.
  const name = uniqueKey(args.label, new Set([...args.existingNames, ...taken]), 'field');
  taken.add(name);
  clientKeySeq += 1;
  const clientKey = `pending-field-${clientKeySeq}`;
  const {entityTypeId: sectionId, label, firstLabel = label} = args;
  const asked = {sectionId, label, firstLabel};
  s.askedByClientKey.set(clientKey, asked);
  enqueueTask(s, clientKey, () => runInsert(s, clientKey, asked, name));
  return {clientKey, name};
}

function enqueueUpdateTask(
  clientKey: string,
  updates: ExtractionFieldUpdate,
  deps: SessionDeps,
): void {
  changeRefusedQuestion(deps.templateId, clientKey, updates);
  // No session and no row: its insert was refused.
  if (!session && !landed.has(clientKey)) return;
  const s = ensureSession(deps);
  s.changesByClientKey.set(clientKey, {...s.changesByClientKey.get(clientKey), ...updates});
  // A key EDIT on the still-pending row renames it: later ghost inserts
  // must suffix against the NEW name too (rule 4). The old name stays
  // taken — reusing it mid-session risks a silent duplicate.
  if (typeof updates.name === 'string') {
    const sectionId = s.askedByClientKey.get(clientKey)?.sectionId;
    if (sectionId) s.takenNames.get(sectionId)?.add(updates.name);
  }
  // Rule 5: same FIFO as the inserts — the update runs BEHIND the insert
  // that creates its row, then resolves the client key to the server id.
  enqueueTask(s, null, () => runUpdate(s, clientKey, updates));
}

/**
 * Test seam: the insert queue is module state that outlives any single hook
 * instance, so suites must reset it between cases. Production has no reason
 * to reset a live queue, so this has no production caller by design.
 *
 * @internal
 */
export function resetTemplateFieldInsertQueueForTests(): void {
  session = null;
  queueTail = Promise.resolve();
  clientKeySeq = 0;
  landed.clear();
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useInsertTemplateField(args: UseInsertTemplateFieldArgs) {
  const {confirmStructure, invalidateStructure, isListed} = useTemplateConfigCaches(
    args.projectId,
    args.templateId,
  );
  const [account] = useState(savesAccount);

  const deps: SessionDeps = {
    projectId: args.projectId,
    templateId: args.templateId,
    account,
    confirmStructure,
    invalidateStructure,
    isListed,
    onConfirmed: args.onConfirmed,
    onFailed: args.onFailed,
    onDrained: args.onDrained,
  };

  /** Synchronous: returns the client key + collision-suffixed name the
   * caller uses for its optimistic row; the write runs serialized. */
  const enqueueInsert = (request: EnqueueInsertArgs): EnqueuedInsert =>
    enqueueInsertTask(request, deps);

  /** Edit on a still-pending row: queued behind its insert (rule 5). */
  const enqueueUpdate = (clientKey: string, updates: ExtractionFieldUpdate): void =>
    enqueueUpdateTask(clientKey, updates, deps);

  return {enqueueInsert, enqueueUpdate};
}
