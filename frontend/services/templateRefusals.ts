/**
 * A write to the form that the server refused on purpose (409), said in the
 * editor's words. The code says which refusal it is, so a form somebody else
 * is editing is never called a name that is taken.
 *
 * @module services/templateRefusals
 */
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import type {components} from '@/types/api/schema';

type Refusal = components['schemas']['TemplateStructureRefusalError'];

/** Its message is the whole sentence for the person: show it as it is. */
export class TemplateWriteRefusal extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TemplateWriteRefusal';
  }
}

const SENTENCES: Record<Refusal['code'], (details: Refusal['details']) => string> = {
  DRAFT_LOCK_HELD: (details) =>
    t('templateConfig', 'errors_draftHeld').replace(
      '{{who}}',
      details?.holder_name ?? t('templateConfig', 'draftHolderUnknown'),
    ),
  DUPLICATE_FIELD_NAME: () => t('templateConfig', 'errors_duplicateFieldName'),
  DUPLICATE_ENTITY_KEY: () => t('templateConfig', 'errors_duplicateEntityKey'),
  FIELD_IN_USE: () => t('extraction', 'errors_deleteFieldInUse'),
  SECTION_IN_USE: () => t('templateConfig', 'errors_deleteSectionInUse'),
  SECTION_CARDINALITY_IN_USE: () => t('templateConfig', 'errors_cardinalityInUse'),
};

const isRefusalCode = (code: string): code is Refusal['code'] => Object.hasOwn(SENTENCES, code);

/** Anything else (not found, a lost race, no network) keeps its own message. */
export function rethrowTemplateRefusal(error: unknown): never {
  if (error instanceof ApiError && isRefusalCode(error.code)) {
    throw new TemplateWriteRefusal(SENTENCES[error.code](error.details as Refusal['details']));
  }
  throw error;
}
