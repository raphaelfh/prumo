/**
 * DecisionButtons: the recorded-choice ring on a solo record, re-decide with
 * another value, and the keyboard through the full-text keymap.
 */
import {act, fireEvent, render, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {DecisionButtons} from '@/components/screening/DecisionButtons';
import {setSingleKeys} from '@/lib/singleKeys';
import type {ScreeningDecisionCreate} from '@/services/screeningService';
import {passKeyGuard} from '@/test/helpers/keyGuard';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));

const REASONS = ['Wrong population', 'Not ML'];

function renderButtons(
  recorded?: ScreeningDecisionCreate['decision'] | null,
  recordedReason?: string | null,
) {
  const onDecide = vi.fn<(body: ScreeningDecisionCreate) => void>();
  render(
    <DecisionButtons
      reasons={REASONS}
      disabled={false}
      onDecide={onDecide}
      recorded={recorded}
      recordedReason={recordedReason}
    />,
  );
  passKeyGuard();
  return onDecide;
}

describe('DecisionButtons', () => {
  it('ignores a key in the first moments of a record', () => {
    const onDecide = vi.fn<(body: ScreeningDecisionCreate) => void>();
    render(<DecisionButtons reasons={REASONS} disabled={false} onDecide={onDecide} />);
    fireEvent.keyDown(window, {key: '1'});
    expect(onDecide).not.toHaveBeenCalled();
    passKeyGuard();
    fireEvent.keyDown(window, {key: '1'});
    expect(onDecide).toHaveBeenCalledWith({decision: 'include'});
  });

  it('draws the recorded decision with the success ring', () => {
    renderButtons('include');
    const include = screen.getByRole('button', {name: /decisionInclude/});
    expect(include).toHaveAttribute('aria-pressed', 'true');
    expect(include.className).toContain('ring-success');
    expect(screen.getByRole('button', {name: /decisionExclude/})).toHaveAttribute('aria-pressed', 'false');
  });

  it('sets no pressed state without a recorded decision', () => {
    renderButtons();
    expect(screen.getByRole('button', {name: /decisionInclude/})).not.toHaveAttribute('aria-pressed');
  });

  it('ignores the recorded value', async () => {
    const user = userEvent.setup();
    const onDecide = renderButtons('include');
    await user.click(screen.getByRole('button', {name: /decisionInclude/}));
    fireEvent.keyDown(window, {key: '1'});
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('keys are inert in a text field', () => {
    const onDecide = renderButtons();
    const input = document.createElement('input');
    document.body.appendChild(input);
    fireEvent.keyDown(input, {key: '1'});
    expect(onDecide).not.toHaveBeenCalled();
    input.remove();
  });

  it('has no Maybe', () => {
    renderButtons();
    expect(screen.queryByRole('button', {name: /decisionMaybe/})).not.toBeInTheDocument();
    expect(screen.getByRole('button', {name: /decisionInclude/})).toBeInTheDocument();
  });

  it.each([undefined, 'include'] as const)('Exclude opens the reasons and needs one (recorded: %s)', async (recorded) => {
    const user = userEvent.setup();
    const onDecide = renderButtons(recorded);
    await user.click(screen.getByRole('button', {name: /decisionExclude/}));
    expect(onDecide).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', {name: /Not ML/}));
    expect(onDecide).toHaveBeenCalledWith({decision: 'exclude', exclusion_reason: 'Not ML'});
  });

  it('Report not retrieved posts not_retrieved', async () => {
    const user = userEvent.setup();
    const onDecide = renderButtons();
    const button = screen.getByRole('button', {name: /reportNotRetrieved/});
    expect(button).not.toHaveAttribute('aria-keyshortcuts');
    await user.click(button);
    expect(onDecide).toHaveBeenCalledWith({decision: 'not_retrieved'});
  });

  it('3 does nothing', () => {
    const onDecide = renderButtons();
    fireEvent.keyDown(window, {key: '3'});
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('2 arms the reasons and a digit picks one', () => {
    const onDecide = renderButtons();
    fireEvent.keyDown(window, {key: '2'});
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.keyDown(window, {key: '2'});
    expect(onDecide).toHaveBeenCalledWith({decision: 'exclude', exclusion_reason: 'Not ML'});
  });

  it.each(['click', 'key'])('re-picks the reason of a recorded exclusion (%s)', async (how) => {
    const user = userEvent.setup();
    const onDecide = renderButtons('exclude', 'Wrong population');
    if (how === 'click') await user.click(screen.getByRole('button', {name: /decisionExclude/}));
    else fireEvent.keyDown(window, {key: '2'});
    await user.click(await screen.findByRole('button', {name: /Not ML/}));
    expect(onDecide).toHaveBeenCalledWith({decision: 'exclude', exclusion_reason: 'Not ML'});
  });

  it('ignores the recorded reason picked again', async () => {
    const user = userEvent.setup();
    const onDecide = renderButtons('exclude', 'Wrong population');
    await user.click(screen.getByRole('button', {name: /decisionExclude/}));
    await user.click(await screen.findByRole('button', {name: /Wrong population/}));
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('says nothing of its keys while single keys are off', () => {
    setSingleKeys(false);
    renderButtons();
    const include = screen.getByRole('button', {name: /decisionInclude/});
    expect(include).not.toHaveAttribute('aria-keyshortcuts');
    expect(include).toHaveTextContent(/^decisionInclude$/);
    expect(screen.queryByText('keyboardHintFullText')).toBeNull();
    act(() => setSingleKeys(true));
    expect(include).toHaveAttribute('aria-keyshortcuts', '1');
    expect(screen.getByText('keyboardHintFullText')).toBeInTheDocument();
  });
});
