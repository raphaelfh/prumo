/**
 * How a judgment tone is drawn. The server decides the tone; the client only
 * picks a fill and a letter. A tone is never carried by colour alone: every
 * mark has a letter, and the table prints the label itself.
 */
import {t} from '@/lib/copy';

export type Tone = 'high' | 'unclear' | 'low' | 'none';

export const TONE_FILL: Record<Tone, string> = {
  high: '#B42318',
  unclear: '#B54708',
  low: '#067647',
  none: '#D0D5DD',
};

export const TONE_LETTER: Record<Tone, string> = {high: 'H', unclear: 'U', low: 'L', none: '–'};

export function toneName(tone: Tone): string {
  return t('qa', tone === 'high' ? 'toneHigh' : tone === 'unclear' ? 'toneUnclear' : tone === 'low' ? 'toneLow' : 'toneNone');
}
