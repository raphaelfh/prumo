import {Copy, Download, History, MoreHorizontal, Save, type LucideIcon} from 'lucide-react';
import {useRef, useState} from 'react';
import {toast} from 'sonner';

import {SaveDialog} from '@/components/protocol/SaveDialog';
import {VersionsDialog} from '@/components/protocol/VersionsDialog';
import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {CLASH_FIRST_BUTTON_ID, focusVersionsControl, MORE_BUTTON_ID, VERSIONS_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import {useGoToField, useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, isStarting, openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {applyEdits, isFieldKey, openNeeds, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {editsIn} from '@/lib/protocol/ledger';
import {prosperoMarkdown, protocolFilename} from '@/lib/protocol/prosperoMarkdown';

const SAVE_BUTTON_ID = 'protocol-save-button';

/*
 * Where the bar folds (container `headerbar`, the top bar's own width; measured with a 62-character
 * project name and unsaved edits). Above 48rem the right half of the bar is half the free width.
 * Versions is drawn as a button from 68rem (1,088px), where about 150px stay free for one more
 * button; below it Versions is an item of the menu. The Save label comes from 52rem for the same
 * reason. Copy and Export are in the menu at every width. Tailwind needs the class names written out
 * in full, so these widths are repeated below: change them together.
 */


/** One action, drawn twice: as a button beside the total, and as an item of the phone menu. */
export interface HeaderAction {
  id: string;
  label: string;
  icon: LucideIcon;
  onSelect: () => void;
}

/**
 * The page's actions in the top bar slot, and the two dialogs they open. Left to right: what is
 * missing, Copy for PROSPERO, Export, Versions, Save. Below the header's 48rem the middle three fold
 * into one menu; only one of the two forms is displayed.
 */
export function ProtocolHeaderActions({doc, projectName}: {doc: ProtocolDocumentApi; projectName: string}) {
  const {can_edit: canEdit, version} = doc.ledger.read;
  const dirty = useProtocolFact(doc, isDirty);
  const clashing = useProtocolFact(doc, openClashKeys) !== '';
  const starting = useProtocolFact(doc, isStarting) && canEdit;
  const left = useProtocolFact(doc, (edits, ledger) => openNeeds(edits, ledger.read).length);
  const goTo = useGoToField();
  const [saveOpen, setSaveOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const saveOutcome = useRef<SaveOutcome | null>(null);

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
          label: version === null ? t('protocol', 'versionsButton') : t('protocol', 'versionsButtonAt').replace('{{n}}', String(version)),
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
        (left > 0 ? (
          <Button variant="ghost" size="sm" onClick={goToFirstMissing}>
            {t('protocol', 'outlineLeft').replace('{{n}}', String(left))}
          </Button>
        ) : (
          <span className="px-2 text-[13px] text-muted-foreground">{t('protocol', 'headerNothingMissing')}</span>
        ))}
      {versions && (
        <Button id={VERSIONS_BUTTON_ID} variant="ghost" size="sm" className="hidden @[68rem]/headerbar:inline-flex" onClick={versions.onSelect}>
          <History className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
          {versions.label}
        </Button>
      )}
      {(menu.length > 0 || versions) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button id={MORE_BUTTON_ID} variant="ghost" size="sm" aria-label={t('protocol', 'headerMore')}>
              <MoreHorizontal className="h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {menu.map(({id, label, icon: Icon, onSelect}) => (
              <DropdownMenuItem key={id} onSelect={onSelect} className="text-[13px]">
                <Icon className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                {label}
              </DropdownMenuItem>
            ))}
            {/* Where the bar has room for Versions the item is not offered twice. */}
            {versions && (
              <DropdownMenuItem onSelect={versions.onSelect} className="text-[13px] @[68rem]/headerbar:hidden">
                <History className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                {versions.label}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {canEdit && dirty && (
        <Button id={SAVE_BUTTON_ID} size="sm" className="shrink-0" disabled={doc.saving || clashing} onClick={() => void save()}>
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
            goToFirstError();
          } else if (outcome === 'clash') {
            event.preventDefault();
            document.getElementById(CLASH_FIRST_BUTTON_ID)?.focus();
          } else if (!document.getElementById(SAVE_BUTTON_ID)) {
            // Saved or discarded: the Save button went with the edits.
            event.preventDefault();
            focusVersionsControl();
          }
        }}
      />
      <VersionsDialog doc={doc} open={versionsOpen} onOpenChange={setVersionsOpen} />
    </>
  );
}
