/**
 * The header's Export menu, for every member: the Word file of the saved protocol, and Copy for
 * PROSPERO and Export .md of the text on screen.
 */
import {Copy, Download, FileDown, FileText, Loader2} from 'lucide-react';
import {useState} from 'react';
import {createPortal} from 'react-dom';
import {toast} from 'sonner';

import {useWordDownload} from '@/components/protocol/export/useWordDownload';
import {WordDialog} from '@/components/protocol/export/WordDialog';
import type {Fold} from '@/components/protocol/headerAction';
import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {EXPORT_BUTTON_ID} from '@/hooks/protocol/headerFocus';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {isDirty, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {triggerDownload} from '@/lib/download';
import {applyEdits} from '@/lib/protocol/fields';
import {waitingSlots} from '@/lib/protocol/frames';
import {editsIn} from '@/lib/protocol/ledger';
import {prosperoMarkdown, protocolFilename} from '@/lib/protocol/prosperoMarkdown';
import {cn} from '@/lib/utils';

const ITEM = 'text-[13px] [@media(pointer:coarse)]:min-h-11';

interface ExportMenuProps {
  doc: ProtocolDocumentApi;
  projectName: string;
  /** Where the button gets its word: by what else is in the bar. */
  fold: Fold;
}

export function ExportMenu({doc, projectName, fold}: ExportMenuProps) {
  const dirty = useProtocolFact(doc, isDirty);
  const {pending, failure, start, clear} = useWordDownload(doc.projectId, projectName);
  const [asking, setAsking] = useState(false);
  const label = t('protocolExport', 'button');

  /** The text as it is on screen: the loaded document with what is typed on top. */
  const documentOnScreen = () => applyEdits(doc.ledger.read.document, editsIn(doc.form.getValues(), doc.ledger));
  const textOnScreen = () => prosperoMarkdown(documentOnScreen(), doc.ledger.read.labels, projectName, waitingSlots(doc.ledger.read));

  const copy = async () => {
    const copied = documentOnScreen().review_type === 'scoping' ? t('protocolFrames', 'copiedScoping') : t('protocolExport', 'copied');
    try {
      await navigator.clipboard.writeText(textOnScreen());
      toast.success(copied);
    } catch {
      toast.error(t('protocolExport', 'copyFailed'));
    }
  };
  const exportFile = () => {
    triggerDownload(new Blob([textOnScreen()], {type: 'text/markdown;charset=utf-8'}), protocolFilename(projectName));
    toast.success(t('protocolExport', 'mdDone'));
  };

  const Icon = pending ? Loader2 : Download;
  return (
    <>
      {/* `aria-live` too: an open menu or dialog hides everything else but live regions. Outside the
          bar's row, so that the row is hidden as a whole, with whatever appears in it later. */}
      {createPortal(
        <span role="status" aria-live="polite" className="sr-only">
          {pending ? t('protocolExport', 'preparing') : ''}
        </span>,
        document.body,
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button id={EXPORT_BUTTON_ID} variant="ghost" size="sm" title={label} aria-label={label}>
            <Icon
              className={cn('h-3.5 w-3.5', fold.icon, pending && 'animate-spin motion-reduce:animate-none')}
              strokeWidth={1.5}
              aria-hidden="true"
            />
            <span className={fold.words}>{label}</span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {/* Only an API that can make the file says so. */}
          {doc.ledger.read.word && (
            <DropdownMenuItem className={ITEM} disabled={pending} onSelect={() => (dirty ? setAsking(true) : start())}>
              <FileText className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
              {t('protocolExport', 'word')}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem className={ITEM} onSelect={() => void copy()}>
            <Copy className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            {t('protocolExport', 'copyProspero')}
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} onSelect={exportFile}>
            <FileDown className="mr-2 h-3.5 w-3.5" strokeWidth={1.5} aria-hidden="true" />
            {t('protocolExport', 'exportMd')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <WordDialog
        asking={asking}
        failure={failure}
        onDownload={() => {
          setAsking(false);
          start();
        }}
        onRetry={(event) => {
          // Edits typed since the first press: ask before the request.
          if (!dirty) {
            start();
            return;
          }
          event.preventDefault();
          clear();
          setAsking(true);
        }}
        onClose={() => {
          setAsking(false);
          clear();
        }}
      />
    </>
  );
}
