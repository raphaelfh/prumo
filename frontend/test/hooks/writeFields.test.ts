import {describe, expect, it, vi} from 'vitest';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {writeFields} from '@/hooks/protocol/writeFields';

describe('writeFields', () => {
  it('leaves out a field whose value does not change, so its old value never lands on a newer read', () => {
    const stored = {protocol_metadata: {funding: 'Grant.', planned_ai_use: 'None.'}};
    const onScreen = {protocol_metadata: {funding: 'Edited.', planned_ai_use: 'None.'}};
    const setValue = vi.fn();
    const doc = {form: {getValues: () => onScreen, setValue}, ledger: {read: {document: stored}}} as unknown as ProtocolDocumentApi;

    writeFields(doc, [
      ['protocol_metadata.funding', 'Grant.'],
      ['protocol_metadata.planned_ai_use', 'None.'],
    ]);

    expect(setValue.mock.calls.map(([key]) => key)).toEqual(['protocol_metadata.funding']);
  });
});
