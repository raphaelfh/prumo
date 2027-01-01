/** Which quality tools are made for which type of review: the catalogue says it (`made_for`). */
import type {GlobalTemplateRow} from '@/services/qaTemplateService';

type Tool = Pick<GlobalTemplateRow, 'made_for'>;

/** What a review of a type that no tool of prumo is made for usually uses, outside prumo. */
export const USUAL_TOOL = {
  interventional: 'usualToolInterventional',
  prognostic: 'usualToolPrognostic',
  qualitative: 'usualToolQualitative',
  scoping: 'usualToolScoping',
} as const;

export function fitsReviewType({made_for: types}: Tool, reviewType: string | null): boolean {
  // The previous API does not say it: no tool is then marked as made for a type.
  return types?.some((type) => type === reviewType) ?? false;
}

/** Those made for this type of review first; otherwise in the order given. */
export function toolsByFit<T extends Tool>(tools: readonly T[], reviewType: string | null): T[] {
  return [
    ...tools.filter((tool) => fitsReviewType(tool, reviewType)),
    ...tools.filter((tool) => !fitsReviewType(tool, reviewType)),
  ];
}
