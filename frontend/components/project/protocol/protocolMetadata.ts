/**
 * Typed helpers for PROSPERO 2025/2026 protocol metadata stored in
 * `projects.protocol_metadata`, plus Markdown export for pasting into
 * `crd.york.ac.uk/PROSPERO`.
 */
import type {components} from '@/types/api/schema';
import type {Json} from '@/integrations/supabase/types';
import type {ProjectAiContextRead} from '@/services/aiContextService';
import type {Project} from '@/types/project';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

export type ProtocolMetadata = components['schemas']['ProtocolMetadata'];
export type ReviewStage = components['schemas']['ReviewStage'];
export type ReviewStageState = NonNullable<ReviewStage['pilot']>;
export type ReviewStatusValue = NonNullable<ProtocolMetadata['review_status']>;

const DEFAULT_STAGE: Required<ReviewStage> = {
    pilot: 'not_started',
    searching: 'not_started',
    screening: 'not_started',
    extraction: 'not_started',
    rob: 'not_started',
    synthesis: 'not_started',
};

const EMPTY_METADATA: Required<ProtocolMetadata> = {
    original_language_title: '',
    review_question: '',
    is_living_review: false,
    check_similar: '',
    additional_outcomes: '',
    study_date_restrictions: '',
    databases: [],
    search_date_from: '',
    search_date_to: '',
    language_restrictions: '',
    other_id_methods: '',
    unpublished_studies: '',
    published_search_url: '',
    screening_plan: '',
    data_extraction_plan: '',
    rob_plan: '',
    data_synthesis_strategy: '',
    subgroups: '',
    reporting_bias: '',
    certainty: '',
    start_date: '',
    completion_date: '',
    review_stage: DEFAULT_STAGE,
    review_status: '',
    publication_plans: '',
    named_contact: '',
    named_contact_email: '',
    organisational_affiliation: '',
    funding: '',
    conflicts_of_interest: '',
    country: '',
    registration_id: '',
    published_protocol_url: '',
    other_registration_details: '',
    same_author_existing_review: '',
    additional_info: '',
};

export function ensureProtocolMetadata(raw: Json | undefined | null): Required<ProtocolMetadata> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return {...EMPTY_METADATA, review_stage: {...DEFAULT_STAGE}};
    }
    const obj = raw as Record<string, unknown>;
    const rawStage = obj.review_stage;
    const stage: Required<ReviewStage> =
        rawStage && typeof rawStage === 'object' && !Array.isArray(rawStage)
            ? {...DEFAULT_STAGE, ...(rawStage as Partial<ReviewStage>)}
            : {...DEFAULT_STAGE};
    return {
        ...EMPTY_METADATA,
        ...(obj as Partial<ProtocolMetadata>),
        databases: Array.isArray(obj.databases) ? (obj.databases as string[]) : [],
        review_stage: stage,
    };
}

export function ensureStringArray(raw: unknown): string[] {
    if (Array.isArray(raw) && raw.every((x) => typeof x === 'string')) return raw as string[];
    return [];
}

const STAGE_LABELS: Record<ReviewStageState, string> = {
    not_started: 'Not started',
    started: 'Started',
    completed: 'Completed',
};

const STATUS_LABELS: Record<string, string> = {
    ongoing: 'Ongoing',
    completed_not_published: 'Completed, not published',
    completed_published: 'Completed and published',
    completed_published_being_updated: 'Completed, published, being updated',
    discontinued: 'Discontinued',
};

const line = (label: string, value: string | undefined | null): string => {
    const trimmed = (value ?? '').trim();
    return `**${label}:** ${trimmed || '_Not specified_'}`;
};

const block = (label: string, value: string | undefined | null): string => {
    const trimmed = (value ?? '').trim();
    return trimmed ? `### ${label}\n\n${trimmed}` : `### ${label}\n\n_Not specified_`;
};

const SLOT_ORDER = [
    'population',
    'index_models',
    'comparator_models',
    'outcomes',
    'timing',
    'setting_and_intended_use',
] as const;

