import {Check, Copy, Download, History, ListTodo, MoreHorizontal, Plug, Save, type LucideIcon} from 'lucide-react';
import {useRef, useState, type ReactNode} from 'react';
import {useSearchParams} from 'react-router';
import {toast} from 'sonner';

import {ConnectAgentDialog} from '@/components/protocol/ConnectAgentDialog';
import {SaveDialog} from '@/components/protocol/SaveDialog';
import {VersionsDialog} from '@/components/protocol/VersionsDialog';
import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useSetHeaderActions} from '@/contexts/HeaderActionsContext';
import {
  CLASH_FIRST_BUTTON_ID,
  CLASH_NOTICE_ID,
  CONNECT_BUTTON_ID,
  focusConnectControl,
  focusVersionsControl,
  isShown,
  MORE_BUTTON_ID,
  VERSIONS_BUTTON_ID,
} from '@/hooks/protocol/headerFocus';
import {useGoToField, useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, isStarting, openClashKeys, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useMyOAuthConnections} from '@/hooks/user/useOAuthConnections';
import {t} from '@/lib/copy';
import {applyEdits, isFieldKey, isToRegister, openNeeds, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {waitingSlots} from '@/lib/protocol/frames';
import {editsIn} from '@/lib/protocol/ledger';
import {connectionAccess} from '@/lib/mcp/agentConnection';
import {prosperoMarkdown, protocolFilename} from '@/lib/protocol/prosperoMarkdown';
import {cn} from '@/lib/utils';

const SAVE_BUTTON_ID = 'protocol-save-button';
const MISSING_TOTAL_ID = 'protocol-missing-total';

const focusSave = () => document.getElementById(SAVE_BUTTON_ID)?.focus();

/*
 * Where the bar folds (container `headerbar`, the top bar's own width; measured with a 62-character
 * project name and unsaved edits). Above 48rem the right half of the bar is half the free width.
 * The missing total, Connect AI agent and Versions are buttons where they fit and items of More
 * actions below that. Connect has its words from 70rem. Versions joins it from 90rem, or from
 * 68rem for a member who has no Connect. The Save label comes from 52rem. On a small phone the
 * missing total would crowd the section name: below 25rem it is in the menu, and "Nothing missing" is drawn from 30rem. Copy and Export are in the menu at every
 * width. Tailwind needs the class names written out in full, so these widths are repeated below:
 * change them together.
 */

/** One action of the bar: a menu item, or a button and a menu item in turn. */
export interface HeaderAction {
  id: string;
  label: string;
  /** Painted on the button in place of `label`, which stays its name and the menu item's words. */
  short?: string;
  icon: LucideIcon;
  onSelect: () => void;
}

/** A button of the bar that becomes an item of More actions where there is no room for it. */
interface Foldable {
  action: HeaderAction;
  buttonId: string;
  button: ReactNode;
  /** An item that only informs: muted, and choosing it does nothing. */
  inert?: boolean;
}

function LabelledButton({action: {label, short, icon: Icon, onSelect}, id, className}: {action: HeaderAction; id: string; className: string}) {
  return (
    <Button id={id} variant="ghost" size="sm" className={className} aria-label={short && label} onClick={onSelect}>
      <Icon className="mr-1.5 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
      {short ?? label}
    </Button>
  );
}

const ITEM = 'text-[13px] [@media(pointer:coarse)]:min-h-11';

/**
 * The page's actions in the top bar slot, and the three dialogs they open. Left to right: what is
 * missing, Connect AI agent (who can edit), Versions, the More actions menu (what the bar has no
 * room for, then Copy for PROSPERO and Export), Save while there are unsaved edits.
 */
export function ProtocolHeaderActions({doc, projectName}: {doc: ProtocolDocumentApi; projectName: string}) {
  const {can_edit: canEdit, version} = doc.ledger.read;
  const dirty = useProtocolFact(doc, isDirty);
  const clashing = useProtocolFact(doc, openClashKeys) !== '';
  const starting = useProtocolFact(doc, isStarting) && canEdit;
  // Of the protocol only: what is left to register is said by its section.
  const left = useProtocolFact(doc, (edits, ledger) => openNeeds(edits, ledger.read).filter((need) => !isToRegister(need)).length);
  const total = left > 0 ? fillCopy(t('protocol', 'outlineLeft'), {n: left}) : t('protocol', 'headerNothingMissing');
  const goTo = useGoToField();
  const [saveOpen, setSaveOpen] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const saveOutcome = useRef<SaveOutcome | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  // In the address, so that other places of the page can open it. Only for who can edit.
  const connectOpen = canEdit && searchParams.get('connect') === 'agent';
  // Opened from the bar, the focus goes back to it; else to whatever opened it.
  const [openedHere, setOpenedHere] = useState(false);
  const setConnectOpen = (open: boolean) =>
    setSearchParams(
      (params) => {
        const next = new URLSearchParams(params);
        if (open) next.set('connect', 'agent');
        else next.delete('connect');
        return next;
      },
      {replace: true},
    );
  // Live: a connection revoked or expired elsewhere must not stay "Connected".
  const connections = useMyOAuthConnections({enabled: canEdit, live: true});
  // What a failed read leaves behind is not claimed: it may no longer be true.
  const access = !connections.isError && connections.data !== undefined ? connectionAccess(connections.data) : null;
  const connected = access?.kind === 'edit';
  // The menu is portaled out of the bar, so no container query reaches it: whether a control is
  // drawn is read from the page when the menu opens, and the menu offers it only if it is not.
  const [folded, setFolded] = useState<string[]>([]);
  const choseMissing = useRef(false);

  /** The text as it is on screen: the loaded document with what is typed on top. */
  const documentOnScreen = () => applyEdits(doc.ledger.read.document, editsIn(doc.form.getValues(), doc.ledger));
  const textOnScreen = () => prosperoMarkdown(documentOnScreen(), doc.ledger.read.labels, projectName, waitingSlots(doc.ledger.read));

  const copy = async () => {
    const copied = documentOnScreen().review_type === 'scoping' ? t('protocolFrames', 'copiedScoping') : t('protocol', 'copiedSuccess');
    try {
      await navigator.clipboard.writeText(textOnScreen());
      toast.success(copied);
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
    const first = openNeeds(editsIn(doc.form.getValues(), doc.ledger), doc.ledger.read).find(
      (need) => !isToRegister(need) && isFieldKey(need.key),
    );
    if (first) goTo(first.key as ProtocolFieldKey);
  };
  const goToFirstError = useGoToFirstError(doc);
  const save = async () => {
    if (await doc.validate()) setSaveOpen(true);
    else goToFirstError();
  };

  const missing: HeaderAction = {
    id: 'missing',
    label: total,
    icon: ListTodo,
    // As an item it waits for the menu to close: see `onCloseAutoFocus` below.
    onSelect: goToFirstMissing,
  };
  const connect: HeaderAction = {
    id: 'connect',
    label: t('connectedApps', connected ? 'agentConnectedName' : 'agentButton'),
    short: connected ? t('connectedApps', 'agentConnected') : undefined,
    icon: connected ? Check : Plug,
    onSelect: () => {
      setOpenedHere(true);
      setConnectOpen(true);
    },
  };
  const hasVersions = version !== null || !starting;
  const versions: HeaderAction = {
    id: 'versions',
    label: version === null ? t('protocol', 'versionsButton') : fillCopy(t('protocol', 'versionsButtonAt'), {n: version}),
    icon: History,
    onSelect: () => setVersionsOpen(true),
  };
  const versionsClass = canEdit ? 'hidden @[90rem]/headerbar:inline-flex' : 'hidden @[68rem]/headerbar:inline-flex';
  // In the order of the bar, which is the order of the menu too.
  const foldable: Foldable[] = [
    ...(!starting && left > 0
      ? [
          {
            action: missing,
            buttonId: MISSING_TOTAL_ID,
            inert: !canEdit,
            button: canEdit ? (
              <Button key={MISSING_TOTAL_ID} id={MISSING_TOTAL_ID} variant="ghost" size="sm" className="hidden @[25rem]/headerbar:inline-flex" onClick={goToFirstMissing}>
                {total}
              </Button>
            ) : (
              <span key={MISSING_TOTAL_ID} id={MISSING_TOTAL_ID} className="hidden whitespace-nowrap px-2 text-[13px] text-muted-foreground @[25rem]/headerbar:inline">
                {total}
              </span>
            ),
          },
        ]
      : []),
    ...(canEdit
      ? [
          {
            action: connect,
            buttonId: CONNECT_BUTTON_ID,
            button: <LabelledButton key={CONNECT_BUTTON_ID} action={connect} id={CONNECT_BUTTON_ID} className="hidden @[70rem]/headerbar:inline-flex" />,
          },
        ]
      : []),
    ...(hasVersions
      ? [{action: versions, buttonId: VERSIONS_BUTTON_ID, button: <LabelledButton key={VERSIONS_BUTTON_ID} action={versions} id={VERSIONS_BUTTON_ID} className={versionsClass} />}]
      : []),
  ];
  const measureFolded = (open: boolean) => {
    if (!open) return;
    setFolded(
      foldable
        .map(({buttonId}) => buttonId)
        .filter((id) => {
          const control = document.getElementById(id);
          return !control || !isShown(control);
        }),
    );
  };
  const menu: HeaderAction[] = starting
    ? []
    : [
        {id: 'copy', label: t('protocol', 'copyProspero'), icon: Copy, onSelect: () => void copy()},
        {id: 'export', label: t('protocol', 'exportProspero'), icon: Download, onSelect: exportFile},
      ];

  useSetHeaderActions(
    <div className="flex items-center gap-1.5">
      {!starting && left === 0 && (
        <span className="hidden whitespace-nowrap px-2 text-[13px] text-muted-foreground @[30rem]/headerbar:inline">{total}</span>
      )}
      {foldable.map(({button}) => button)}
      <DropdownMenu onOpenChange={measureFolded}>
        <DropdownMenuTrigger asChild>
          {/* On the start box there is no Copy or Export: the button goes once the rest is drawn. */}
          <Button
            id={MORE_BUTTON_ID}
            variant="ghost"
            size="sm"
            className={cn(starting && (hasVersions ? '@[90rem]/headerbar:hidden' : '@[70rem]/headerbar:hidden'))}
            aria-label={t('protocol', 'headerMore')}>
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
          {[...foldable.filter(({buttonId}) => folded.includes(buttonId)), ...menu.map((action) => ({action, inert: false}))].map(
            ({action: {id, label, icon: Icon, onSelect}, inert}) => (
              // An inert item all the same: a label is skipped by the arrow keys.
              <DropdownMenuItem
                key={id}
                onSelect={(event) => {
                  if (inert) event.preventDefault();
                  else if (id === missing.id) choseMissing.current = true;
                  else onSelect();
                }}
                className={cn(ITEM, inert && 'text-muted-foreground')}>
                <Icon className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
                {label}
              </DropdownMenuItem>
            ),
          )}
        </DropdownMenuContent>
      </DropdownMenu>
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
      <ConnectAgentDialog
        project={{id: doc.projectId, name: projectName}}
        open={connectOpen}
        onOpenChange={setConnectOpen}
        onCloseAutoFocus={(event) => {
          if (!openedHere) return;
          setOpenedHere(false);
          event.preventDefault();
          focusConnectControl();
        }}
      />
    </>
  );
}
