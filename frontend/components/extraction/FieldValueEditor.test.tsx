/**
 * FieldValueEditor — per-type emission contract. These tests are the
 * regression net for PR 1: FieldInput delegates its input rendering here, so
 * the emitted shapes proven below are exactly what the extraction form (and
 * the consensus override) rely on.
 */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/copy', () => ({ t: (_ns: string, key: string) => key }));

import { FieldValueEditor, type FieldValueEditorField } from './FieldValueEditor';

const base = (over: Partial<FieldValueEditorField>): FieldValueEditorField => ({
  id: 'f1',
  label: 'Outcome',
  field_type: 'text',
  ...over,
});

describe('FieldValueEditor', () => {
  it('text: emits the raw string', () => {
    const onChange = vi.fn();
    render(<FieldValueEditor field={base({})} value="" onChange={onChange} />);
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Low' } });
    expect(onChange).toHaveBeenCalledWith('Low');
  });

  it('text: a long-form label renders a textarea', () => {
    render(
      <FieldValueEditor
        field={base({ label: 'Description of methods' })}
        value=""
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('textbox').tagName).toBe('TEXTAREA');
  });

  it('number without units: emits the raw string', () => {
    const onChange = vi.fn();
    render(
      <FieldValueEditor field={base({ field_type: 'number' })} value="" onChange={onChange} />,
    );
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } });
    expect(onChange).toHaveBeenCalledWith('5');
  });

  it('number with allowed_units: emits {value, unit} with the default unit', () => {
    const onChange = vi.fn();
    render(
      <FieldValueEditor
        field={base({ field_type: 'number', allowed_units: ['mg', 'g'] })}
        value=""
        onChange={onChange}
      />,
    );
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '5' } });
    expect(onChange).toHaveBeenCalledWith({ value: '5', unit: 'mg' });
  });

  it('number with only a field unit: no unit picker, the unit shown as a badge', () => {
    // 'kg' had a dictionary of related units the server never accepts.
    render(
      <FieldValueEditor field={base({ field_type: 'number', unit: 'kg' })} value="" onChange={() => {}} />,
    );
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText('kg')).toBeInTheDocument();
  });

  it('number with allowed_units: the picker offers exactly those units', async () => {
    const user = userEvent.setup();
    render(
      <FieldValueEditor
        field={base({ field_type: 'number', unit: 'mg', allowed_units: ['mg', 'g'] })}
        value=""
        onChange={() => {}}
      />,
    );
    await user.click(screen.getByRole('combobox'));
    const options = await screen.findAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual(['mgdefaultUnit', 'g']);
  });

  it('number: in a narrow column the unit moves to a second line, and the number keeps its room', () => {
    render(
      <FieldValueEditor field={base({ field_type: 'number', allowed_units: ['people', 'thousands'] })} value={{ value: 15, unit: 'thousands' }} onChange={() => {}} />,
    );
    const input = screen.getByRole('spinbutton');
    expect(input).toHaveClass('min-w-20');
    expect(input.parentElement).toHaveClass('flex-wrap');
  });

  it('number: a stored unit the list no longer has stays on screen', () => {
    render(
      <FieldValueEditor
        field={base({ field_type: 'number', allowed_units: ['people'] })}
        value={{ value: 15.48, unit: 'thousands' }}
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('combobox')).toHaveTextContent('thousands');
  });

  it('number: a unit the form dropped asks for another one, and a closed article asks nothing', () => {
    const number = {
      field: base({ field_type: 'number', allowed_units: ['people'] }),
      value: { value: 15, unit: 'thousands' },
      onChange: () => {},
    };
    const { rerender } = render(<FieldValueEditor {...number} />);
    expect(screen.getByRole('status')).toHaveTextContent('fieldUnitRetired');
    rerender(<FieldValueEditor {...number} value={{ value: 15, unit: 'people' }} />);
    expect(screen.queryByRole('status')).toBeNull();
    rerender(<FieldValueEditor {...number} disabled />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('date: emits the ISO date string', () => {
    const onChange = vi.fn();
    const { container } = render(
      <FieldValueEditor field={base({ field_type: 'date' })} value="" onChange={onChange} />,
    );
    const input = container.querySelector('input[type="date"]')!;
    fireEvent.change(input, { target: { value: '2026-01-02' } });
    expect(onChange).toHaveBeenCalledWith('2026-01-02');
  });

  it('boolean: shows no answer until the reader picks one, then emits it', () => {
    const onChange = vi.fn();
    render(<FieldValueEditor field={base({ field_type: 'boolean' })} value={undefined} onChange={onChange} />);
    expect(screen.getByRole('radiogroup', { name: 'Outcome' })).toBeInTheDocument();
    expect(screen.queryByRole('radio', { checked: true })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'no' }));
    expect(onChange).toHaveBeenCalledWith(false);
  });

  it.each(['select', 'multiselect'])('%s without options: says so and offers no box to type in', (field_type) => {
    render(<FieldValueEditor field={base({ field_type })} value="" onChange={() => {}} />);
    expect(screen.getByText('fieldNoOptions')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('multiselect: picks from the options at every density', async () => {
    const onChange = vi.fn();
    render(<FieldValueEditor field={base({ field_type: 'multiselect', allowed_values: [{ value: 'a', label: 'Alpha' }] })} value={[]} onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: /^Outcome/ }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Alpha' }));
    expect(onChange).toHaveBeenCalledWith(['a']);
  });

  it('select: keeps showing a stored answer the list no longer offers', () => {
    render(<FieldValueEditor field={base({ field_type: 'select', allowed_values: ['Low', 'High'] })} value="Medium" onChange={() => {}} />);
    expect(screen.getByRole('combobox')).toHaveTextContent('Medium');
  });

  it('a question is not printed again as the placeholder', () => {
    render(<FieldValueEditor field={base({})} value="" onChange={() => {}} />);
    expect(screen.getByRole('textbox', { name: 'Outcome' })).toHaveAttribute('placeholder', 'fieldPlaceholderEnter');
  });

  describe('number: text that is not a number', () => {
    const typeBad = (input: HTMLElement) => {
      Object.defineProperty(input, 'validity', { configurable: true, value: { badInput: true } });
      fireEvent.input(input);
    };
    it('says it is not saved, and the box is empty once the reader leaves it', () => {
      const onChange = vi.fn();
      render(<FieldValueEditor field={base({ field_type: 'number' })} value="" onChange={onChange} />);
      const input = screen.getByRole('spinbutton');
      expect(input).not.toHaveAttribute('placeholder');
      typeBad(input);
      expect(screen.getByRole('alert')).toHaveTextContent('fieldMustBeNumber');
      expect(input).toHaveAttribute('aria-invalid', 'true');
      const assigned = vi.spyOn(input as HTMLInputElement, 'value', 'set');
      fireEvent.blur(input);
      expect(assigned).toHaveBeenCalledWith('');
      expect(onChange).not.toHaveBeenCalled();
    });
    it('drops the message once the question has an answer, a marker included', () => {
      const field = base({ field_type: 'number' });
      const { rerender } = render(<FieldValueEditor field={field} value="" onChange={() => {}} />);
      typeBad(screen.getByRole('spinbutton'));
      rerender(<FieldValueEditor field={field} value={{ value: null, absent_reason: 'no_information' }} onChange={() => {}} />);
      expect(screen.queryByRole('alert')).toBeNull();
    });
  });

  it('select: renders a combobox trigger', () => {
    render(
      <FieldValueEditor
        field={base({ field_type: 'select', allowed_values: ['Low', 'High'] })}
        value=""
        onChange={() => {}}
      />,
    );
    expect(screen.getByRole('combobox')).toBeInTheDocument();
  });

  it('unknown field type falls back to a text input', () => {
    const onChange = vi.fn();
    render(
      <FieldValueEditor field={base({ field_type: 'mystery' })} value="" onChange={onChange} />,
    );
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'x' } });
    expect(onChange).toHaveBeenCalledWith('x');
  });

  it('disabled: the input is disabled', () => {
    render(<FieldValueEditor field={base({})} value="" onChange={() => {}} disabled />);
    expect(screen.getByRole('textbox')).toBeDisabled();
  });
});