/** Render the project's protocol into PROSPERO 2025/2026-ordered Markdown. */
export function formatProsperoMarkdown(
    project: Project,
    aiContext: ProjectAiContextRead | undefined,
): string {
    const meta = ensureProtocolMetadata(project.protocol_metadata);
    const keywords = ensureStringArray(project.review_keywords);
    const reviewTypeKey = (project.review_type || 'interventional') as ReviewType;
    const reviewTypeLabel = REVIEW_TYPES[reviewTypeKey]?.label ?? reviewTypeKey;
    const stage = {...DEFAULT_STAGE, ...meta.review_stage};

    const picotsLines: string[] = [];
    if (aiContext) {
        const slots = aiContext.picots as unknown as Record<
            string,
            {description?: string; inclusion?: string[]; exclusion?: string[]}
        >;
        for (const key of SLOT_ORDER) {
            const slot = slots[key];
            const label = aiContext.labels?.[key] ?? key;
            const desc = slot?.description?.trim() ?? '';
            const inc = slot?.inclusion ?? [];
            const exc = slot?.exclusion ?? [];
            picotsLines.push(`#### ${label}`);
            picotsLines.push(desc || '_Not specified_');
            if (inc.length > 0) picotsLines.push(`- **Include:** ${inc.join('; ')}`);
            if (exc.length > 0) picotsLines.push(`- **Exclude:** ${exc.join('; ')}`);
            picotsLines.push('');
        }
    } else {
        picotsLines.push('_Review question not loaded._', '');
    }

    const eligInc = aiContext?.eligibility_criteria?.inclusion ?? [];
    const eligExc = aiContext?.eligibility_criteria?.exclusion ?? [];
    const eligNotes = aiContext?.eligibility_criteria?.notes ?? '';
    const designs = aiContext?.study_design?.types ?? [];
    const designNotes = aiContext?.study_design?.notes ?? '';

    const sections = [
        `# ${project.review_title?.trim() || project.name}`,
        '',
        '> Formatted for PROSPERO 2025/2026 (`https://www.crd.york.ac.uk/PROSPERO/`).',
        '',
        '## 1. Overview / Background',
        line('Review title', project.review_title || project.name),
        line('Original language title', meta.original_language_title),
        line('Type of review', reviewTypeLabel),
        line('Living systematic review', meta.is_living_review ? 'Yes' : 'No'),
        line('Condition studied', project.condition_studied),
        '',
        block('Review question', meta.review_question),
        '',
        block('Rationale', project.review_rationale),
        '',
        block('Context and setting', project.review_context),
        '',
        block('Check for similar reviews', meta.check_similar),
        '',
        '## 2. Review Question & Eligibility',
        ...picotsLines,
        '### Cross-cutting eligibility criteria',
        line('Include', eligInc.join('; ')),
        line('Exclude', eligExc.join('; ')),
        ...(eligNotes.trim() ? [line('Notes', eligNotes)] : []),
        '',
        '### Types of study to be included',
        line('Study designs', designs.join('; ')),
        ...(designNotes.trim() ? [line('Notes', designNotes)] : []),
        '',
        block('Study date restrictions', meta.study_date_restrictions),
        '',
        block('Additional outcomes', meta.additional_outcomes),
        '',
        '## 3. Searches',
        line('Databases searched', meta.databases.join(', ')),
        line('Search start date', meta.search_date_from),
        line('Search end date', meta.search_date_to),
        line('Language restrictions', meta.language_restrictions),
        line('Keywords', keywords.join(', ')),
        line('Link to published search strategy', meta.published_search_url),
        '',
        block('Search strategy', project.search_strategy),
        '',
        block('Other study identification methods', meta.other_id_methods),
        '',
        block('Unpublished studies', meta.unpublished_studies),
        '',
        '## 4. Methods',
        block('Study selection (screening)', meta.screening_plan),
        '',
        block('Data extraction', meta.data_extraction_plan),
        '',
        block('Risk of bias (quality) assessment', meta.rob_plan),
        '',
        block('Strategy for data synthesis', meta.data_synthesis_strategy),
        '',
        block('Analysis of subgroups or subsets', meta.subgroups),
        '',
        block('Risk of bias due to missing results', meta.reporting_bias),
        '',
        block('Certainty of evidence', meta.certainty),
        '',
        '## 5. Timeline & Stage',
        line('Anticipated or actual start date', meta.start_date),
        line('Anticipated completion date', meta.completion_date),
        line('Review status', meta.review_status ? STATUS_LABELS[meta.review_status] ?? meta.review_status : ''),
        '',
        '| Stage | Status |',
        '| --- | --- |',
        `| Pilot work | ${STAGE_LABELS[stage.pilot]} |`,
        `| Formal searching | ${STAGE_LABELS[stage.searching]} |`,
        `| Screening | ${STAGE_LABELS[stage.screening]} |`,
        `| Data extraction | ${STAGE_LABELS[stage.extraction]} |`,
        `| Risk of bias / quality assessment | ${STAGE_LABELS[stage.rob]} |`,
        `| Data synthesis | ${STAGE_LABELS[stage.synthesis]} |`,
        '',
        block('Publication and dissemination plans', meta.publication_plans),
        '',
        '## 6. Team, Funding & Admin',
        line('Named contact (guarantor)', meta.named_contact),
        line('Named contact email', meta.named_contact_email),
        line('Organisational affiliation', meta.organisational_affiliation),
        line('Country', meta.country),
        line('PROSPERO / OSF registration ID', meta.registration_id),
        line('Link to published protocol', meta.published_protocol_url),
        '',
        block('Funding sources / sponsors', meta.funding),
        '',
        block('Conflicts of interest', meta.conflicts_of_interest),
        '',
        block('Other registration details', meta.other_registration_details),
        '',
        block('Existing review of same topic by same authors', meta.same_author_existing_review),
        '',
        block('Additional information', meta.additional_info),
    ];

    return sections.join('\n') + '\n';
}

export function protocolFilename(project: Project): string {
    const raw = (project.name || 'protocol').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return `${raw || 'protocol'}-prospero-protocol.md`;
}
