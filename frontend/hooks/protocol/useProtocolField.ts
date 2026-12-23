import {useController} from 'react-hook-form';

import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {readValue, sameValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';

export interface ProtocolFieldState<V extends FieldValue> {
  value: V;
  setValue(value: V): void;
  onBlur(): void;
  /** The text differs from the one last read. */
  edited: boolean;
  /** The stored text still comes from an AI draft and nobody has changed it. */
  aiDraft: boolean;
  error?: string;
}

/** One field of the page. Lists and the stage are one value each: always replaced whole. */
export function useProtocolField<V extends FieldValue>(
  doc: ProtocolDocumentApi,
  key: ProtocolFieldKey,
): ProtocolFieldState<V> {
  const {field, fieldState} = useController({control: doc.form.control, name: key, exact: true});
  const value = field.value as V;
  const {ledger} = doc;
  const chosen = [...ledger.clashes, ...ledger.kept].some((entry) => entry.key === key);
  const edited = chosen || !sameValue(value, readValue(ledger.read.document, key), key);
  return {
    value,
    setValue: (next) => field.onChange(next),
    onBlur: field.onBlur,
    edited,
    aiDraft: !edited && ledger.read.ai_fields.includes(key),
    error: fieldState.error?.message,
  };
}
