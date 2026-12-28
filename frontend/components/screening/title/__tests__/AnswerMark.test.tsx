import {describe, expect, it} from 'vitest';
import {render} from '@testing-library/react';
import {AnswerMark} from '../AnswerMark';

describe('AnswerMark', () => {
  it.each([
    ['exclude', 'lucide-x', 'text-answer-exclude'],
    ['maybe', 'lucide-question-mark', 'text-answer-maybe'],
    ['include', 'lucide-check', 'text-answer-include'],
    ['not_retrieved', 'lucide-file-x', 'text-muted-foreground'],
  ] as const)('draws %s as its own icon in its own hue, silent beside the word', (answer, icon, hue) => {
    const {container} = render(<AnswerMark answer={answer} />);

    const svg = container.querySelector('svg')!;
    expect(svg).toHaveClass(icon, hue);
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(container.textContent).toBe('');
  });
});
