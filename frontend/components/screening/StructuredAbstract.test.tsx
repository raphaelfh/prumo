import {render} from '@testing-library/react';
import {describe, expect, it, vi} from 'vitest';

import {StructuredAbstract} from './StructuredAbstract';

const STRUCTURED = 'Context first.\n\nMETHODS: How.\n\nRESULTS: What.';

describe('StructuredAbstract', () => {
  it('without the prop nothing changes', () => {
    const structured = render(<StructuredAbstract abstract={STRUCTURED} />);
    const label = 'text-[13px] font-semibold uppercase tracking-wide text-muted-foreground';
    expect(structured.container.innerHTML).toBe(
      '<div class="flex flex-col gap-3">' +
        '<p class="leading-relaxed text-foreground">Context first.</p>' +
        `<section class="flex flex-col gap-0.5"><h3 class="${label}">METHODS</h3>` +
        '<p class="leading-relaxed text-foreground">How.</p></section>' +
        `<section class="flex flex-col gap-0.5"><h3 class="${label}">RESULTS</h3>` +
        '<p class="leading-relaxed text-foreground">What.</p></section></div>',
    );
    const plain = render(<StructuredAbstract abstract={'One.\nTwo.'} />);
    expect(plain.container.innerHTML).toBe(
      '<p class="whitespace-pre-line leading-relaxed text-foreground">One.\nTwo.</p>',
    );
  });

  it('draws the text of each section by the prop, with the texts before it, and no label', () => {
    const renderText = vi.fn((text: string, earlier: readonly string[]) => <b>{`${earlier.length} ${text}`}</b>);
    const {container} = render(<StructuredAbstract abstract={STRUCTURED} renderText={renderText} />);
    expect([...container.querySelectorAll('b')].map((one) => one.textContent)).toEqual([
      '0 Context first.',
      '1 How.',
      '2 What.',
    ]);
    expect(renderText).toHaveBeenCalledWith('What.', ['Context first.', 'How.'], STRUCTURED.indexOf('What.'));
    expect(container.querySelector('h3 b')).toBeNull();
    const plain = render(<StructuredAbstract abstract="One." renderText={renderText} />);
    expect(plain.container.querySelector('p > b')).toHaveTextContent('0 One.');
  });
});
