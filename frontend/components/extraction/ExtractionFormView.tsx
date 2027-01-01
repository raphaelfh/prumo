/**
 * Extraction form view.
 *
 * Renders the form in two regions:
 * 1. ``studyLevelSections`` — top-level accordions, one instance per
 *    article (filled once regardless of the model selection).
 * 2. ``<ModelSection />`` — the model container's selector + container
 *    fields + per-model children, only when the template has a
 *    ``model_container`` (CHARMS does; PROBAST/QUADAS-2 don't).
 *
 * Owns AI extraction wiring (model identification + per-model batch +
 * cross-model batch) but delegates per-section rendering. After the
 * cleanup of migration ``0016_entity_role_column`` the legacy inline
 * conditional that compensated for the missing parent-fields render
 * has moved into ``ModelSection``.
 */

import {useRef, useState, type Ref} from 'react';
import {useReviewNavigation, type ReviewQuestion} from '@/hooks/extraction/useReviewNavigation';
import {useResizableTableColumns} from '@/components/shared/list/useResizableTableColumns';
import {ReviewQuickActions} from './review/ReviewQuickActions';
import type {ReviewWorkspace} from './review/ExtractionReviewTable';
import {useContainerNarrow} from '@/hooks/shared/useContainerNarrow';
import {entrySlotsShowing, resolveEntryGroup} from '@/lib/extraction/entrySlots';
import {needsLookAfterAI} from '@/lib/ai-extraction/suggestionUtils';
import type {FormQuestion} from '@/lib/runs/nextGap';
import {questionRowId} from '@/lib/runs/questionRow';
import {isEmptyValue} from '@/lib/ai-extraction/valueParser';
import {EntrySection} from './entries/EntrySection';
import {EntryFormProvider, type EntryFormContextValue} from './entries/EntryFormContext';
import {SectionAccordion} from './SectionAccordion';
import {SectionNavLayout, type SectionNavHandle} from '@/components/runs/SectionNavLayout';
import {buildSectionRegistry} from '@/lib/extraction/sectionRegistry';
import {useActiveSection} from '@/hooks/extraction/useActiveSection';
import type {
  ExtractionEntityTypeWithFields,
  ExtractionInstance,
  ExtractionValue,
} from '@/types/extraction';
import type {AISuggestion, AISuggestionHistoryItem} from '@/hooks/extraction/ai/useAISuggestions';
import type {EntryIdentityChanges} from './AddEntryDialog';
import {cn} from '@/lib/utils';
import {coordKey} from '@/lib/runs/coord';

export interface ExtractionFormViewProps {
  presentation?: 'review-table' | 'default';
  reviewDecisions?: ReviewWorkspace['decisions'];
  reviewProposals?: ReviewWorkspace['proposals'];
  reviewerId?: string | null;
  /** Every section of the template. Roots are derived, not passed. */
  entityTypes: ExtractionEntityTypeWithFields[];
  activeEntries: Record<string, string>;
  setActiveEntry: (slot: string, entryId: string) => void;
  handleOpenRenameDialog: (instanceId: string) => void;
  instances: ExtractionInstance[];
  values: Record<string, unknown>;
  updateValue: (instanceId: string, fieldId: string, value: ExtractionValue) => void;
  aiSuggestions: Record<string, AISuggestion>;
  acceptSuggestion: (instanceId: string, fieldId: string) => Promise<void>;
  selectSuggestion: (instanceId: string, fieldId: string, proposalRecordId: string, value: unknown, confidence: number) => Promise<void>;
  rejectSuggestion: (instanceId: string, fieldId: string) => Promise<void>;
  getSuggestionsHistory?: (instanceId: string, fieldId: string) => Promise<AISuggestionHistoryItem[]>;
  onRefreshInstances: () => Promise<void>;
  handleAddInstance: (entityTypeId: string, parentInstanceId: string | null) => void;
  /** Asks before removing one entry, or says who can. */
  handleRemoveEntry: (instanceId: string) => void;
  /** Several at once; absent for anybody but a manager. */
  handleRemoveEntries?: (instanceIds: string[]) => void;
  handleRenameInstance?: (instanceId: string, changes: EntryIdentityChanges) => Promise<void>;
  projectId: string;
  articleId: string;
  /** Required for section-scoped AI extraction. */
  templateId: string;
  /**
   * Active HITL session run id. Passed to AI extraction so proposals
   * accumulate on the session run instead of orphan new runs.
   */
  runId?: string | null;
  /**
   * The page's project-role gate, computed once from `useProjectMemberRole`:
   * false hides every AI kickoff in the form.
   */
  canRunAI: boolean;
  /** Callback to refresh values/suggestions after AI extraction. */
  onExtractionComplete?: () => void;
  /** The section layout's handle: the header's suggestion locate opens a section through it. */
  sectionNavRef?: Ref<SectionNavHandle>;
}

