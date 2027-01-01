import { render as rtlRender, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { TooltipProvider } from '@/components/ui/tooltip';

vi.mock('@/lib/copy', () => ({ t: (_ns: string, key: string) => key }));

import { FieldInput } from './FieldInput';
import { RefusedAnswersProvider } from '@/components/runs/RefusedAnswer';
import { RunEditabilityProvider } from '@/components/runs/RunEditabilityContext';
import type { ExtractionField } from '@/types/extraction';
import type { AISuggestion } from '@/types/ai-extraction';

function makeField(over: Partial<ExtractionField>): ExtractionField {
  return {
    id: 'f1', entity_type_id: 'et', name: 'x', label: 'X', description: null,
    field_type: 'text', is_required: false, validation_schema: null, allowed_values: null,
    unit: null, allowed_units: null, llm_description: null, sort_order: 0, created_at: '',
    ...over,
  } as ExtractionField;
}

const PENDING_SUGGESTION = {
  id: 'p1',
  status: 'pending',
  value: 'suggested',
  confidence: 0.9,
} as unknown as AISuggestion;

function renderReadOnly(ui: React.ReactElement) {
  return rtlRender(
    <TooltipProvider>
      <RunEditabilityProvider stage="finalized">{ui}</RunEditabilityProvider>
    </TooltipProvider>,
  );
}

describe('FieldInput under a read-only run', () => {
  it('reads a long answer whole, with its line breaks, and not in a box', () => {
    renderReadOnly(
      <FieldInput field={makeField({})} instanceId="i1" value={'First line\nSecond line'} onChange={vi.fn()} projectId="p1" />,
    );
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'X' }).textContent).toBe('First line\nSecond line');
    expect(screen.getByRole('group', { name: 'X' })).toHaveClass('whitespace-pre-wrap');
  });

  it.each([
    ['a choice by its words', { field_type: 'select', allowed_values: [{ value: 'rct', label: 'Trial' }] }, 'rct', 'Trial'],
    ['a number with its unit', { field_type: 'number', allowed_units: ['mg', 'g'] }, { value: 5, unit: 'g' }, '5 g'],
    ['a number in the one unit of its question', { field_type: 'number', unit: 'days' }, '30', '30 days'],
    ['yes or no', { field_type: 'boolean' }, false, 'no'],
    ['that there is no answer', {}, '', 'fieldNotAnswered'],
  ])('reads %s', (_what, over, value, text) => {
    renderReadOnly(
      <FieldInput field={makeField(over as Partial<ExtractionField>)} instanceId="i1" value={value} onChange={vi.fn()} projectId="p1" />,
    );
    expect(screen.getByRole('group', { name: 'X' })).toHaveTextContent(text);
  });

  it('beside the stored answer, a refused one reads as not saved', () => {
    renderReadOnly(
      <RefusedAnswersProvider value={{ i1_f1: 'typed' }}>
        <FieldInput field={makeField({})} instanceId="i1" value="stored" onChange={vi.fn()} projectId="p1" />
        <FieldInput field={makeField({ id: 'f2', label: 'Y' })} instanceId="i1" value="other" onChange={vi.fn()} projectId="p1" />
      </RefusedAnswersProvider>,
    );
    expect(screen.getByRole('group', { name: 'X' })).toHaveTextContent('stored');
    expect(screen.getAllByText('answerRefused')).toHaveLength(1);
  });

  it('offers no disposition to press', () => {
    renderReadOnly(
      <FieldInput field={makeField({})} instanceId="i1" value="" onChange={vi.fn()} projectId="p1" />,
    );
    expect(screen.queryByText('dispositionNoInformation')).not.toBeInTheDocument();
  });

  it('says a published marker in words, with nothing to press', () => {
    renderReadOnly(
      <FieldInput
        field={makeField({})}
        instanceId="i1"
        value={{ value: null, absent_reason: 'no_information' }}
        onChange={vi.fn()}
        projectId="p1"
      />,
    );
    expect(screen.getByText('dispositionNoInformation')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('hides the pending-suggestion strip', () => {
    // Content-based assertion (the strip has no testid — a testid query
    // would pass vacuously). The positive control below proves this
    // assertion actually detects the strip.
    renderReadOnly(
      <FieldInput
        field={makeField({})} instanceId="i1" value="" onChange={vi.fn()} projectId="p1"
        aiSuggestion={PENDING_SUGGESTION} onAcceptAI={vi.fn()} onRejectAI={vi.fn()}
      />,
    );
    expect(screen.queryByText('suggested')).not.toBeInTheDocument();
  });

  it('positive control: the strip DOES render without a provider', () => {
    rtlRender(
      <TooltipProvider>
        <FieldInput
          field={makeField({})} instanceId="i1" value="" onChange={vi.fn()} projectId="p1"
          aiSuggestion={PENDING_SUGGESTION} onAcceptAI={vi.fn()} onRejectAI={vi.fn()}
        />
      </TooltipProvider>,
    );
    expect(screen.getByText('suggested')).toBeInTheDocument();
  });

  it('stays editable without a provider (default)', () => {
    rtlRender(
      <TooltipProvider>
        <FieldInput field={makeField({})} instanceId="i1" value="v" onChange={vi.fn()} projectId="p1" />
      </TooltipProvider>,
    );
    expect(screen.getByRole('textbox')).toBeEnabled();
  });
});
