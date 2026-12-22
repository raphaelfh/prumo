import {render, screen, within} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {describe, expect, it, vi} from 'vitest';

import {TagInput} from '@/components/settings';

const noop = () => {};
const BORDER = /(^|\s)border(\s|-|$)/;

describe('TagInput', () => {
  it('lets a settings row label and describe its draft input', () => {
    render(
      <>
        <label htmlFor="review_keywords">Review keywords</label>
        <span id="review_keywords-hint">Terms that describe the review</span>
        <TagInput id="review_keywords" aria-describedby="review_keywords-hint" addLabel="Add to Review keywords" items={[]} onAdd={noop} onRemove={noop} />
      </>,
    );
    const input = screen.getByRole('textbox', {name: 'Review keywords'});
    expect(input).toHaveAttribute('aria-describedby', 'review_keywords-hint');
    expect(input).toHaveAccessibleDescription('Terms that describe the review');
  });

  it('draws the draft input with a resting border at the compact size', () => {
    render(<TagInput addLabel="Add" items={[]} onAdd={noop} onRemove={noop} />);
    expect(screen.getByRole('textbox')).toHaveClass('border-input', 'h-8', 'md:text-[13px]');
    expect(screen.getByRole('textbox')).not.toHaveClass('h-7');
  });

  it('puts the add control inside the bordered field, at the right', () => {
    render(<TagInput addLabel="Add to Keywords" items={[]} onAdd={noop} onRemove={noop} />);
    const input = screen.getByRole('textbox');
    const add = screen.getByRole('button', {name: 'Add to Keywords'});
    expect(input.parentElement).toHaveClass('relative');
    expect(input.parentElement).toContainElement(add);
    expect(add).toHaveClass('absolute', 'right-1');
    expect(input).toHaveClass('pr-8');
  });

  it('names the add control by addLabel and adds the trimmed draft', async () => {
    const onAdd = vi.fn();
    render(<TagInput addLabel="Add to Inclusion criteria" items={[]} onAdd={onAdd} onRemove={noop} />);
    await userEvent.type(screen.getByRole('textbox'), '  adults  ');
    await userEvent.click(screen.getByRole('button', {name: 'Add to Inclusion criteria'}));
    expect(onAdd).toHaveBeenCalledWith('adults');
    expect(screen.getByRole('textbox')).toHaveValue('');
  });

  it('still adds on Enter and removes by index', async () => {
    const onAdd = vi.fn();
    const onRemove = vi.fn();
    render(<TagInput addLabel="Add" items={['a', 'b']} onAdd={onAdd} onRemove={onRemove} />);
    await userEvent.type(screen.getByRole('textbox'), 'c{Enter}');
    expect(onAdd).toHaveBeenCalledWith('c');
    await userEvent.click(screen.getAllByRole('button', {name: 'Remove'})[1]);
    expect(onRemove).toHaveBeenCalledWith(1);
  });

  it('draws badge chips with no border', () => {
    render(<TagInput addLabel="Add" items={['cardiology']} onAdd={noop} onRemove={noop} />);
    const chip = screen.getByText('cardiology');
    expect(chip.tagName).toBe('LI');
    expect(chip.className).not.toMatch(BORDER);
  });

  it('names a read-only list of chips by the element it is labelled by, and has no input', () => {
    render(
      <>
        <span id="funding-label">Databases</span>
        <TagInput disabled labelledBy="funding-label" addLabel="Add" items={['PubMed', 'Embase']} onAdd={noop} onRemove={noop} />
      </>,
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    const list = screen.getByRole('list', {name: 'Databases'});
    expect(within(list).getAllByRole('listitem')).toHaveLength(2);
  });

  it('text left in the add row is added when the field is left', async () => {
    const onAdd = vi.fn();
    render(<TagInput addLabel="Add" items={[]} onAdd={onAdd} onRemove={noop} />);
    await userEvent.type(screen.getByRole('textbox'), '  cohort ');
    await userEvent.tab();
    expect(onAdd).toHaveBeenCalledExactlyOnceWith('cohort');
    expect(screen.getByRole('textbox')).toHaveValue('');
  });
});
