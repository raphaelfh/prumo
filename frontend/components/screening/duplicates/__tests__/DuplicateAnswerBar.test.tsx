/** The room the bar keeps on a phone. Heights need a layout: the classes that make them are what is checked. */
import {render, screen} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {DuplicateAnswerBar} from '../DuplicateAnswerBar';

const answers = {
  differentLabel: 'None is the same',
  sameLabel: 'Same article: remove 1. 1 more to compare',
  sameParts: {label: 'Same article: remove 1', more: '1 more to compare'},
  canSame: true,
  onDifferent: vi.fn(),
  onSame: vi.fn(),
};
const bar = (props: Partial<Parameters<typeof DuplicateAnswerBar>[0]> = {}) =>
  render(<DuplicateAnswerBar answers={answers} busy={false} narrow result={null} note={null} {...props} />);

describe('DuplicateAnswerBar on a phone', () => {
  it('has one line above its buttons, with the last answer, Undo and what is asked next', () => {
    bar({result: '1 removed.', onUndo: vi.fn()});
    const line = screen.getByText('1 removed.').closest('div')!;
    expect(line).toContainElement(screen.getByRole('button', {name: 'Undo'}));
    expect(line).toContainElement(screen.getByText('1 more to compare'));
    expect(line).toHaveClass('min-h-7');
    // The second line keeps its room only where the bar is wide.
    expect(line.nextElementSibling).toBeEmptyDOMElement();
    expect(line.nextElementSibling).toHaveClass('@[36rem]/answers:min-h-5');
    expect(line.nextElementSibling).not.toHaveClass('min-h-5');
  });

  it('a refusal adds its line, and Undo stays', () => {
    bar({result: '1 removed.', onUndo: vi.fn(), note: 'Nothing was saved.'});
    expect(screen.getByText('Nothing was saved.')).toBeInTheDocument();
    expect(screen.getByRole('button', {name: 'Undo'})).toBeInTheDocument();
  });
});
