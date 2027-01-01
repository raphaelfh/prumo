/** Which quality tools are made for which type of review. */
import type {GlobalTemplateRow} from '@/services/qaTemplateService';

type Instrument = GlobalTemplateRow['instrument'];

const TOOLS_FOR: Partial<Record<string, readonly Instrument[]>> = {
  predictive_model: ['probast', 'probast_ai'],
  diagnostic: ['quadas2'],
};

export function fitsReviewType(instrument: Instrument, reviewType: string | null): boolean {
  return reviewType !== null && (TOOLS_FOR[reviewType]?.includes(instrument) ?? false);
}

/** Those made for this type of review first; otherwise in the order given. */
export function toolsByFit<T extends {instrument: Instrument}>(tools: readonly T[], reviewType: string | null): T[] {
  return [
    ...tools.filter((tool) => fitsReviewType(tool.instrument, reviewType)),
    ...tools.filter((tool) => !fitsReviewType(tool.instrument, reviewType)),
  ];
}
