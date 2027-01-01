/**
 * The imports that no search stands for, and how to name one: the search report counts
 * their records and sends the person here.
 */
import {useId} from 'react';

import {Button} from '@/components/ui/button';
import {SECTION_HEADING} from '@/components/ui/typography';
import {t, tn} from '@/lib/copy';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {cn} from '@/lib/utils';
import type {SearchListRead} from '@/services/searchService';

interface UnnamedImportsProps {
  list: SearchListRead;
  onImport: (opener: HTMLElement) => void;
}

export function UnnamedImports({list, onImport}: UnnamedImportsProps) {
  const headingId = useId();
  // An older server sends neither.
  const {unnamed_files: files = [], unnamed_records: others = 0, can_review: canReview} = list;
  if (files.length === 0 && others === 0) return null;
  return (
    <section aria-labelledby={headingId}>
      <h2 id={headingId} className={cn(SECTION_HEADING, 'mb-1')}>
        {t('search', 'groupUnnamed')}
      </h2>
      {canReview && <p className="max-w-[36em] text-muted-foreground">{t('search', 'unnamedHow')}</p>}
      <ul className="divide-y divide-border/40">
        {files.map((file) => (
          <li key={`${file.file_name}-${file.last_import}`} className="flex flex-wrap items-baseline gap-x-3 py-2">
            <span className="min-w-0 wrap-anywhere text-foreground">{file.file_name ?? t('search', 'unnamedFile')}</span>
            <span className="text-muted-foreground">
              {fill(t('search', 'unnamedFileLine'), {n: file.imported.toLocaleString('en-US'), date: formatLocalDate(file.last_import)})}
            </span>
          </li>
        ))}
        {others > 0 && (
          <li className="py-2 text-foreground">{tn('search', others, 'unnamedRecordsOne', 'unnamedRecords')}</li>
        )}
      </ul>
      {canReview && files.length > 0 && (
        <Button variant="outline" size="sm" className="mt-1" onClick={(event) => onImport(event.currentTarget)}>
          {t('search', 'importFiles')}
        </Button>
      )}
    </section>
  );
}
