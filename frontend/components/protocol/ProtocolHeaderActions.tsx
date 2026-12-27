import {Check, History, ListTodo, MoreHorizontal, Plug, Save} from 'lucide-react';
import {useRef, useState} from 'react';
import {useSearchParams} from 'react-router';

import {ConnectAgentDialog} from '@/components/protocol/ConnectAgentDialog';
import {ExportMenu} from '@/components/protocol/export/ExportMenu';
import {useFinalActions} from '@/components/protocol/final/useFinalActions';
import {FOLD, LabelledButton, MENU_GONE, type Foldable, type HeaderAction} from '@/components/protocol/headerAction';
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
  MORE_BUTTON_ID,
  VERSIONS_BUTTON_ID,
} from '@/hooks/protocol/headerFocus';
import {useGoToField, useGoToFirstError} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi, SaveOutcome} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, openClashKeys, useProtocolFact, useStarting} from '@/hooks/protocol/useProtocolFacts';
import {useMyOAuthConnections} from '@/hooks/user/useOAuthConnections';
import {t} from '@/lib/copy';
import {isShown} from '@/lib/isShown';
import {isFieldKey, isToRegister, openNeeds, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {editsIn} from '@/lib/protocol/ledger';
import {connectionAccess} from '@/lib/mcp/agentConnection';
import {cn} from '@/lib/utils';

const SAVE_BUTTON_ID = 'protocol-save-button';
const MISSING_TOTAL_ID = 'protocol-missing-total';

const focusSave = () => document.getElementById(SAVE_BUTTON_ID)?.focus();

/*
 * Where the bar folds (container `headerbar`, the top bar's own width). Connect AI agent and
 * Versions are buttons from 27.5rem (440px), Mark as final and Record amendment from 30.75rem (492px),
 * and items of More actions below that (`DRAWN`). Export is drawn at every width. Connect, Versions and
 * Export have words from where the whole bar fits (`FOLD`, by what the final mark adds), Save from
 * 46.25rem in every state; below, the icon stays and `title` holds the words. The missing total is a
 * button from 37.5rem (600px) and the menu's first item below; "Nothing missing", the wider of the
 * two, is drawn from 38.75rem (620px). The final mark's label is drawn from 61.75rem (988px). More
 * actions goes once it would be empty: it holds Withdraw at every width, else what is still folded,
 * so it goes from the width of the last of those (`MENU_GONE`). Tailwind needs the class names
 * written out in full, so these widths are repeated below: change them together.
 */

const ITEM = 'text-[13px] [@media(pointer:coarse)]:min-h-11';

interface ProtocolHeaderActionsProps {
  doc: ProtocolDocumentApi;
  projectName: string;
  /** The view has a filled button of its own. */
  saveIsSecond: boolean;
  /** A new object each time the page asks to record an amendment, with what gets the focus back. */
  amendAsked: {opener: HTMLElement} | null;
}

/**
 * The page's actions in the top bar slot, and the dialogs they open. Left to right: what is
 * missing, Connect AI agent (who can edit), the final mark's label and Mark as final or Record amendment, Versions, the
 * Export menu (not on the start box), the More actions menu (what the bar has no room for, then
 * Withdraw final mark), Save while there are unsaved edits.
 */
export function ProtocolHeaderActions({doc, projectName, saveIsSecond, amendAsked}: ProtocolHeaderActionsProps) {
  const {can_edit: canEdit, version} = doc.ledger.read;
  const dirty = useProtocolFact(doc, isDirty);
  const clashing = useProtocolFact(doc, openClashKeys) !== '';
  const starting = useStarting(doc);
  // Of the protocol only: what is left to register is said by its section.
  const left = useProtocolFact(doc, (edits, ledger) => openNeeds(edits, ledger.read).filter((need) => !isToRegister(need)).length);
  const total = left > 0 ? fillCopy(t('protocol', 'outlineLeft'), {n: left}) : t('protocol', 'headerNothingMissing');
  const goTo = useGoToField(doc);
  const final = useFinalActions(doc, {goTo, unsaved: dirty, amendAsked});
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
  // In the order of the bar, which is the order of the menu too.
  const foldable: Foldable[] = [
    ...(!starting && left > 0
      ? [
          {
            action: missing,
            buttonId: MISSING_TOTAL_ID,
            inert: !canEdit,
            from: 37.5 as const,
            button: canEdit ? (
              <Button key={MISSING_TOTAL_ID} id={MISSING_TOTAL_ID} variant="ghost" size="sm" className="hidden @[37.5rem]/headerbar:inline-flex" onClick={goToFirstMissing}>
                {total}
              </Button>
            ) : (
              <span key={MISSING_TOTAL_ID} id={MISSING_TOTAL_ID} className="hidden whitespace-nowrap px-2 text-[13px] text-muted-foreground @[37.5rem]/headerbar:inline">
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
            from: 27.5 as const,
            button: <LabelledButton key={CONNECT_BUTTON_ID} action={connect} id={CONNECT_BUTTON_ID} fold={final.fold} />,
          },
        ]
      : []),
    ...final.foldable,
    ...(hasVersions
      ? [{action: versions, buttonId: VERSIONS_BUTTON_ID, from: 27.5 as const, button: <LabelledButton key={VERSIONS_BUTTON_ID} action={versions} id={VERSIONS_BUTTON_ID} fold={final.fold} />}]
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
  // With nothing of its own to hold, More actions goes once everything folded into it is drawn.
  const emptyMenuFrom =
    final.menu.length > 0 ? null : MENU_GONE[Math.max(...foldable.map(({from}) => from)) as keyof typeof MENU_GONE];

  useSetHeaderActions(
    <div className="flex items-center gap-1.5">
      {!starting && left === 0 && (
        <span className="hidden whitespace-nowrap px-2 text-[13px] text-muted-foreground @[38.75rem]/headerbar:inline">{total}</span>
      )}
      {foldable.map(({button}) => button)}
      {!starting && <ExportMenu doc={doc} projectName={projectName} fold={final.exportFold} />}
      <DropdownMenu onOpenChange={measureFolded}>
        <DropdownMenuTrigger asChild>
          <Button
            id={MORE_BUTTON_ID}
            variant="ghost"
            size="sm"
            className={cn(emptyMenuFrom)}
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
          {[...foldable.filter(({buttonId}) => folded.includes(buttonId)), ...final.menu.map((action) => ({action, inert: false}))].map(
            ({action: {id, label, icon: Icon, onSelect, disabled}, inert}) => (
              // An inert item all the same: a label is skipped by the arrow keys.
              <DropdownMenuItem
                key={id}
                disabled={disabled}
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
          variant={saveIsSecond ? 'outline' : 'default'}
          className="shrink-0"
          title={t('common', 'save')}
          disabled={doc.saving || clashing}
          aria-describedby={clashing ? CLASH_NOTICE_ID : undefined}
          onClick={() => void save()}>
          <Save className={cn('h-3.5 w-3.5', FOLD.save.icon)} strokeWidth={1.5} aria-hidden="true" />
          <span className={FOLD.save.words}>{t('common', 'save')}</span>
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
      {final.dialogs}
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
