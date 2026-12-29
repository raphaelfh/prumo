/** The words of a quote of the AI in the text, with the key terms under them. */
import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {MarkedText} from '@/components/screening/terms/MarkedText';
import {AiLightContext, MarksContext, type AiLight, type DrawnMarks} from '@/components/screening/terms/termLines';
import {StructuredAbstract} from '@/components/screening/StructuredAbstract';

const TEXT = 'We randomised 120 adults with sepsis.';
const DRAWN: DrawnMarks = {
  marks: new Map([[TEXT, [{start: 18, end: 24, look: {element: 'population', dashed: false}, criteria: ['c1']}]]]),
  shown: true,
  lit: null,
  hint: false,
};

const show = (light: Partial<AiLight>, drawn: DrawnMarks | null = DRAWN) =>
  render(
    <MarksContext value={drawn}>
      <AiLightContext value={{quote: null, isGrey: false, ...light}}>
        <MarkedText text={TEXT} source="abstract" />
      </AiLightContext>
    </MarksContext>,
  ).container;
const lit = (container: HTMLElement) =>
  [...container.querySelectorAll('[data-ai-quote]')].map((one) => one.textContent);

describe('MarkedText with a quote of the AI', () => {
  it('lights its words and keeps the terms under them', () => {
    const container = show({quote: {source: 'abstract', start: 3, end: 21}});
    expect(lit(container)).toEqual(['randomised 120 adu']);
    expect(container).toHaveTextContent(TEXT);
    expect([...container.querySelectorAll('[data-key-term]')].map((one) => one.textContent)).toEqual(['adu', 'lts']);
  });

  it('lights also before the terms are read, and never in the other text', () => {
    expect(lit(show({quote: {source: 'abstract', start: 3, end: 13}}, null))).toEqual(['randomised']);
    expect(lit(show({quote: {source: 'title', start: 3, end: 13}}, null))).toEqual([]);
  });

  it('draws the lines grey while the findings are open', () => {
    const line = (container: HTMLElement) => container.querySelector('[data-key-term]');
    expect(line(show({}))).toHaveClass('decoration-pico-population');
    expect(line(show({isGrey: true}))).toHaveClass('decoration-muted-foreground');
  });

  it('finds the words in the sections of a structured abstract, by their place in the stored one', () => {
    const raw = 'BACKGROUND: Sepsis kills.\n\n METHODS:  We randomised adults.\nRESULTS: Fewer died.';
    const start = raw.indexOf('randomised');
    const container = render(
      <AiLightContext value={{quote: {source: 'abstract', start, end: raw.indexOf('Fewer') + 5}, isGrey: false}}>
        <StructuredAbstract
          abstract={raw}
          renderText={(text, _earlier, at) => <MarkedText text={text} source="abstract" start={at} />}
        />
      </AiLightContext>,
    ).container;
    expect(lit(container)).toEqual(['randomised adults.', 'Fewer']);
  });
});
