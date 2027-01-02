/**
 * UI copy for the template Configuration tab (template-config grid,
 * inspector, move/reorder). English only.
 *
 * ALL new B-6 strings (move, reorder, drag, undo, command menu) land in
 * THIS namespace — `lib/copy/extraction.ts` sits at its file-size ratchet
 * ceiling and must not grow.
 */
export const templateConfig = {
  // --- Settled before publishing, and details that save as they are typed ---
  blockerInstruction: 'The general AI instruction has changes you did not save. Save or cancel them.',
  blockerNoOptions: '“{{field}}” is a choice question without options. Add its options, or change its type.',
  blockerNotSaved: 'Your last change to “{{field}}” is not saved. Try again or undo it.',
  blockerOpen: 'Show',
  blockersTitle: 'Before you publish',
  addGroupDialogDesc: 'Use it for things an article has several of, such as models or arms. Reviewers add one entry for each, and answer the questions inside it again each time.',
  addGroupDialogTitle: 'Add repeating group',
  addRepeatingGroup: 'Add repeating group…',
  addSectionDialogDesc: 'A section keeps related questions together.',
  addSectionMenu: 'Add section',
  cardinalityOncePerEntry: 'Once per {{noun}}',
  cardinalityRepeatsPerEntry: 'Repeats per {{noun}}',
  cardinalityRootInfo: 'Choose several times for something an article has more than one of, such as authors or groups.',
  cardinalityRootMultipleHint: 'Reviewers add one entry for each, for example each group',
  cardinalityRootSingleHint: 'For example country, or study design',
  // --- B-9b2a: the read-only "unpublished changes" sheet (D7/D8) ---
  //
  // One sentence per generated ChangeVariant. The map in
  // TemplateConfigDiffSheet is `satisfies Record<ChangeVariant, CopyKey>`,
  // so a wire change breaks the typecheck instead of shipping a blank row.
  changeEntityTypeAdded: 'Section added',
  // D8: fields reordered INSIDE a section. Entity types themselves never
  // reorder, so this must never say "sections were reordered". The count is
  // the POPULATION of fields that survived in the section on both sides
  // (template_diff._diff_field_order excludes ids that were added, removed,
  // or re-parented) — NOT the number that swapped places. A single swap
  // among five survivors still reports 5, so the sentence names the
  // population, never the movers — which is also why this and
  // `changeFieldOptionsReordered` cannot be one shared string (this one
  // excludes just-added fields; the options one includes just-added
  // options).
  changeEntityTypeFieldsReordered: 'Order changed among {{n}} questions in this section',
  changeEntityTypeModified: 'Section changed',
  changeEntityTypeRemoved: 'Section removed',
  changeFieldAdded: 'Question added',
  changeFieldModified: 'Question changed',
  changeFieldMoved: 'Question moved to another section',
  changeFieldOptionAdded: 'Option added',
  changeFieldOptionRemoved: 'Option removed',
  changeFieldOptionRenamed: 'Option renamed',
  // D8: the option count INCLUDES options added in the same diff
  // (template_diff._diff_options reports len(new) over the whole new list),
  // so "N options reordered" would claim N moves that did not happen. The
  // honest phrasing names the population, not the moves.
  changeFieldOptionsReordered: 'Order changed among {{n}} options',
  changeFieldRemoved: 'Question removed',
  // Degenerate reorder row (no count on the wire): says the direction of
  // the change without inventing arithmetic for either population.
  changeReorderPlain: 'Order changed',
  changeTemplateInstructionAdded: 'AI instruction added',
  changeTemplateInstructionModified: 'AI instruction changed',
  changeTemplateInstructionRemoved: 'AI instruction removed',
  // Runtime `??` fallback for a server ahead of this bundle — t() answers
  // an unknown key with '', which would render a row with no sentence.
  changeUnknown: 'Changed',
  // A detail that could not be saved: kept on screen until it is sent again or given up.
  changeNotSaved: 'Your change to “{{field}}” was not saved. {{reason}}',
  changeNotSavedBody: 'Your last change here is not saved. {{reason}}',
  changeNotSavedMark: 'Not saved',
  // Why it was not: deleted meanwhile by somebody else, or given another type.
  questionGone: 'It is no longer in the form.',
  sectionGone: 'Its section is no longer in the form.',
  typeHasNoList: 'The type of the question changed meanwhile.',
  changeTryAgain: 'Try again',
  questionDrop: 'Remove this question',
  changeUndo: 'Undo change',
  deleteRepeatingGroup: 'Delete repeating group…',
  // Badge on a diff row whose change alters the AI prompt or output schema.
  diffAffectsAiBadge: 'AI input',
  // Attribute names, so a row says "Required" instead of "is_required".
  // Descriptive only: NO row claims a downstream effect, which is what
  // `validation_schema` requires (it has no functional reader anywhere in
  // the product) and what every other attribute gets for free.
  diffAttrAllowedUnits: 'Allowed units',
  diffAttrAllowedValues: 'Options',
  diffAttrAllowOther: '“Other” option',
  diffAttrAllowsNoInformation: '“Not reported” option',
  diffAttrAllowsNotApplicable: '“Not applicable” option',
  diffAttrAllowsNotEvaluated: '“Not evaluated” option',
  diffAttrAnalysisRole: 'Use in the analysis',
  diffAttrCardinality: 'Repeats',
  diffAttrDescription: 'Help text',
  diffAttrEntryLabel: 'Name of one entry',
  diffAttrFieldType: 'Type of answer',
  diffAttrIsEntityKey: 'Tells entries apart',
  diffAttrIsRequired: 'Required',
  diffAttrLabel: 'Name',
  diffAttrLlmDescription: 'Instruction for the AI',
  diffAttrLlmTemplateInstruction: 'AI instruction',
  diffAttrMeasure: 'Measure',
  diffAttrName: 'Technical name',
  diffAttrOtherLabel: 'Name of the “Other” option',
  diffAttrOtherPlaceholder: 'Hint of the “Other” text box',
  diffAttrParentEntityTypeId: 'Parent section',
  diffAttrRole: 'Role',
  diffAttrUnit: 'Unit',
  diffAttrValidationSchema: 'Validation schema',
  // D8: reuses the discardTooltipBaselineTooOld framing. It must not read
  // as "no changes" — the draft HAS changes, they just cannot be listed.
  diffBaselineTooOld:
    'The published version is too old to compare against, so this draft’s changes cannot be listed.',
  // The genuinely empty diff: the marker is stamped but the snapshots
  // match. Here "nothing different" is the true statement.
  diffEmpty:
    'This draft matches the published version — there is nothing different to list.',
  // D8: defensive only (migration 0004 plus template_clone_service publish
  // v1 in the same transaction), and still never "no changes".
  diffInitialVersion: 'Nothing is published yet, so there is no version to compare with. Everything in this form is new.',
  diffLoadFailed:
    'The changes could not be read. Check your connection and try again.',
  diffLoading: 'Reading the changes…',
  diffPublishedStay:
    'Articles already published stay as they are until they are reopened, also where a question that is now required has no answer.',
  // D6: destructive rows only. The set behind it unions AI and system
  // proposals with human ones, so it can never say "answers".
  diffRecordedWork: 'Affects work already recorded',
  diffSaving: 'Saving your last change…',
  diffSheetDescription: 'Check what changes for reviewers, then publish.',
  diffSheetTitle: 'Changes to publish',
  diffTierAdditive: 'New items',
  // Both reorder variants land in this tier (template_diff.py:601,:649), and
  // reordering is not wording — so this cannot say "Wording only" without
  // misdescribing every reorder row grouped under it.
  diffTierCosmetic: 'Wording and order',
  diffTierDestructive: 'Removes or replaces',
  diffTierSemantic: 'Changes meaning',
  diffTriggerTooltip: 'See what you changed since the last version',
  // D3: an opaque value (a blob or an id) has nothing listable to print, so
  // the wire ships a STATE and the word is chosen here — the server no
  // longer sends English. `empty` is a present-but-empty container; an
  // attribute that was never set ships no state at all and prints nothing.
  diffValueEmpty: 'empty',
  diffValueSet: 'set',
  // --- B-9c2: Discard the unpublished draft (button + four-phase dialog) ---
  discardAckAction: 'Discard anyway',
  discardAckBody: 'Reviewers already answered these questions. If you discard, the options or the type they used go away, and their answers no longer fit the form:',
  discardAckTitle: 'Some recorded answers will be left behind',
  discardButton: 'Discard',
  // Constant accessible name (the tooltip carries the state). Deliberately
  // free of the word "publish" so it can never collide with the sibling
  // Publish button in a by-name lookup.
  discardButtonAria: 'Discard draft changes',
  discardConfirmAction: 'Discard changes',
  discardConfirmBodyOne: 'Undo {{n}} unpublished change and go back to v{{v}}.',
  discardConfirmBodyOther: 'Undo {{n}} unpublished changes and go back to v{{v}}.',
  // Fallback for the degenerate shapes (a marker stamped with a zero diff,
  // or a status without a version): true without inventing a number.
  discardConfirmBodyPlain:
    'Undo the unpublished changes and go back to the published version.',
  discardConfirmInstruction: 'The general AI instruction goes back to its published text too.',
  // D11: a wide-but-older baseline can rewrite columns the diff does not
  // count, so the pane states the SCOPE and never promises an inventory.
  discardConfirmScope:
    'Everything edited since the last publish returns to how it was then. This cannot be undone.',
  discardConfirmTitle: 'Discard the unpublished changes?',
  // D5 fifth outcome: an unknown code, a non-409, or a dead connection. Not
  // a policy refusal, so it must not read like one.
  discardFailedGeneric:
    'The changes could not be discarded. Check your connection and try again.',
  discardKeptKindField: 'Question',
  discardKeptKindSection: 'Section',
  discardKeptReasonHasRecordedData: 'reviewers already recorded answers for it',
  discardKeptReasonNameTakenByKeptNode:
    'another item that had to stay is using its name',
  // D9 runtime fallback — t() returns '' for a missing key, which would
  // render a labelled row with no explanation at all.
  discardKeptReasonOther: 'this item could not be restored',
  discardKeptReasonRelatedToKeptNode: 'it belongs to an item that had to stay',
  discardRefusedCardinality: 'The published version allows one entry in a section that now has several in at least one article. Going back would leave those articles impossible to complete.',
  discardRefusedNarrowBaseline: 'The published version was saved in an older format. Going back would delete AI instructions and option settings of the form.',
  discardRefusedRaced: 'Someone worked on an article while you were discarding. Nothing was changed. Try again.',
  discardRefusedTitle: 'These changes cannot be discarded',
  discardResultStillDraft: 'Everything else went back to the published version, but these items had to stay, so the form still has unpublished changes. Publish when you are ready.',
  discardResultTitle: 'Some items could not be undone',
  discardSuccessToast: 'Unpublished changes discarded',
  discardTooltipAction:
    'Undo the draft changes and go back to the last version you released',
  discardTooltipBaselineTooOld: 'The published version is too old to restore from',
  discardTooltipNeverPublished:
    'Nothing has been published yet, so there is no version to go back to',
  discardTooltipNothing: 'Nothing to discard — there are no draft changes',
  // B-9a: shown only for a POSITIVE server-computed count; 0 and null both
  // fall back to extraction.configUnpublishedChanges (D9).
  draftChangeCountOne: 'Draft · {{n}} change',
  draftChangeCountOther: 'Draft · {{n}} changes',
  dragCancelled: 'Move cancelled — {{field}} stays where it was',
  dragHandleHint: 'Drag to reorder',
  dragLockedFiltering: 'Clear search to reorder',
  dragLockedPending: 'Wait until the new question is saved',
  dragPickedUp: 'Picked up {{field}}',
  entryLabelHint: 'What you call one entry, for example model, arm or validation.',
  entryLabelLabel: 'Name of one entry',
  entryLabelMax50: 'Use 50 characters or fewer',
  entryLabelRequired: 'Write what one entry is called, for example model',
  errors_cardinalityInUse: 'This section already has several entries in at least one article. Remove the extra entries first.',
  errors_deleteSectionInUse: 'This section cannot be deleted: answers or AI suggestions for its questions are already recorded.',
  errors_draftHeld: '{{who}} is editing this form. To change it, choose “Take over” at the top first.',
  draftHolderUnknown: 'Another manager',
  errors_duplicateEntityKey: 'Another question already tells the entries of this section apart. Change that in the details of the section.',
  errors_duplicateFieldName: 'Another question of this section has this technical name.',
  errors_moveField: 'The question was not moved',
  errors_restoreField: 'The question could not be brought back',
  errors_restoreSection: 'Could not restore the section — some of it may be missing',
  // B-9b0 D4: the publish refusal, composed here from the server's CODE and
  // its section labels — never its prose. The nameless variant is the
  // degenerate payload (labels missing or malformed): still a policy
  // refusal, so it must not read like a server fault.
  errors_publishBlockedOne:
    'Cannot publish: the section {{sections}} is set to appear once per entry, but an entry still holds several. Remove the extra entries first.',
  errors_publishBlockedOther:
    'Cannot publish: the sections {{sections}} are set to appear once per entry, but an entry still holds several. Remove the extra entries first.',
  errors_publishBlockedPlain:
    'Cannot publish: a section is set to appear once per entry, but an entry still holds several. Remove the extra entries first.',
  // B-9b2b: the two contract refusals. Drift is recoverable and says so —
  // the sheet has already reloaded by the time this is read, and every
  // acknowledgement was cleared, so the ask is to look again rather than to
  // retry. The missing-ack sentence is a fallback: the button is disabled
  // until every destructive row is ticked, so reaching it means the sheet
  // and the server disagreed.
  // B-9b2b: the acknowledgement gate. The row sentence is interpolated so
  // the checkbox has a real accessible name — a bare "confirm" checkbox
  // beside a list of changes tells a screen-reader user nothing.
  diffAckRowAria: 'Confirm this change: {{change}}',
  publishAckPending:
    '{{n}} changes still need confirming before you can publish.',
  publishAckPendingOne: '1 change still needs confirming before you can publish.',
  publishNoteLabel: 'Note (optional)',
  publishNotePlaceholder: 'Why are you publishing these changes?',
  publishNoteNotRecorded:
    'Nothing had changed, so no new version was created and your note was not saved.',
  errors_publishDrifted:
    'These changes moved while you were reviewing them. The list has been reloaded — check it and confirm again.',
  errors_publishNoAnswer:
    'No answer came back. The form may have been published: look at its version before you publish again.',
  errors_publishMissingAck: 'Not published: first confirm every change that affects work already recorded.',
  errors_publishNoOptions:
    'Not published: these choice questions have no options: {{fields}}. Add their options, or change their type.',
  errors_reorderFields: 'The order was not saved',
  // B-9e History. The timeline shows absolute timestamps on purpose:
  // versions are read against each other, so "3 days ago" is useless.
  historySheetTitle: 'Version history',
  historySheetDescription: 'Every published version of this form, newest first.',
  historyVersionLabel: 'Version {{n}}',
  historyActiveBadge: 'Current',
  historyPublishedBy: 'Published by {{who}} on {{when}}',
  historyUnknownAuthor: 'an unknown user',
  historyPinnedRunsOne: '{{n}} extraction still uses this version',
  historyPinnedRunsOther: '{{n}} extractions still use this version',
  historyLoading: 'Reading the history…',
  historyLoadFailed: 'The version history could not be loaded. Try again.',
  historyEmpty: 'This form is not published yet.',
  // B-9f — the advisory editor lock. "held by" never names a raw id: an
  // unattributed draft (pre-0053, or a raw PostgREST write) reads as a
  // plain draft with no owner and offers no takeover, because there is
  // nobody to take it from.
  // Researcher MCP (spec §6.2): an MCP agent applied a write inside the open
  // draft. The token name is the one its owner chose in Settings.
  draftAgentEdits: 'includes edits via AI agent',
  draftAgentEditsBy: 'includes edits via AI agent · {{token}}',
  draftHeldBy: 'Being edited by {{who}}',
  draftTakeOver: 'Take over',
  draftTakeOverTooltip:
    'Continue editing this draft yourself. Nothing is lost — there is only one draft, and their changes are already in it.',
  draftTakeOverSuccess: 'You are now editing this draft.',
  draftTakeOverFrom: 'You took over the draft from {{who}}.',
  errors_takeOverDraft: 'Could not take over the draft',
  historyTriggerTooltip: 'See every published version',
  historyRestoreAction: 'Restore',
  historyRestoreTooltip:
    'Bring this version back as an unpublished draft — nothing is overwritten until you publish',
  historyRestoreSuccess:
    'Version {{n}} is staged as a draft. Review it and publish when ready.',
  historyRestoreNoop:
    'Version {{n}} is the same as the form now, so nothing changed.',
  historyRestoreKept:
    '{{n}} items could not be brought back because they hold recorded answers.',
  historyRestoreKeptOne: '1 item could not be brought back because it holds recorded answers.',
  errors_restoreVersion: 'Could not restore that version',
  inspectorSavesAsYouGo: 'Changes save as you go. Reviewers see them after you publish.',
  inspectorTechnicalName: 'Technical name',
  inspectorTechnicalNameHint:
    'Used in exported files. prumo makes it from the question; change it only if your analysis needs another one.',
  inspectorGroupKindLine: 'Repeats: reviewers add one entry per {{noun}}',
  inspectorInsideGroup: 'Inside {{group}}',
  inspectorPlacementLabel: 'Where it is',
  inspectorRepeatsLabel: 'Repeats',
  // 0059: which field identifies one entry of a repeating section, so an
  // AI re-run recognizes an entry it already extracted instead of adding
  // a second one for the same thing.
  inspectorEntryKeyLabel: 'Question that tells entries apart',
  inspectorEntryKeyNone: 'Not chosen: the AI cannot read this section twice',
  inspectorEntryKeyHint: 'Each entry has its own answer to this question, for example the name of the model. With it, a second AI reading updates the entries and does not add them again.',
  // The section description is the section's AI instruction (the field
  // pane's "for reviewers / never sent to the AI" split does not apply:
  // the run form never renders a section description).
  inspectorSectionDescriptionLabel: 'Instruction for the AI',
  menuMoveDown: 'Move down',
  menuMoveToSection: 'Move to section…',
  menuMoveUp: 'Move up',
  moveAnnouncement: 'Moved {{field}} to {{section}}, position {{position}} of {{count}}',
  moveDialogEmpty: 'No section matches',
  moveDialogHeading: 'Sections',
  moveDialogPlaceholder: 'Move {{field}} to…',
  moveDialogTitle: 'Move the question to a section',
  newPerGroupSection: 'New section for each {{noun}}',
  noSectionsBody: 'Add a section for your first questions, or start from a ready-made form.',
  onlyNumbersChip: 'Number questions only',
  onlyNumbersNone: 'This form has no number questions. Change the type of answer of a question to “Number”, or add one.',
  onlyNumbersShowAll: 'Show all questions',
  optionsCount: 'Options ({{n}})',
  optionsNeeded: 'Add the options reviewers can choose from.',
  optionLabelEdit: 'Edit option label',
  optionLabelEditNamed: 'Edit option label: {{label}}',
  perGroupDialogDesc: 'Reviewers fill it in once for each {{noun}}. It is inside {{group}}.',
  // Capitalized inspector variants — the extraction-namespace meta keys
  // ('repeats per article') are lowercase inline-meta styling.
  questionNotAdded: '“{{field}}” was not added. {{reason}}',
  repeatsOncePerArticle: 'One per article',
  repeatsPerArticle: 'Repeats per article',
  // B-9c2 T3 (D8): the editor's THIRD render branch. A failed structure
  // read must never be dressed up as "this template has no sections".
  // Reserved for a read that returned NOTHING — with rows cached the copy
  // below is the honest one (the sections ARE shown, just not refreshed).
  sectionDescriptionHint: 'The AI gets it each time it reads for this section. If the section repeats, say here how to recognize one entry. Reviewers do not see it.',
  sectionsLoadFailedBody: 'The form could not be loaded, so its sections are not shown. Check your connection and try again.',
  sectionsLoadFailedTitle: 'Couldn’t load the sections',
  // The non-blocking counterpart: the refresh failed but the structure is
  // still cached, so the tab keeps working and only says it may be behind.
  sectionsRefreshFailedBody:
    'The sections could not be refreshed, so they may not include your latest changes. Check your connection and try again.',
  shortcutMoveDown: '⌘⇧↓',
  shortcutMoveToSection: '⌘⇧M',
  shortcutMoveUp: '⌘⇧↑',
  // Also the toolbar's Undo button — one key per string; the pair share
  // one slot, so they must read identically.
  undoAction: 'Undo',
  historyRedo: 'Redo',
  historyUndoEmpty: 'Nothing to undo',
  historyRedoEmpty: 'Nothing to redo',
  undoDeleteSectionToast: 'Deleted {{section}}',
  undoDeleteToast: 'Deleted {{field}}',
  undoEditToast: 'Changed {{field}}',
  undoFieldMissing: 'This question is no longer in the form, so there is nothing to undo',
  typePillNoOptions: 'No options',
  undoMoveToast: 'Moved {{field}}',
  unitDefaultBadge: 'Filled in',
  unitsCount: 'Units ({{n}})',
  unitsFirstIsDefault: 'The first is filled in',

  // Switch-template dialog (moved from extraction.ts, which sits at its
  // file-size ratchet ceiling; the dialog now reads ONE namespace).
  importTitle: 'Choose a form',
  importDesc: 'Start from a ready-made form, use a file, or go back to a form this project already has.',
  importLoadingTemplates: 'Loading forms…',
  importNoTemplates: 'There are no ready-made forms at the moment.',
  importSections: 'sections',
  importTemplateSelected: 'You chose:',
  importTemplateSelectedDetail: 'Its sections and questions are copied to your project. You can change them.',
  importImporting: 'Importing…',
  importImportButton: 'Use this form',
  importErrorSelect: 'Choose a form first',
  importErrorImport: 'The form was not added',
  importSuccess: 'The form is added',
  // Portable import/export (spec 2026-08-23).
  projectTemplatesHeading: "This project's forms",
  projectTemplatesEmpty: 'No forms yet.',
  projectTemplateActive: 'Active',
  projectTemplateCreated: 'Added {{date}}',
  projectTemplateSwitch: 'Switch to',
  projectTemplateSwitchTooltip: 'Use this form in the project',
  projectTemplateDelete: 'Delete form',
  projectTemplateDeleteTitle: 'Delete "{{name}}"?',
  projectTemplateDeleteBody: 'Its sections and questions are deleted. This cannot be undone.',
  projectTemplateDeleted: 'Form deleted',
  importTabCatalogue: 'Ready-made forms',
  importTabFile: 'File',
  importTabProject: 'This project',
  importFromFileHeading: 'Add from a file',
  importFromFileHint: 'A .prumo-template.json file exported from prumo, or one you wrote with an AI assistant.',

  // Authoring guidance (spec 2026-08-27, slice A). ONE source of the format
  // rules: the "How to build this file" accordion renders this array and
  // lib/templateImport/aiPrompt.ts embeds it, so the two cannot drift apart.
  // A backend test (test_template_portable_example_drift.py) asserts every
  // field type and every cap below still matches template_portable.py.
  importGuidanceTitle: 'How to build this file',
  importGuidanceRules: [
    'The file is one JSON object with prumo_template: 1, kind: "extraction", a name, and a non-empty sections array.',
    'Field types are text, number, date, select, multiselect and boolean. There is no textarea.',
    'Spell the field keys type and required. The longer field_type and is_required spellings are rejected.',
    'A section with group: true repeats. Only a top-level section may be a group, and a file may contain at most one.',
    'Sections nest only inside a group. entry_label (what one entry is called) is allowed on any section that repeats — a group, or repeats: true.',
    'Limits: 100 sections per level, 200 fields per section, 2000 fields in total.',
  ],
  importPromptIntro:
    'Produce a prumo extraction template as a single JSON document that follows these rules:',
  importPromptExampleLabel: 'A valid example:',
  importPromptOutputOnly: 'Output only the JSON document, with no commentary and no code fence.',
  importCopyPrompt: 'Copy AI prompt',
  importCopyPromptDone: 'Prompt copied. Paste it into your AI assistant.',
  importDownloadExample: 'Download example',
  importExampleFilename: 'example.prumo-template.json',
  importFromFileTrust: 'Only use files you trust: a file can carry instructions for the AI.',
  importFileChoose: 'Choose file',
  importFileNone: 'No file selected',
  importFileSubmit: 'Import file',
  importFileNotJson: 'This is not a valid JSON file.',
  importFileErrorsHeading: 'The file was rejected:',
  importFileMoreIssues: '+{{n}} more',
  importFileTooLarge: 'This file is larger than 2 MB.',
  projectTemplatesRefreshFailed: 'Could not refresh the list',
  importFields: 'questions',
  exportTemplateTooltip: 'Download this form as a file',
  exportDraftTitle: 'Export unpublished changes?',
  exportDraftBody: 'This file includes unpublished changes.',
  exportDraftConfirm: 'Export anyway',
  exportError: 'The form could not be downloaded',
} as const;
