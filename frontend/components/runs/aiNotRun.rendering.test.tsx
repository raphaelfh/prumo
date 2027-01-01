/** "AI was not run on this question": told from the run view, on both screens (ADR-0018). */
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { QASectionAccordion } from '@/components/assessment/QASectionAccordion';
import { ExtractionReviewRow } from '@/components/extraction/review/ExtractionReviewRow';
import type { ReviewWorkspace } from '@/components/extraction/review/ExtractionReviewTable';
import { TooltipProvider } from '@/components/ui/tooltip';
import { extraction } from '@/lib/copy/extraction';
import { section, textField } from '@/test/helpers/runScreenFixtures';

vi.mock('@/hooks/extraction/useSectionExtraction', async () => {
  const { idleSectionJob } = await import('@/stores/sectionExtractionJobs');
  return { useSectionExtraction: () => ({ extractSection: vi.fn(), getSectionState: () => idleSectionJob, loading: false, error: null }) };
});

const proposal = (field: string, source = 'ai') => ({
  id: `p-${field}`, run_id: 'run', instance_id: 'i', field_id: field, source, source_user_id: null,
  proposed_value: { value: null }, confidence_score: null, rationale: null, created_at: '2026-08-01T00:00:00Z',
}) as unknown as ReviewWorkspace['proposals'][number];

const field = textField('a', 'Country');
const review = (proposals: ReviewWorkspace['proposals']) => ({
  proposals, navigation: { open: null, focused: false, current: null, activate: vi.fn(), toggleDisclosure: vi.fn() }, setActiveProposal: vi.fn(),
  decisions: { saving: false, conflicted: false, pendingDecision: null, acceptedProposalIdFor: () => null, isAccepted: () => false },
}) as unknown as ReviewWorkspace;

const SCREENS = {
  extraction: (proposals: ReviewWorkspace['proposals']) => (
    <table><tbody>
      <ExtractionReviewRow stacked={false} instanceId="i" fields={[field] as never} field={field as never} values={{}} onValueChange={vi.fn()} review={review(proposals)} />
    </tbody></table>
  ),
  quality: (proposals: ReviewWorkspace['proposals']) => (
    <QASectionAccordion domain={{ entityType: section({ id: 's' }), fields: [field] } as never} instanceId="i" values={{}} onValueChange={vi.fn()}
      projectId="p" articleId="article" templateId="t" runId="run" canRunAI={false} defaultOpen proposals={proposals} />
  ),
};

describe.each(['extraction', 'quality'] as const)('%s: a question without a suggestion on the page', screenKind => {
  // No suggestion is passed in any case: they load on their own, and may fail to.
  it.each([
    ['the AI answered other questions only', [proposal('b')], true],
    ['the AI did answer it, and the suggestions are not here (yet)', [proposal('a'), proposal('b')], false],
    ['no AI ran: a person answered', [proposal('b', 'human')], false],
  ])('%s', (_case, proposals, told) => {
    render(<TooltipProvider>{SCREENS[screenKind](proposals)}</TooltipProvider>);
    expect(screen.getAllByText('Country').length).toBeGreaterThan(0);
    expect(screen.queryAllByText(extraction.aiNotRun)).toHaveLength(told ? 1 : 0);
  });
});
