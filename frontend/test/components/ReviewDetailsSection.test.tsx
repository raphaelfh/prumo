/** Review details as two titled groups of label/value rows (mounted under Protocol). */
import {render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';
import {t} from '@/lib/copy';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';
import {ReviewDetailsSection} from '@/components/project/settings/ReviewDetailsSection';

function renderDetails(review_type: ReviewType = 'interventional', disabled = false) {
  return render(
    <ReviewDetailsSection
      project={{
        review_title: '',
        condition_studied: '',
        review_rationale: '',
        search_strategy: '',
        review_context: '',
        review_type,
        review_keywords: ['diabetes'],
      }}
      onChange={vi.fn()}
      disabled={disabled}
    />,
  );
}

const aboutLabel = (label: string) => t('common', 'fieldHintAria').replace('{{label}}', label);

describe('ReviewDetailsSection', () => {
  it('renders exactly the two group titles as <h2>', () => {
    renderDetails();
    expect(screen.getAllByRole('heading').map((h) => [h.tagName, h.textContent])).toEqual([
      ['H2', t('project', 'reviewCardGeneralTitle')],
      ['H2', t('project', 'reviewCardSearchTitle')],
    ]);
  });

  it("the review-type row hint is the selected type's description", () => {
    const {rerender} = renderDetails('predictive_model');
    const trigger = screen.getByRole('combobox', {name: /Review type/});
    expect(trigger).toHaveAccessibleDescription(REVIEW_TYPES.predictive_model.description);
    expect(trigger).toHaveAttribute('aria-required', 'true');
    expect(screen.getByRole('button', {name: aboutLabel(t('project', 'basicReviewTypeLabel'))})).toBeInTheDocument();

    rerender(
      <ReviewDetailsSection
        project={{
          review_title: '',
          condition_studied: '',
          review_rationale: '',
          search_strategy: '',
          review_context: '',
          review_type: 'diagnostic',
          review_keywords: [],
        }}
        onChange={vi.fn()}
      />,
    );
    expect(screen.getByRole('combobox', {name: /Review type/})).toHaveAccessibleDescription(
      REVIEW_TYPES.diagnostic.description,
    );
  });

  it.each([
    ['reviewTitleLabel', 'reviewTitleHint'],
    ['reviewConditionStudiedLabel', 'reviewConditionStudiedHint'],
    ['reviewContextLabel', 'reviewContextHint'],
    ['reviewRationaleLabel', 'reviewRationaleHint'],
    ['reviewStrategyLabel', 'reviewStrategyHint'],
  ] as const)('row %s is labelled and its hint reaches the control', (labelKey, hintKey) => {
    renderDetails();
    const control = screen.getByRole('textbox', {name: t('project', labelKey)});
    expect(control).toHaveAccessibleDescription(t('project', hintKey));
    expect(control).toHaveClass('border-transparent');
  });

  it('keeps the strategy textarea monospace and displays review keywords', () => {
    renderDetails();
    expect(screen.getByRole('textbox', {name: t('project', 'reviewStrategyLabel')})).toHaveClass('font-mono');
    expect(screen.getByText('diabetes')).toBeInTheDocument();
  });

  it('disables controls and hides keyword edit controls when disabled (non-manager)', () => {
    renderDetails('interventional', true);
    expect(screen.getByRole('combobox', {name: /Review type/})).toBeDisabled();
    expect(screen.getByRole('textbox', {name: t('project', 'reviewTitleLabel')})).toBeDisabled();
    expect(screen.getByRole('textbox', {name: t('project', 'reviewStrategyLabel')})).toBeDisabled();
    expect(screen.getByText('diabetes')).toBeInTheDocument();
    expect(screen.queryByRole('button', {name: /Add to Review keywords/})).toBeNull();
    expect(screen.queryByRole('button', {name: t('common', 'remove')})).toBeNull();
  });
});
