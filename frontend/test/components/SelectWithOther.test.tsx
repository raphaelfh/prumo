/**
 * SelectWithOther / MultiSelectWithOther take canonical `{value, label}`
 * options: they render the label and store the code.
 */
import {useState} from 'react';
import {render as rtlRender, screen, waitFor} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';
import {TooltipProvider} from '@/components/ui/tooltip';

vi.mock('@/lib/copy', () => ({t: (_ns: string, key: string) => key}));

import {SelectWithOther} from '@/components/ui/SelectWithOther';
import {MultiSelectWithOther} from '@/components/ui/MultiSelectWithOther';

const render = (ui: React.ReactElement) =>
  rtlRender(<TooltipProvider delayDuration={0}>{ui}</TooltipProvider>);

const OPTIONS = [{value: 'dev', label: 'Development only'}];

describe('SelectWithOther', () => {
  it('shows the label of the selected code', () => {
    render(<SelectWithOther options={OPTIONS} value="dev" onChange={vi.fn()} ariaLabel="Stage" />);
    expect(screen.getByRole('combobox', {name: 'Stage'})).toHaveTextContent('Development only');
    expect(screen.getByRole('combobox', {name: 'Stage'})).not.toHaveTextContent(/^dev$/);
  });

  it('stores the code when an option is chosen', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<SelectWithOther options={OPTIONS} value={null} onChange={onChange} ariaLabel="Stage" />);
    await user.click(screen.getByRole('combobox', {name: 'Stage'}));
    await user.click(await screen.findByRole('option', {name: 'Development only'}));
    expect(onChange).toHaveBeenCalledWith('dev');
  });
});

describe('SelectWithOther: another answer', () => {
  function Form() {
    const [value, setValue] = useState<React.ComponentProps<typeof SelectWithOther>['value']>(null);
    return <SelectWithOther options={OPTIONS} value={value} onChange={setValue} allowOther ariaLabel="Stage" className="h-8" />;
  }

  it('puts the reader in the box as soon as "Other" is chosen, and sizes each box', async () => {
    const user = userEvent.setup();
    render(<Form />);
    await user.click(screen.getByRole('combobox', {name: 'Stage'}));
    await user.click(await screen.findByRole('option', {name: 'otherSpecify'}));
    const box = screen.getByRole('textbox', {name: 'otherSpecify'});
    await waitFor(() => expect(box).toHaveFocus());
    await user.keyboard('Pilot');
    expect(box).toHaveValue('Pilot');
    // On the pair, the height would leave the second box over the next question.
    expect(box).toHaveClass('h-8');
    expect(box.parentElement).not.toHaveClass('h-8');
  });
});

describe('MultiSelectWithOther', () => {
  it('shows the label of a selected code', () => {
    render(
      <MultiSelectWithOther
        options={OPTIONS}
        value={['dev']}
        onChange={vi.fn()}
        ariaLabel="Stages"
      />,
    );
    // The name holds the answer too: an aria-label hides the text inside the button.
    expect(screen.getByRole('button', {name: 'Stages: Development only'})).toHaveTextContent('Development only');
  });

  it('stores the code when an option is checked', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<MultiSelectWithOther options={OPTIONS} value={[]} onChange={onChange} ariaLabel="Stages" />);
    await user.click(screen.getByRole('button', {name: 'Stages: multiSelectPlaceholder'}));
    await user.click(await screen.findByRole('checkbox', {name: 'Development only'}));
    expect(onChange).toHaveBeenCalledWith(['dev']);
  });
});
