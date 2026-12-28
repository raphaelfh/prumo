/** What the bar of a full text adds. That its height stays was measured in a browser. */
import {fireEvent, render, screen, within} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {AnswerBar, type AnswerBarProps} from '../AnswerBar';
import {YourAnswer} from '../LastRecord';

const LONG = 'Follow-up shorter than twelve months. '.repeat(13);
const onAnswer = vi.fn();
const button = (name: string) => screen.getByRole('button', {name});
const names = () => within(screen.getByRole('group', {name: 'Your answer'})).getAllByRole('button').map((one) => one.textContent);
const all = () => screen.getAllByRole('button').map((one) => one.textContent);
const show = (props: Partial<AnswerBarProps>) =>
  render(<AnswerBar answers={{onAnswer, offered: ['exclude', 'include']}} note={{open: false, onToggle: () => {}}} {...props} />);

describe('AnswerBar at full text', () => {
  it('settling has Not retrieved in the middle, neutral', () => {
    show({answers: {onAnswer, offered: ['exclude', 'not_retrieved', 'include']}});
    expect(names()).toEqual(['ExcludeE', 'Not retrievedN', 'IncludeI']);
    expect(button('Not retrieved')).toHaveClass('col-start-2', 'border-input');
    expect(button('Not retrieved').className).not.toMatch(/answer-/);
    fireEvent.click(button('Not retrieved'));
    expect(onAnswer).toHaveBeenLastCalledWith('not_retrieved');
  });

  it('without a PDF there are Add PDF and Not retrieved, half of the width each', () => {
    const onAddPdf = vi.fn();
    show({answers: {onAnswer, offered: ['not_retrieved'], onAddPdf}});
    expect(names()).toEqual(['Add PDF', 'Not retrievedN']);
    expect(button('Add PDF').parentElement).toHaveClass('grid-cols-2', 'w-full');
    fireEvent.click(button('Add PDF'));
    expect(onAddPdf).toHaveBeenCalledOnce();
  });

  it('Skip stands beside Note where the caller gives one', () => {
    const onSkip = vi.fn();
    const {rerender} = show({onSkip});
    fireEvent.click(button('Skip'));
    expect(onSkip).toHaveBeenCalledOnce();
    expect(button('Note').nextElementSibling).toBe(button('Skip'));
    rerender(<AnswerBar />);
    expect(screen.queryByRole('button', {name: 'Skip'})).toBeNull();
  });

  it.each([
    [false, 'Choose one in the panel.'],
    [true, 'Choose one above.'],
  ])('while the reason is asked (list above: %s) it says where, and holds only Cancel', (above, text) => {
    const onCancel = vi.fn();
    show({
      asking: {above, onCancel},
      onSkip: () => {},
      onCriteria: () => {},
      onChangeReason: () => {},
      notSaved: {reason: 'No connection.', onRetry: () => {}},
      refusal: 'Refused.',
      waits: 'Keys wait.',
      saving: true,
    });
    expect(all()).toEqual(['CancelEsc']);
    expect(screen.getByText(text)).toBeInTheDocument();
    expect(screen.queryByText('No connection.')).toBeNull();
    expect(button('Cancel')).toHaveClass('col-start-1');
    fireEvent.click(button('Cancel'));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it('a reason of 500 characters is cut; the answer, Change reason and the answers stay', () => {
    const onChangeReason = vi.fn();
    show({
      answers: {onAnswer, offered: ['exclude', 'include'], keep: 'exclude'},
      onChangeReason,
      children: <YourAnswer answer="exclude" reason={LONG} />,
    });
    // Cut by CSS alone: a screen reader reads it whole.
    expect(screen.getByText(LONG.trim())).toHaveClass('truncate');
    expect(screen.getByText('Your answer: Exclude,')).toHaveClass('shrink-0');
    expect(button('Change reason')).toHaveClass('shrink-0');
    expect(names()).toEqual(['Keep Exclude↵', 'IncludeI']);
    fireEvent.click(button('Change reason'));
    expect(onChangeReason).toHaveBeenCalledOnce();
  });
});