describe('compact FieldValueEditor', () => {
  it('allows a long value on any text field and never pins an inline height', () => {
    const onChange = vi.fn();
    const {rerender} = render(<FieldValueEditor density="compact" field={base({})} value={'Long answer '.repeat(30)} onChange={onChange} />);
    const editor = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(editor.tagName).toBe('TEXTAREA');
    // Growth is the primitive's `field-sizing: content` (an empty field is one row, 32px; the 20rem cap
    // then scrolls). A JS-written inline height ratcheted an EMPTY field to ~230px on a phone.
    Object.defineProperty(editor, 'scrollHeight', {configurable: true, value: 240});
    rerender(<FieldValueEditor density="compact" field={base({})} value={'Long answer '.repeat(31)} onChange={onChange} />);
    expect(editor.style.height).toBe('');
    expect(editor).toHaveClass('field-sizing-content', 'min-h-8', 'max-h-80');
    expect(editor).toHaveAttribute('rows', '1');
    fireEvent.change(editor, {target: {value: 'Saved long answer'}});
    expect(onChange).toHaveBeenCalledWith('Saved long answer');
  });
  it('offers human multi-select labels while emitting stored codes', async () => {
    const onChange = vi.fn();
    render(<FieldValueEditor density="compact" field={base({field_type: 'multiselect', allowed_values: [{value: 'a', label: 'Alpha'}, {value: 'b', label: 'Beta'}]})} value={['a']} onChange={onChange} />);
    expect(screen.getByRole('button')).toHaveTextContent('Alpha');
    fireEvent.click(screen.getByRole('button'));
    fireEvent.click(await screen.findByRole('checkbox', {name: 'Beta'}));
    expect(onChange).toHaveBeenCalledWith(['a', 'b']);
  });
  it('retains numeric zero and its unit when editing', () => {
    const onChange = vi.fn();
    render(<FieldValueEditor density="compact" field={base({field_type: 'number', allowed_units: ['mg', 'g']})} value={{value: 0, unit: 'g'}} onChange={onChange} />);
    expect(screen.getByRole('spinbutton')).toHaveValue(0);
    expect(screen.getByRole('combobox')).toHaveTextContent('g');
    fireEvent.change(screen.getByRole('spinbutton'), {target: {value: '2'}});
    expect(onChange).toHaveBeenCalledWith({value: '2', unit: 'g'});
  });
  it('emits false from a boolean edit', () => {
    const onChange = vi.fn();
    render(<FieldValueEditor density="compact" field={base({field_type: 'boolean'})} value={true} onChange={onChange} />);
    expect(screen.getByRole('radio', {name: 'yes'})).toBeChecked();
    fireEvent.click(screen.getByRole('radio', {name: 'no'}));
    expect(onChange).toHaveBeenCalledWith(false);
  });
  it('preserves date values and saves ISO dates', () => {
    const onChange = vi.fn();
    render(<FieldValueEditor density="compact" field={base({field_type: 'date'})} value="2026-01-02" onChange={onChange} />);
    fireEvent.change(screen.getByDisplayValue('2026-01-02'), {target: {value: '2026-02-03'}});
    expect(onChange).toHaveBeenCalledWith('2026-02-03');
  });
});
