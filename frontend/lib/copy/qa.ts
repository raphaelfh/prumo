/**
 * Copy namespace for the Quality Assessment area.
 *
 * Kept separate from `extraction` even though both share the
 * extraction-centric HITL stack — semantics on screen differ enough
 * (PROBAST/QUADAS-2 vocabulary, no "AI extraction" concept) that
 * mixing them in one namespace bloated reuse without clarity.
 */
export const qa = {
  // QualityAssessmentInterface (project landing)
  toolsErrorTitle: 'The quality tools could not be loaded',
  // Before a tool is chosen (ChooseQualityTool)
  noToolTitle: 'There is no tool yet',
  noToolOthers: 'The project manager has not chosen a tool yet.',
  chooseToolTitle: 'Choose a quality tool',
  chooseToolBody: 'Your team uses it to judge every article. You can add another tool later, in Configuration.',
  chooseToolNoneFits: 'None of these tools is made for your type of review. This step is optional: you can judge the articles outside prumo.',
  usualToolInterventional: 'The usual tools are RoB 2 for randomised trials and ROBINS-I for other studies of a treatment.',
  usualToolPrognostic: 'The usual tool is QUIPS.',
  usualToolQualitative: 'The usual tool is the JBI checklist for qualitative research.',
  usualToolScoping: 'Many scoping reviews have no quality step.',
  // What each tool is for; a tool made elsewhere shows its own description.
  toolForProbast: 'For studies of prediction models (2019).',
  toolForProbastAi: 'For studies of prediction models, also those made with AI (2025). It has more questions than PROBAST.',
  toolForQuadas2: 'For studies of how well a test finds a condition (2011).',
  toolFits: 'Fits your review type',
  useTool: 'Use this tool',
  useToolNamed: 'Use this tool: {{name}}',
  untitledArticle: 'Untitled article',
  tableOpenRowAria: 'Open assessment for {{title}}',

  // QASectionAccordion — the per-domain judgment card
  domainJudgmentCardTitle: 'Domain judgment',

  // Derived-default recommendation (PROBAST+AI v2): the backend computes a
  // suggested judgment from the signaling answers; the assessor records the
  // final value, and owes a rationale when it overrides that default. The
  // requirement is the SERVER's (`rationale_required` on the run view, the
  // same rule that refuses the finalize) — the screen renders it, and must
  // never decide it, or the two can disagree.
  derivedDefaultLabel: 'Suggested from the answers',
  derivedDefaultIncomplete: 'Incomplete',
  derivedDefaultIncompleteHint:
    'Not every signaling question has an answer yet, so there is no suggestion.',
  derivedDefaultApply: 'Apply',
  derivedExplainShow: 'From the signaling answers',
  derivedInputNotAnswered: 'Not answered',
  // The two ways an Evaluation D4 collapse group can contribute nothing. On
  // the wire they differ only by `state`, and they mean opposite things:
  // "Not reported" is a FINISHED assessment of a performance type the study
  // never claimed (the methodology rule: do not judge what the study did not do), while "In progress"
  // is work the reviewer still owes. Only the second is a gap, so only the
  // second is warning-toned — see DerivedDefaultChip's rowDisplay.
  derivedInputUnreported: 'Not reported',
  derivedInputInProgress: 'In progress',
  divergenceNeedsRationale:
    'This is not the judgment suggested from the answers. Write why below, then you can finalize.',
  outOfScopeBadge: 'Out of scope for this study type',
  // The wire's third input state (`state: "out-of-scope"`) OUTRANKS the other
  // two: a section the study type takes out of play is not unfinished work.
  // ONE string, shared by the derived chip and the overall banner, because the
  // defect it fixes was those two surfaces contradicting the badge above them.
  outOfScopeValue: 'Not applicable',
  outOfScopeHint:
    'Not applicable — this study type takes the contributing sections out of scope, so there is nothing to judge here.',

  // Computed overall judgments (worst-domain; never entered by a reviewer)
  overallBannerTitle: 'Overall judgments',
  overallBannerHint: 'Computed from the domain judgments (worst domain). Not editable.',
  overallIncomplete: '—',
  overallIncompleteHint: 'Incomplete — at least one domain has not been judged.',

  // "How is this calculated?" disclosure on the banner. A dash used to be
  // unexplained: with sixteen domain judgments across ten sections, a reviewer
  // could not tell which blank one was withholding the overall.
  overallExplainShow: 'How is this calculated?',
  overallExplainHide: 'Hide calculation',
  overallExplainRule:
    'Each overall takes the worst of the domain judgments that feed it: High beats Unclear, which beats Low. It is never entered by hand.',
  overallExplainIncomplete:
    'A dash means at least one contributing domain has not been judged yet — an unfinished assessment is never reported as low risk. Judge the domains marked “Not judged” below to complete it.',
  overallExplainNoInformation:
    '“Not reported” on a domain judgment counts as Unclear: on the Low / High / Unclear scale, “cannot determine from this article” is a judgment. Inside Evaluation D4 it means the study did not report that performance type, so it is left out instead — a study is not marked down for validation it never claimed to perform.',
  overallExplainInputNotJudged: 'Not judged',

  // Tabs
  tabAssessment: 'Assessment',
  tabDashboard: 'Dashboard',
  tabSummary: 'Summary',
  tabConfiguration: 'Configuration',

  // Summary tab (consensus judgments of the articles in scope)
  summaryLoading: 'Loading the quality summary',
  summaryError: 'Could not load the quality summary',
  summaryNoReports: 'No assessment is published yet. An article appears here once its assessment is published.',
  summaryArticle: 'Article',
  summaryTruncated:
    'The table and plot show only the first articles in scope; the in-scope total counts all of them. Export the assessment to get every article.',
  summaryTableLabel: 'Consensus judgments by article and domain',
  summaryDownloadSvg: 'Download SVG',
  plotTitle: 'Risk of bias traffic light plot',
  toneHigh: 'High',
  toneUnclear: 'Unclear',
  toneLow: 'Low',
  toneNone: 'Not judged',

  // Tab descriptions
  configurationDesc: 'Choose which quality-assessment tools the project runs',

  // Configuration tab
  configHeader: 'Quality-assessment tools',
  configCountFormat: '{{enabled}}/{{total}} enabled',
  configEmptyGlobals:
    'No quality tool is available here. Ask the person who runs this prumo server to add them.',
  configToggleEnable: 'Enable',
  configToggleDisable: 'Disable',

  // Manager review-visibility (per-kind blind toggle, shown in Configuration)
  managerVisibilitySectionTitle: 'Reviewer visibility',
  managerVisibilitySectionDesc:
    'Control whether managers see other reviewers’ assessments for this project.',

  // QualityAssessmentFullScreen — header, status, toasts
  badge: 'Quality Assessment',
  loadingTemplate: 'Loading template…',
  missingRouteParams: 'This address is not complete. Go back to the project and open the article from Quality assessment.',
  templateNotFound:
    'Quality-Assessment template {{templateId}} not found. The link may be stale — pick a template from the list and try again.',
  templateLoadError: 'Couldn’t load this project’s quality-assessment templates. Reload the page to try again.',
  reopenButton: 'Reopen for revision',
  reopenProgress: 'Reopening…',
  finalizationSuccess: 'Assessment finalized.',
  reopenSuccess: 'Assessment reopened for revision.',
  reopenError: 'Failed to reopen assessment',
  // Consensus -> Assessment on the SAME run (arbitrator-only, destructive):
  // ADR-0017, QA included since its 2026-09-10 amendment. The confirm labels
  // reuse the kind-neutral extraction keys.
  reopenAssessmentMenuItem: 'Reopen assessment',
  reopenAssessmentTitle: 'Reopen for assessment?',
  reopenAssessmentBodyDiscard:
    'This discards {{count}} resolved consensus decision(s), and any evidence attached to them, and returns the article to Assessment where reviewers can edit again. This cannot be undone.',
  reopenAssessmentBodyClean:
    'This returns the article to Assessment so reviewers can edit again. Nothing has been resolved yet, so nothing is discarded.',
  reopenAssessmentToast: 'Article reopened for assessment.',
  // Run-header staged transition (extraction-parity: Mark ready / Start
  // consensus / Approve & finalize — kind-neutral labels reuse the
  // extraction namespace keys, these carry the QA-specific wording).
  runHeaderFinishAssessment: 'Finish assessment',
  runHeaderAssessmentFinished: 'Assessment finished',
  approveReasonsOwed: 'Judgments changed by hand that still need a reason: {{count}}.',
  markReadySuccess: 'Assessment finished.',

  // Active template bar
  activeTemplateLabel: 'Active tool:',
};
