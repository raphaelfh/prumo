import {fireEvent, render as rtlRender, screen} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {ReactElement} from 'react';
import {describe, expect, it, vi} from 'vitest';

import {TooltipProvider} from '@/components/ui/tooltip';
import {AIFoundNothingStep} from './AIFoundNothingStep';

const render = (ui: ReactElement) => rtlRender(ui, {wrapper: ({children}) => <TooltipProvider>{children}</TooltipProvider>});

describe('AIFoundNothingStep', () => {
  it('says how many are left and steps by click', async () => {
    const onStep = vi.fn();
    render(<AIFoundNothingStep count={2} onStep={onStep}/>);
    await userEvent.click(screen.getByRole('button', {name: 'AI found nothing: 2'}));
    expect(onStep).toHaveBeenCalledOnce();
  });

  it('steps by keyboard from inside a field', () => {
    const onStep = vi.fn();
    render(<><input aria-label="field"/><AIFoundNothingStep count={1} onStep={onStep}/></>);
    fireEvent.keyDown(screen.getByLabelText('field'), {key: 'Enter', ctrlKey: true, shiftKey: true});
    expect(onStep).toHaveBeenCalledOnce();
  });

  it('is gone when nothing is left to look up', () => {
    render(<AIFoundNothingStep count={0} onStep={vi.fn()}/>);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
