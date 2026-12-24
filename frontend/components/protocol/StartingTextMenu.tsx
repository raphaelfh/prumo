import {useRef} from 'react';
import {toast} from 'sonner';

import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useGoToField} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {listItems, readValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {insertion, shownType, startingTexts, type StartingField, type StartingText} from '@/lib/protocol/startingTexts';

const OTHER_SOURCES: ProtocolFieldKey = 'protocol_metadata.other_id_methods';
const ITEM = 'flex-col items-start justify-center text-[13px] [@media(pointer:coarse)]:min-h-11';

/** What was added to Databases; a text put into a text field needs no word. */
function tellAdded(added: string[], otherToo: boolean, shortcut: boolean, listed: string[]) {
  const names = {items: added.join(', ')};
  const message = !added.length
    ? t('protocolTexts', 'addedOther')
    : fillCopy(t('protocolTexts', otherToo ? 'addedItemsAndOther' : 'addedItems'), names);
  const more = shortcut && listItems(listed).length > 2;
  toast.success(message, more ? {description: t('protocolTexts', 'moreThanTwo')} : undefined);
}

/** "Insert a starting text" of one field. It writes to the form only, and only when an option is chosen. */
export function StartingTextMenu({doc, fieldKey, label}: {doc: ProtocolDocumentApi; fieldKey: StartingField; label: string}) {
  // The type as it is on screen, so the menu follows one just chosen and not yet saved.
  const type = useProtocolFact(doc, (edits, ledger) => shownType(edits, ledger.read));
  const {options, more} = startingTexts(fieldKey, type);
  const goTo = useGoToField();
  /** Where the focus goes once the menu has closed; without it, back to the button. */
  const after = useRef<(() => void) | null>(null);

  const choose = (option: StartingText) => {
    const result = insertion(fieldKey, option, doc.form.getValues());
    if (result.kind === 'present') return void toast.info(t('protocolTexts', 'present'));
    if (result.kind === 'refused') {
      return void toast.error(fillCopy(t('protocolTexts', 'refused'), {reason: result.reason}));
    }
    const {edits, added, select} = result;
    for (const [key, value] of Object.entries(edits) as [ProtocolFieldKey, FieldValue][]) {
      doc.form.setValue(key, value, {shouldDirty: true, shouldTouch: true, shouldValidate: true});
    }
    if (option.items) {
      const listed = readValue(doc.form.getValues(), fieldKey) as string[];
      tellAdded(added, OTHER_SOURCES in edits, Boolean(option.text), listed);
    }
    if (select) after.current = () => goTo(select.key, select.range);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="xs" className="ml-auto">
          {t('protocolTexts', 'insert')}
          <span className="sr-only">: {label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-72"
        // Here the menu is gone, and the field is drawn with its new text.
        onCloseAutoFocus={(event) => {
          const run = after.current;
          if (!run) return;
          after.current = null;
          event.preventDefault();
          run();
        }}
      >
        <DropdownMenuLabel className="text-[13px] font-normal text-muted-foreground">
          {t('protocolTexts', fieldKey === 'protocol_metadata.databases' ? 'menuHintItems' : 'menuHint')}
        </DropdownMenuLabel>
        {options.map((option) => (
          <DropdownMenuItem key={option.label} className={ITEM} onSelect={() => choose(option)}>
            <span>{t('protocolTexts', option.label)}</span>
            {option.note && <span className="text-muted-foreground">{t('protocolTexts', option.note)}</span>}
          </DropdownMenuItem>
        ))}
        {more && (
          <DropdownMenuItem className={ITEM} onSelect={() => (after.current = () => goTo('review_type'))}>
            {t('protocolTexts', 'chooseType')}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
