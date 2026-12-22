import {fieldId, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {scrollIntoPane} from '@/lib/runs/paneScroll';

/** Brings a field into view, in the pane that scrolls, and puts the cursor in it. */
export function useGoToField(): (key: ProtocolFieldKey) => void {
  return (key) => {
    const field = document.getElementById(fieldId(key));
    if (!field) return;
    scrollIntoPane(field, 'center');
    field.focus({preventScroll: true});
  };
}
