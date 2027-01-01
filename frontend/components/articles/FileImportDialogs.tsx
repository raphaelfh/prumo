/**
 * The two dialogs that import a file, as one way in: a PubMed file picked in the
 * RIS dialog opens in the PubMed one, and a RIS file the other way round, without
 * asking for the file again. The caller says which one is open.
 */
import {useEffect, useRef, useState, type ComponentProps} from 'react';

import type {ImportMethod} from '@/components/articles/ImportMenu';
import {PubMedImportDialog} from '@/components/articles/PubMedImportDialog';
import {RISImportDialog} from '@/components/articles/RISImportDialog';
import {usePubmedImportRuns} from '@/stores/pubmedImportRuns';

export type FileImportMethod = Exclude<ImportMethod, 'zotero'>;

type RisDialogProps = ComponentProps<typeof RISImportDialog>;

interface FileImportDialogsProps
  extends Pick<
    RisDialogProps,
    'projectId' | 'onImportComplete' | 'forSearch' | 'onSearch' | 'onAnswerLost' | 'onCloseAutoFocus'
  > {
  method: FileImportMethod | null;
  onMethodChange: (method: FileImportMethod | null) => void;
  /** A PubMed import was queued. */
  onPubmedStarted?: () => void;
}

export function FileImportDialogs({
  method,
  onMethodChange,
  onPubmedStarted,
  onCloseAutoFocus,
  projectId,
  forSearch,
  ...ris
}: FileImportDialogsProps) {
  const [handed, setHanded] = useState<{to: FileImportMethod; file: File} | null>(null);
  const clearRun = usePubmedImportRuns((state) => state.clear);

  const handOver = (to: FileImportMethod, file: File) => {
    // An import that is over was told and loaded: it does not stand in the way of this file.
    if (to === 'pubmed' && usePubmedImportRuns.getState().runs[projectId]?.settled) clearRun(projectId);
    setHanded({to, file});
    onMethodChange(to);
  };
  const close = () => {
    setHanded(null);
    onMethodChange(null);
  };

  // The dialog a file left closes too, and must not take the focus from the one that opened.
  const shown = useRef(method);
  useEffect(() => {
    shown.current = method;
  }, [method]);
  const closeAutoFocus = (event: Event) => {
    if (shown.current === null) onCloseAutoFocus?.(event);
    else event.preventDefault();
  };
  const fileFor = (to: FileImportMethod) => (handed?.to === to ? handed.file : null);

  return (
    <>
      {/* Mounted only while open: it is dated the day it opens. */}
      {method === 'pubmed' && (
        <PubMedImportDialog
          open
          onOpenChange={(open) => !open && close()}
          onCloseAutoFocus={closeAutoFocus}
          projectId={projectId}
          file={fileFor('pubmed')}
          forSearch={forSearch}
          onRisFile={(file) => handOver('ris', file)}
          onStarted={onPubmedStarted}
        />
      )}
      {/* Always mounted: an import that stopped goes on when it opens again. */}
      <RISImportDialog
        {...ris}
        open={method === 'ris'}
        onOpenChange={(open) => !open && close()}
        onCloseAutoFocus={closeAutoFocus}
        projectId={projectId}
        file={fileFor('ris')}
        forSearch={forSearch}
        onPubmedFile={(file) => handOver('pubmed', file)}
      />
    </>
  );
}
