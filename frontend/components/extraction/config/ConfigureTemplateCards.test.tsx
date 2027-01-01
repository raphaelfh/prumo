import {render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {beforeEach, describe, expect, it, vi} from 'vitest';

const reviewType = vi.hoisted(() => ({current: null as string | null | undefined}));
vi.mock('@/hooks/protocol/useReviewType', () => ({useReviewType: () => reviewType.current}));

import {ConfigureTemplateCards} from './ConfigureTemplateCards';

function view() {
  const onCreateTemplate = vi.fn();
  const onImportTemplate = vi.fn();
  render(
    <ConfigureTemplateCards projectId="p1" onCreateTemplate={onCreateTemplate} onImportTemplate={onImportTemplate} />,
  );
  return {onCreateTemplate, onImportTemplate};
}
const actions = () => screen.getAllByRole('button').map((el) => el.textContent);

beforeEach(() => {
  reviewType.current = null;
});

describe('ConfigureTemplateCards', () => {
  it('offers the two ways to get a form and reports each once', async () => {
    const user = userEvent.setup();
    const {onCreateTemplate, onImportTemplate} = view();

    await user.click(screen.getByTestId('extraction-open-create'));
    expect(onCreateTemplate).toHaveBeenCalledTimes(1);
    expect(onImportTemplate).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('extraction-open-import'));
    expect(onImportTemplate).toHaveBeenCalledTimes(1);
  });

  it.each([null, 'interventional', 'qualitative'])('leads with an own form and never names CHARMS (%s)', (type) => {
    reviewType.current = type;
    view();
    expect(actions()).toEqual(['Create a form', 'Choose a form']);
    expect(screen.queryByText(/CHARMS/i)).toBeNull();
  });

  it.each([
    ['interventional', 1],
    ['predictive_model', 0],
    [null, 0],
  ])('says that no ready form is made for another type of review (%s)', (type, lines) => {
    reviewType.current = type;
    view();
    expect(screen.queryAllByText(/Making your own form is the normal way/)).toHaveLength(lines);
  });

  it('leads with the ready form, CHARMS, in a review of prediction models', () => {
    reviewType.current = 'predictive_model';
    view();
    expect(actions()).toEqual(['Choose a form', 'Create a form']);
    expect(screen.getByText(/CHARMS is made for reviews of prediction models/)).toBeInTheDocument();
  });

  it('waits for the review type, so that nothing changes place under the hand', () => {
    reviewType.current = undefined;
    view();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByRole('status')).toBeInTheDocument();
  });
});
