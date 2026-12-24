import type {ProjectOverviewRead} from '@/services/projectOverviewService';

type Phase = NonNullable<ProjectOverviewRead['screening']['title_abstract']>;

export function phaseFixture(over: Partial<Phase> = {}): Phase {
  return {
    team: {enrolled: 9, decided: 5},
    personal: {to_screen: 2, conflicts_for_you: null},
    ...over,
  };
}

/** A configured project seen by a manager who reviews and arbitrates; override per test. */
export function overviewFixture(over: Partial<ProjectOverviewRead> = {}): ProjectOverviewRead {
  return {
    can_manage: true,
    can_review: true,
    can_arbitrate: true,
    protocol: {inclusion_criteria: 2, exclusion_reasons: 2, needed_missing: 3, needed_total: 16, to_register: 7},
    references: {total: 40, removed_duplicates: 4},
    screening: {
      configured: true,
      not_enrolled: 0,
      title_abstract: phaseFixture({personal: {to_screen: 2, conflicts_for_you: 0}}),
    },
    full_text: {
      enabled: true,
      awaiting_send: 0,
      missing_pdfs: 0,
      progress: phaseFixture({team: {enrolled: 7, decided: 3}, personal: {to_screen: 3, conflicts_for_you: 0}}),
    },
    extraction: {active_templates: 1, in_scope: 12, published: 4},
    quality: {active_templates: 0, in_scope: 12, published: 0},
    next_action: {
      label_key: 'screen_title_abstract',
      href: '?tab=screening&screeningTab=title_abstract&status=to_screen',
    },
    ...over,
  };
}
