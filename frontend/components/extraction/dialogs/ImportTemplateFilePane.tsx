// frontend/components/extraction/dialogs/ImportTemplateFilePane.tsx
/**
 * "Add from a file" — a prumo-template@1 JSON file becomes a NEW active
 * template. The browser parses JSON syntax only; the SERVER validates the
 * document, and its typed issue list (`details.errors`), or the message of any
 * other refusal, goes to the dialog, which shows it beside its footer (spec §6.2).
 */

import {useId, useState} from 'react';
import {Import, Loader2} from 'lucide-react';
import {toast} from 'sonner';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {TemplatePortableRefusal, importTemplateFromFile} from '@/services/templateImportService';

import type {TemplateProblem} from './ImportTemplateProblem';

/** A real template is tens of KB; the server parses the whole body before
 * its own caps apply, so an oversized file never leaves the browser. */
const MAX_FILE_BYTES = 2 * 1024 * 1024;

interface ImportTemplateFilePaneProps {
  projectId: string;
  onImported: (templateId: string) => void;
  /** Null: what was said before no longer holds. */
  onProblem: (problem: TemplateProblem | null) => void;
}

export function ImportTemplateFilePane({projectId, onImported, onProblem}: ImportTemplateFilePaneProps) {
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const refuse = (lines: string[], hidden = 0) => onProblem({heading: 'importFileErrorsHeading', lines, hidden});

  const handleImport = async () => {
    if (!file) return;
    setImporting(true);
    onProblem(null);
    const result = await importTemplateFromFile(projectId, file);
    setImporting(false);
    if (!result.ok) {
      const refusal = result.error instanceof TemplatePortableRefusal ? result.error : null;
      if (!refusal || refusal.issues.length === 0) {
        refuse([result.error.message]);
        return;
      }
      refuse(
        refusal.issues.map((i) => `${i.path}: ${i.message}`),
        Math.max(0, refusal.errorCount - refusal.issues.length),
      );
      return;
    }
    toast.success(
      `${t('templateConfig', 'importSuccess')}: "${file.name}". ${result.data.entityTypesAdded} ${t('templateConfig', 'importSections')}, ${result.data.fieldsAdded} ${t('templateConfig', 'importFields')}.`,
    );
    setFile(null);
    onImported(result.data.templateId);
  };

  // The enclosing tab already names this pane, so no visible heading here;
  // the accessible name lives on the section.
  return (
    <section aria-label={t('templateConfig', 'importFromFileHeading')} className="space-y-2">
      <p className="text-xs text-muted-foreground">{t('templateConfig', 'importFromFileHint')}</p>
      <div className="flex items-center gap-2">
        <label
          htmlFor={inputId}
          // `relative`: the sr-only input inside is absolutely positioned — without
          // a positioned ancestor it adds phantom page scroll.
          className="relative inline-flex h-8 items-center rounded-md border border-border/60 px-3 text-xs font-medium hover:bg-muted/50"
        >
          {t('templateConfig', 'importFileChoose')}
          <input
            id={inputId}
            type="file"
            accept="application/json,.json"
            className="sr-only"
            data-testid="import-template-file-input"
            onChange={(event) => {
              const picked = event.target.files?.[0] ?? null;
              if (picked && picked.size > MAX_FILE_BYTES) {
                setFile(null);
                refuse([t('templateConfig', 'importFileTooLarge')]);
                return;
              }
              setFile(picked);
              onProblem(null);
            }}
          />
        </label>
        <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
          {file?.name ?? t('templateConfig', 'importFileNone')}
        </span>
        <Button
          size="sm"
          data-testid="import-template-file-submit"
          disabled={!file || importing}
          onClick={() => void handleImport()}
        >
          {importing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden /> : <Import className="mr-2 h-4 w-4" aria-hidden />}
          {t('templateConfig', 'importFileSubmit')}
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('templateConfig', 'importFromFileTrust')}</p>
    </section>
  );
}
