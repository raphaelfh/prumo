/** Copy of the search report, as text or as Markdown: always the whole of it, closed rows included. */
import {Check, Copy} from 'lucide-react';
import {useState} from 'react';

import {Button} from '@/components/ui/button';
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {t} from '@/lib/copy';
import {reportAsMarkdown, reportAsText, type ReportHead} from '@/lib/reporting/reportText';
import type {SearchReport} from '@/lib/reporting/searchReport';

const ITEM = 'text-[13px] [@media(pointer:coarse)]:min-h-11';

interface CopyReportMenuProps {
  head: ReportHead;
  report: SearchReport;
  /** The report is being read again: what it says now may be old. */
  reading: boolean;
}

export function CopyReportMenu({head, report, reading}: CopyReportMenuProps) {
  const {copied, copy} = useCopyToClipboard();
  const [open, setOpen] = useState(false);
  // Closed for good, not until the read ends.
  if (reading && open) setOpen(false);
  const Icon = copied ? Check : Copy;
  return (
    <>
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? t('searchReport', 'copied') : ''}
      </span>
      <DropdownMenu open={open && !reading} onOpenChange={(next) => setOpen(next && !reading)}>
        <DropdownMenuTrigger asChild>
          {/* Not `disabled`: it keeps the focus while the report is read again. */}
          <Button variant="outline" size="sm" className="shrink-0" aria-disabled={reading || undefined}>
            <Icon className="size-3.5" strokeWidth={1.5} aria-hidden="true" />
            {t('searchReport', copied ? 'copied' : 'copy')}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className={ITEM} onSelect={() => void copy(reportAsText(head, report))}>
            {t('searchReport', 'copyText')}
          </DropdownMenuItem>
          <DropdownMenuItem className={ITEM} onSelect={() => void copy(reportAsMarkdown(head, report))}>
            {t('searchReport', 'copyMarkdown')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
