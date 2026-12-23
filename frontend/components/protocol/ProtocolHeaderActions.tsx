import {Copy, Download, History, ListTodo, MoreHorizontal, Save, type LucideIcon} from 'lucide-react';
import {useRef, useState} from 'react';
import {toast} from 'sonner';

import {SaveDialog} from '@/components/protocol/SaveDialog';
import {VersionsDialog} from '@/components/protocol/VersionsDialog';
import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {CLASH_FIRST_BUTTON_ID, CLASH_NOTICE_ID, focusVersionsControl, isShown, MORE_BUTTON_ID, VERSIONS_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import {useGoToField, useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, isStarting, openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {applyEdits, isFieldKey, openNeeds, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {editsIn} from '@/lib/protocol/ledger';
import {prosperoMarkdown, protocolFilename} from '@/lib/protocol/prosperoMarkdown';
import {cn} from '@/lib/utils';

const SAVE_BUTTON_ID = 'protocol-save-button';
const MISSING_TOTAL_ID = 'protocol-missing-total';

const focusSave = () => document.getElementById(SAVE_BUTTON_ID)?.focus();

/*
 * Where the bar folds (container `headerbar`, the top bar's own width; measured with a 62-character
 * project name and unsaved edits). Above 48rem the right half of the bar is half the free width.
 * Versions is drawn as a button from 68rem (1,088px), where about 30px stay free beside the view
 * pills; below it Versions is an item of the menu. One more labelled button fits from 88rem. The Save
 * label comes from 52rem for the same reason. On a small phone the view menu takes the missing total's
 * room: below 25rem the total is the first item of the menu, and "Nothing missing" is drawn from 30rem.
 * Copy and Export are in the menu at every width. Tailwind needs the class names written out in full,
 * so these widths are repeated below: change them together.
 */

/** One action of the bar: a menu item, or a button and a menu item in turn (Versions). */
export interface HeaderAction {
  id: string;
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
}

/**
 * The page's actions in the top bar slot, and the two dialogs they open. Left to right: what is
 * missing, Versions, the More actions menu (Copy for PROSPERO, Export, and the missing total and
 * Versions where the bar has no room for their buttons), Save while there are unsaved edits.
 */
export function ProtocolHeaderActions({doc, projectName}: {doc: ProtocolDocumentApi; projectName: string}) {
  const {can_edit: canEdit, version} = doc.ledger.read;
  const dirty = useProtocolFact(doc, isDirty);
  const clashing = useProtocolFact(doc, openClashKeys) !== '';
  const starting = useProtocolFact(doc, isStarting) && canEdit;
  const left = useProtocolFact(doc, (edits, ledger) => openNeeds(edits, ledger.read).length);
  const total = left > 0 ? fillCopy(t('protocol', 'outlineLeft'), {n: left}) : t('protocol', 'headerNothingMissing');
  const goTo = useGoToField();
  const [saveOpen, setSaveOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const saveOutcome = useRef<SaveOutcome | null>(null);
  // The menu is portaled out of the bar, so no container query reaches it: whether a control is
  // drawn is read from the page when the menu opens, and the menu offers it only if it is not.
  const [versionsFolded, setVersionsFolded] = useState(false);
  const [missingFolded, setMissingFolded] = useState(false);
  const choseMissing = useRef(false);
  const measureFolded = (open: boolean) => {
    if (!open) return;
    const folded = (id: string) => {
      const control = document.getElementById(id);
      return !control || !isShown(control);
    };
    setVersionsFolded(folded(VERSIONS_BUTTON_ID));
    setMissingFolded(folded(MISSING_TOTAL_ID));
  };

  /** The text as it is on screen: the loaded document with what is typed on top. */
  const textOnScreen = () =>
    prosperoMarkdown(applyEdits(doc.ledger.read.document, editsIn(doc.form.getValues(), doc.ledger)), doc.ledger.read.labels, projectName);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(textOnScreen());
      toast.success(t('protocol', 'copiedSuccess'));
    } catch {
      toast.error(t('protocol', 'copiedError'));
    }
  };
  const exportFile = () => {
    const url = URL.createObjectURL(new Blob([textOnScreen()], {type: 'text/markdown;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = protocolFilename(projectName);
    link.click();
    URL.revokeObjectURL(url);
    toast.success(t('protocol', 'exportedSuccess'));
  };
  const goToFirstMissing = () => {
    const first = openNeeds(editsIn(doc.form.getValues(), doc.ledger), doc.ledger.read).find((need) => isFieldKey(need.key));
    if (first) goTo(first.key as ProtocolFieldKey);
  };
  const goToFirstError = useGoToFirstError(doc);
  const save = async () => {
    if (await doc.validate()) setSaveOpen(true);
    else goToFirstError();
  };

  const versions: HeaderAction | null =
    version === null && starting
      ? null
      : {
          id: 'versions',
          label: version === null ? t('protocol', 'versionsButton') : fillCopy(t('protocol', 'versionsButtonAt'), {n: version}),
          icon: History,
          onSelect: () => setVersionsOpen(true),
        };
  const menu: HeaderAction[] = starting
    ? []
    : [
        {id: 'copy', label: t('protocol', 'copyProspero'), icon: Copy, onSelect: () => void copy()},
        {id: 'export', label: t('protocol', 'exportProspero'), icon: Download, onSelect: exportFile},
      ];

  useSetHeaderActions(
    <div className="flex items-center gap-1.5">
      {!starting &&
        (left > 0 && canEdit ? (
          <Button id={MISSING_TOTAL_ID} variant="ghost" size="sm" className="hidden @[25rem]/headerbar:inline-flex" onClick={goToFirstMissing}>
            {total}
          </Button>
        ) : (
          <span
            id={MISSING_TOTAL_ID}
            className={cn('hidden whitespace-nowrap px-2 text-[13px] text-muted-foreground', left > 0 ? '@[25rem]/headerbar:inline' : '@[30rem]/headerbar:inline')}>
            {total}
          </span>
        ))}
      {versions && (
        <Button id={VERSIONS_BUTTON_ID} variant="ghost" size="sm" className="hidden @[68rem]/headerbar:inline-flex" onClick={versions.onSelect}>
          <History className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
          {versions.label}
        </Button>
      )}
      {(menu.length > 0 || versions) && (
        <DropdownMenu onOpenChange={measureFolded}>
          <DropdownMenuTrigger asChild>
            <Button id={MORE_BUTTON_ID} variant="ghost" size="sm" aria-label={t('protocol', 'headerMore')}>
              <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              if (!choseMissing.current) return;
              choseMissing.current = false;
              // The field takes the focus, not the menu button. Moved only now: the open menu would take it back.
              event.preventDefault();
              goToFirstMissing();
            }}>
            {!starting &&
              left > 0 &&
              missingFolded &&
              (canEdit ? (
                <DropdownMenuItem
                  onSelect={() => {
                    choseMissing.current = true;
                  }}
                  className="text-[13px] [@media(pointer:coarse)]:min-h-11">
                  <ListTodo className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                  {total}
                </DropdownMenuItem>
              ) : (
                // Nothing to go and do, but an item all the same: a label is skipped by the arrow keys.
                <DropdownMenuItem
                  onSelect={(event) => event.preventDefault()}
                  className="text-[13px] text-muted-foreground [@media(pointer:coarse)]:min-h-11">
                  <ListTodo className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                  {total}
                </DropdownMenuItem>
              ))}
            {menu.map(({id, label, icon: Icon, onSelect}) => (
              <DropdownMenuItem key={id} onSelect={onSelect} className="text-[13px] [@media(pointer:coarse)]:min-h-11">
                <Icon className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                {label}
              </DropdownMenuItem>
            ))}
            {/* Where the bar has room for Versions the item is not offered twice. */}
            {versions && versionsFolded && (
              <DropdownMenuItem onSelect={versions.onSelect} className="text-[13px] [@media(pointer:coarse)]:min-h-11">
                <History className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                {versions.label}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {canEdit && dirty && (
        <Button
          id={SAVE_BUTTON_ID}
          size="sm"
          className="shrink-0"
          disabled={doc.saving || clashing}
          aria-describedby={clashing ? CLASH_NOTICE_ID : undefined}
          onClick={() => void save()}>
          <Save className="h-3.5 w-3.5 @[52rem]/headerbar:mr-1.5" strokeWidth={1.5} aria-hidden="true" />
          <span className="sr-only @[52rem]/headerbar:not-sr-only">{t('common', 'save')}</span>
        </Button>
      )}
    </div>,
  );

  return (
    <>
      <SaveDialog
        doc={doc}
        open={saveOpen}
        onOpenChange={setSaveOpen}
        onOutcome={(outcome) => {
          saveOutcome.current = outcome;
        }}
        onCloseAutoFocus={(event) => {
          const outcome = saveOutcome.current;
          saveOutcome.current = null;
          if (outcome === 'invalid') {
            event.preventDefault();
            // A refusal that names no field of the page leaves nowhere to go: back to Save.
            if (!goToFirstError()) focusSave();
          } else if (outcome === 'clash') {
            event.preventDefault();
            const banner = document.getElementById(CLASH_FIRST_BUTTON_ID);
            if (banner) banner.focus();
            else focusSave();
          } else if (!document.getElementById(SAVE_BUTTON_ID)) {
            // Saved or discarded: the Save button went with the edits.
            event.preventDefault();
            focusVersionsControl();
          } else {
            // Cancelled: the dialog has no trigger of its own to give focus back to.
            event.preventDefault();
            focusSave();
          }
        }}
      />
      <VersionsDialog doc={doc} open={versionsOpen} onOpenChange={setVersionsOpen} />
    </>
  );
}
