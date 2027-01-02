import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type Phase = NonNullable<ProjectOverviewRead['screening']['title_abstract']>;
type Action = NonNullable<ProjectOverviewRead['next_action']>;
type Part = 'protocol' | 'references' | 'extraction' | 'quality';

/** What a test sets: the keys it leaves out of a part keep the fixture's value. */
export type OverviewOver = Partial<Omit<ProjectOverviewRead, Part | 'next_action'>> & {
  [K in Part]?: Partial<ProjectOverviewRead[K]>;
} & {next_action?: (Omit<Action, 'outside'> & Partial<Pick<Action, 'outside'>>) | null};

export function phaseFixture({
  team,
  personal,
}: {team?: Partial<Phase['team']>; personal?: Partial<NonNullable<Phase['personal']>> | null} = {}): Phase {
  return {
    team: {enrolled: 9, decided: 5, decided_by_ai: 0, ...team},
    personal: personal === null ? null : {to_screen: 2, conflicts_for_you: 0, answered_by_you: 0, ...personal},
  };
}

const STAGE = {active_templates: 1, in_scope: 12, published: 4, external_in_scope: 0, external_published: 0, incomplete: 0};

/** A configured project seen by a manager who reviews and arbitrates; override per test. */
export function overviewFixture({protocol, references, extraction, quality, next_action: action, ...over}: OverviewOver = {}): ProjectOverviewRead {
  return {
    can_manage: true,
    can_review: true,
    can_arbitrate: true,
    protocol: {
      inclusion_criteria: 2,
      exclusion_reasons: 2,
      question_written: false,
      needed_missing: 3,
      needed_total: 16,
      to_register: 7,
      review_type: null,
      ...protocol,
    },
    references: {
      total: 44,
      identified: 44,
      removed_duplicates: 4,
      unique: 40,
      duplicate_groups: 0,
      checking_duplicates: false,
      ...references,
    },
    screening: {configured: true, title_abstract: phaseFixture()},
    full_text: {
      enabled: true,
      missing_pdfs: 0,
      progress: phaseFixture({team: {enrolled: 7, decided: 3}, personal: {to_screen: 3}}),
    },
    extraction: {...STAGE, ...extraction},
    quality: {...STAGE, active_templates: 0, published: 0, ...quality},
    quality_tool_fits: null,
    next_action:
      action === null
        ? null
        : {
            label_key: 'screen_title_abstract',
            href: '?tab=screening&screeningTab=title_abstract',
            count: 2,
            outside: false,
            ...action,
          },
    ...over,
  };
}
