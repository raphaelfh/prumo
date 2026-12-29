/** The line under a key term, in the text and in the lists alike: its colour names the element. */
import {createContext} from 'react';

import type {TermLook, TermMark} from '@/lib/screening/termMarks';
import {cn} from '@/lib/utils';

const COLOURS: Partial<Record<NonNullable<TermLook['element']>, string>> = {
  population: 'decoration-pico-population',
  index_models: 'decoration-pico-index',
  comparator_models: 'decoration-pico-comparator',
  outcomes: 'decoration-pico-outcomes',
};

/** 2px, drawn through the letters' tails so that it is one line. It takes no room: nothing moves. */
export const termLine = ({element, dashed}: TermLook, isGrey = false) =>
  cn(
    'underline decoration-2 underline-offset-2 [text-decoration-skip-ink:none]',
    dashed && 'decoration-dashed',
    (!isGrey && element && COLOURS[element]) || 'decoration-muted-foreground',
  );

export interface DrawnMarks {
  marks: ReadonlyMap<string, readonly TermMark[]>;
  /** Off, only the words of the lit criterion show. */
  shown: boolean;
  /** The id of the criterion whose words are lit. */
  lit: string | null;
  /** One line under the abstract says how to add a term. */
  hint: boolean;
}

export interface AiLight {
  /** The words of the lit quote: their place in the title or the abstract as stored. */
  quote: {source: 'title' | 'abstract'; start: number; end: number} | null;
  /** The findings are open, so the lines under the key terms step back. */
  isGrey: boolean;
}

/** What the AI's findings do to the text of the record. */
export const AiLightContext = createContext<AiLight>({quote: null, isGrey: false});

/** Null outside a record, and until its terms are read. */
export const MarksContext = createContext<DrawnMarks | null>(null);