// `sectionNavRef` comes out of `props` first: the closures below run during render
// and capture `props`, and the compiler rejects a render-time closure holding a ref.
function ExtractionFormViewComponent({sectionNavRef, ...props}: ExtractionFormViewProps) {

  const roots = props.entityTypes.filter((et) => !et.parent_entity_type_id);
  const sectionRegistry = buildSectionRegistry({
    roots,
    entityTypes: props.entityTypes,
    instances: props.instances,
    values: props.values,
    activeEntries: props.activeEntries,
    articleId: props.articleId,
  });
  const sectionIds = sectionRegistry.map((s) => s.id);

  const reviewEnabled = props.presentation === 'review-table' && !!props.reviewDecisions;
  const paneRef = useRef<HTMLDivElement>(null);
  const guideNarrow = useContainerNarrow(paneRef, 600);
  const [wideGuideOpen, setWideGuideOpen] = useState(true);
  const [narrowGuideOpen, setNarrowGuideOpen] = useState(false);
  const guideOpen = guideNarrow ? narrowGuideOpen : wideGuideOpen;
  const setGuideOpen = guideNarrow ? setNarrowGuideOpen : setWideGuideOpen;
  const [widths, setWidths] = useState<Record<string, number>>({question: 270, value: 315});
  const columns = useResizableTableColumns({columnWidths: widths, setColumnWidths: setWidths,
    defaultColumnWidths: {question: 270, value: 315},
    storageKey: `prumo:extraction-review:${props.reviewerId ?? ''}:${props.templateId}:columns`,
    bounds: {question: {min: 160, max: 2400}, value: {min: 200, max: 2400}},
  });
  // Every question of every entry, in the order of the tree the form renders:
  // what is missing under another entry's tab is missing too.
  const questions: ReviewQuestion[] = [];
  const visited = new Set<string>();
  const walk = (entity: ExtractionEntityTypeWithFields, parent: string | null, path: string[], shown: boolean) => {
    const slot = `${entity.id}/${parent ?? ''}`;
    if (visited.has(slot)) return;
    visited.add(slot);
    const {entries, activeEntryId} = resolveEntryGroup(props.articleId, entity.id, parent, props.instances, props.activeEntries);
    const children = props.entityTypes.filter(item => item.parent_entity_type_id === entity.id);
    for (const instance of entries) {
      const entryPath = entity.cardinality === 'many' ? [...path, instance.label ?? ''] : path;
      const place = entryPath.filter(Boolean).join(' · ') || entity.label;
      // A section with children shows one entry; without, all its cards.
      const instanceShown = shown && (children.length === 0 || instance.id === activeEntryId);
      for (const field of entity.fields) {
        const coordinate = {instanceId: instance.id, fieldId: field.id};
        const key = coordKey(instance.id, field.id);
        const value = props.values[key];
        const suggestion = props.aiSuggestions[key];
        questions.push({...coordinate, sectionId: entity.id, label: field.label, place, shown: instanceShown,
          allowsNoInformation: field.allows_no_information !== false, gap: !isEmptyValue(value) ? null : field.is_required ? 'required' : 'optional',
          needsLook: needsLookAfterAI(suggestion, value)
            && !props.reviewDecisions?.isAccepted({...coordinate, id: suggestion.id, value: suggestion.value})});
      }
      for (const child of children) walk(child, instance.id, entryPath, instanceShown);
    }
  };
  for (const root of roots) walk(root, null, [], true);
  const localNavRef = useRef<SectionNavHandle>(null);
  const navigation = useReviewNavigation({rows: questions, scope: `${props.reviewerId}/${props.runId}/${props.articleId}/${props.templateId}/${reviewEnabled}`,
    onNavigate: row => localNavRef.current?.revealQuestion(row, 'row'),
  });
  const showQuestion = (question: FormQuestion) => {
    entrySlotsShowing(props.articleId, question.instanceId, props.instances, props.entityTypes)
      .forEach(([slot, entryId]) => props.setActiveEntry(slot, entryId));
    navigation.activate(question);
  };
  // Focus mode shows one question, so the pane bottoms out and the scroll spy
  // would hand the rail to the last section: the focused question's section owns it.
  const { activeId, registerSection, scrollToSection, activateSection } = useActiveSection(sectionIds,
    reviewEnabled && navigation.focused ? navigation.current?.sectionId : undefined);
  const [activeProposal, setActiveProposal] = useState<ReviewWorkspace['activeProposal']>(null);
  const review: ReviewWorkspace | undefined = reviewEnabled && props.reviewDecisions ? {
    proposals: props.reviewProposals ?? [],
    navigation, decisions: props.reviewDecisions, widths, columns, activeProposal,
    setActiveProposal: (instanceId, fieldId, proposal) => setActiveProposal(previous =>
      previous?.instanceId === instanceId && previous.fieldId === fieldId && previous.proposal === proposal ? previous : proposal ? {instanceId, fieldId, proposal} : null),
  } : undefined;

  const form: EntryFormContextValue = {
    presentation: props.presentation,
    review,
    projectId: props.projectId,
    articleId: props.articleId,
    templateId: props.templateId,
    runId: props.runId ?? undefined,
    canRunAI: props.canRunAI,
    entityTypes: props.entityTypes,
    instances: props.instances,
    values: props.values,
    updateValue: props.updateValue,
    aiSuggestions: props.aiSuggestions,
    acceptSuggestion: props.acceptSuggestion,
    rejectSuggestion: props.rejectSuggestion,
    selectSuggestion: props.selectSuggestion,
    getSuggestionsHistory: props.getSuggestionsHistory,
    onExtractionComplete: props.onExtractionComplete,
    onRefreshInstances: props.onRefreshInstances,
    registerSection,
    onAddEntry: props.handleAddInstance,
    onRemoveEntry: props.handleRemoveEntry,
    onRemoveEntries: props.handleRemoveEntries,
    onRenameInstance: props.handleRenameInstance ?? (async () => {}),
    onOpenRenameDialog: props.handleOpenRenameDialog,
    activeEntries: props.activeEntries,
    setActiveEntry: props.setActiveEntry,
  };

  return (
    <div ref={paneRef} className="min-w-0"><SectionNavLayout ref={sectionNavRef} reviewRef={localNavRef} items={sectionRegistry} activeId={activeId}
      questions={questions} onShowQuestion={showQuestion}
      onSelect={scrollToSection}
      onReviewSectionSelect={id => {
        if (review) {
          if (guideNarrow) setNarrowGuideOpen(false);
          const destination = questions.find(row => row.sectionId === id && row.shown);
          if (destination) {
            navigation.activate(destination);
            requestAnimationFrame(() => document.getElementById(questionRowId(destination))?.focus({preventScroll: true}));
          }
        }
      }} onActivate={activateSection}
      guideOverlay={review && guideNarrow}
      guideOpen={review ? guideOpen : undefined} onGuideOpenChange={setGuideOpen}
      toolbar={review ? <ReviewQuickActions review={review} rows={questions} suggestions={props.aiSuggestions} guideOpen={guideOpen} onToggleGuide={() => setGuideOpen(!guideOpen)}/> : undefined}>
      {/*
        The Provider sits here, and this component is NOT memoized. Inside a
        memo boundary its comparator would gate the whole context: one
        bail-out and no consumer at any depth updates again.
      */}
      <EntryFormProvider value={form}>
        <div className="space-y-4">
          {roots.map((entityType) =>
            entityType.cardinality === 'many' ? (
              <EntrySection key={entityType.id} group={entityType} parentInstanceId={null} />
            ) : (
              <div
                key={entityType.id}
                ref={(el) => registerSection(entityType.id, el)}
                tabIndex={-1}
                className={cn('outline-hidden', review ? 'scroll-mt-12' : 'scroll-mt-4')}
              >
                <SectionAccordion
                  presentation={props.presentation}
                  review={review}
                  entityType={entityType}
                  instances={props.instances.filter((i) => i.entity_type_id === entityType.id)}
                  fields={entityType.fields}
                  values={props.values}
                  onValueChange={props.updateValue}
                  projectId={props.projectId}
                  articleId={props.articleId}
                  templateId={props.templateId}
                  runId={props.runId ?? undefined}
                  canRunAI={props.canRunAI}
                  aiSuggestions={props.aiSuggestions}
                  onAcceptAI={props.acceptSuggestion}
                  onRejectAI={props.rejectSuggestion}
                  selectSuggestion={props.selectSuggestion}
                  getSuggestionsHistory={props.getSuggestionsHistory}
                  onAddInstance={() => props.handleAddInstance(entityType.id, null)}
                  onRenameInstance={props.handleRenameInstance}
                  onExtractionComplete={props.onExtractionComplete}
                />
              </div>
            ),
          )}
        </div>
      </EntryFormProvider>
    </SectionNavLayout></div>
  );
}

/**
 * Exported unmemoized, deliberately.
 *
 * The old `memo` + comparator existed for `models`/`modelsLoading` churn from
 * `useModelManagement`, which no longer exists. It also cannot do its job any
 * more: context consumers re-render through `memo` regardless, so it would
 * only retain the power to block a prop it does not list — and it now hosts
 * the EntryFormProvider, where a bail-out would freeze the entire form.
 */
export const ExtractionFormView = ExtractionFormViewComponent;
