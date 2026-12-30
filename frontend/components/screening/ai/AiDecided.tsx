/**
 * What the AI decided alone, wherever an outcome stands: in words of its own and one neutral colour, with
 * neither the mark nor the hue of a person's answer.
 */
import {t} from '@/lib/copy';
import type {ScreeningRecordRow} from '@/services/screeningService';

import {aiDecidedLabel} from '../RecordStatusChip';

export function AiDecided({decision}: {decision: NonNullable<ScreeningRecordRow['outcome']>}) {
  return <span className="whitespace-nowrap text-muted-foreground">{t('screening', aiDecidedLabel(decision))}</span>;
}
