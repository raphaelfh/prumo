/** Every write of the form names its refusal by the server's code, in the editor's words. */
import {beforeEach, expect, it, vi} from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('@/integrations/api/client', async (original) => ({...(await original<object>()), apiClient: api}));
vi.mock('@/integrations/api', () => ({apiClient: api}));

import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import * as fields from '@/services/extractionFieldService';
import {updateTemplateInstruction} from '@/services/templateInstructionService';
import {TemplateWriteRefusal} from '@/services/templateRefusals';
import * as sections from '@/services/templateService';

const WRITES = {
  insertField: () => fields.insertField('p', 't', {} as never),
  updateField: () => fields.updateField('p', 't', 'f', {is_required: true}),
  deleteField: () => fields.deleteField('p', 't', 'f'),
  reorderFields: () => fields.reorderFields('p', 't', []),
  moveField: () => fields.moveField('p', 't', 'f', 's', 1),
  createSection: () => sections.createSection({projectId: 'p', templateId: 't'} as never),
  updateSection: () => sections.updateSection('p', 't', 's', {cardinality: 'one'}),
  updateEntityTypeLabel: () => sections.updateEntityTypeLabel('p', 't', 's', 'Name'),
  deleteSection: () => sections.deleteSection('p', 't', 's'),
};

const refused = (code: string, details?: Record<string, unknown>) =>
  api.mockRejectedValue(new ApiError(code, 'The words of the server', 409, undefined, details));

async function reason(write: () => Promise<{ok: boolean; error?: Error}>): Promise<Error> {
  const result = await write();
  if (result.ok || !result.error) throw new Error('The write was not refused');
  return result.error;
}

beforeEach(() => {
  api.mockReset();
});

it.each(Object.entries(WRITES))('%s: somebody else is editing, and who', async (_name, write) => {
  refused('DRAFT_LOCK_HELD', {holder_id: 'u2', holder_name: 'Ana'});
  const error = await reason(write);
  expect(error).toBeInstanceOf(TemplateWriteRefusal);
  expect(error.message).toMatch(/^Ana is editing this form\./);
});

it('the AI instruction says it too', async () => {
  refused('DRAFT_LOCK_HELD', {holder_name: 'Ana'});
  await expect(updateTemplateInstruction('p', 't', 'x')).rejects.toThrow(/^Ana is editing this form\./);
});

it('an editor without a name is another manager', async () => {
  refused('DRAFT_LOCK_HELD', {holder_name: null});
  expect((await reason(WRITES.updateField)).message).toMatch(/^Another manager is editing/);
});

it.each([
  ['DUPLICATE_FIELD_NAME', WRITES.insertField, t('templateConfig', 'errors_duplicateFieldName')],
  ['DUPLICATE_ENTITY_KEY', WRITES.updateField, t('templateConfig', 'errors_duplicateEntityKey')],
  ['FIELD_IN_USE', WRITES.deleteField, t('extraction', 'errors_deleteFieldInUse')],
  ['SECTION_IN_USE', WRITES.deleteSection, t('templateConfig', 'errors_deleteSectionInUse')],
  ['SECTION_CARDINALITY_IN_USE', WRITES.updateSection, t('templateConfig', 'errors_cardinalityInUse')],
])('%s has its own sentence', async (code, write, sentence) => {
  refused(code);
  expect((await reason(write)).message).toBe(sentence);
});

it('a write that lost a race keeps the words of the server, which say to try again', async () => {
  refused('HTTP_ERROR');
  const error = await reason(WRITES.updateField);
  expect(error).not.toBeInstanceOf(TemplateWriteRefusal);
  expect(error.message).toBe('The words of the server');
});
