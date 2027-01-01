import {fireEvent, render as rtlRender, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactElement} from 'react';
import {describe, expect, it, vi} from 'vitest';

import {TooltipProvider} from '@/components/ui/tooltip';
import {AIFoundNothingStep} from './AIFoundNothingStep';

const q = (fieldId: string, needsLook: boolean) => ({instanceId: 'i', fieldId, needsLook});
const render = (ui: ReactElement) => rtlRender(ui, {wrapper: ({children}) => <TooltipProvider>{children}</TooltipProvider>});

describe('AIFoundNothingStep', () => {
  it('counts the questions to look up and walks them in order, round and round', async () => {
    const user = userEvent.setup();
    const onStep = vi.fn();
    render(<AIFoundNothingStep questions={[q('a', false), q('b', true), q('c', false), q('d', true)]} onStep={onStep}/>);
    const button = screen.getByRole('button', {name: 'AI found nothing: 2'});
    await user.click(button);
    await user.click(button);
    await user.click(button);
    expect(onStep.mock.calls.map(([question]) => question.fieldId)).toEqual(['b', 'd', 'b']);
  });

  it('goes on from the question the reader is on, also by keyboard from inside a field', () => {
    const onStep = vi.fn();
    render(<><input aria-label="field"/><AIFoundNothingStep questions={[q('a', true), q('b', false), q('c', true)]} current={q('b', false)} onStep={onStep}/></>);
    fireEvent.keyDown(screen.getByLabelText('field'), {key: 'Enter', ctrlKey: true, shiftKey: true});
    expect(onStep).toHaveBeenCalledWith(expect.objectContaining({fieldId: 'c'}));
  });

  it('is gone when nothing is left to look up', () => {
    render(<AIFoundNothingStep questions={[q('a', false)]} onStep={vi.fn()}/>);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
