/**
 * The report a PDF belongs to, as a field that opens a list to search by author, year or title. First what may fit
 * the file, then the reports that miss their PDF, then those that have one.
 */
import {Check, ChevronDown} from 'lucide-react';
import {useState} from 'react';

import {Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList} from '@/components/ui/command';
import {Popover, PopoverContent, PopoverTrigger} from '@/components/ui/popover';
import {t} from '@/lib/copy';
import {recordName} from '@/lib/screening/recordMeta';
import {foldChar} from '@/lib/text/fold';
import {cn} from '@/lib/utils';
import type {ScreeningRecordRow} from '@/services/screeningService';

const fold = (text: string) => [...text].map(foldChar).join('').toLowerCase();

/** "Barros 2018", or nothing where the author is not known. */
const byWhom = (row: ScreeningRecordRow) => recordName(row.first_author, row.publication_year, '');

/** Every word typed is somewhere in its author, year and title. */
function isFound(row: ScreeningRecordRow, words: string[]): boolean {
  const text = fold(`${row.first_author ?? ''} ${row.publication_year ?? ''} ${row.title}`);
  return words.every((word) => text.includes(word));
}

export function ReportPicker({
  label,
  rows,
  mayFit,
  value,
  disabled,
  onChange,
}: {
  label: string;
  rows: ScreeningRecordRow[];
  /** Article ids that come first. */
  mayFit: readonly string[];
  value: string | null;
  disabled: boolean;
  onChange: (articleId: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const chosen = rows.find((row) => row.article_id === value);
  const words = fold(query).split(' ').filter(Boolean);
  const found = rows.filter((row) => isFound(row, words));
  const rest = found.filter((row) => !mayFit.includes(row.article_id));
  const groups = [
    {heading: t('screening', 'reportMayFit'), rows: found.filter((row) => mayFit.includes(row.article_id))},
    {heading: t('screening', 'reportsWithoutPdf'), rows: rest.filter((row) => !row.has_pdf)},
    {heading: t('screening', 'reportsWithPdf'), rows: rest.filter((row) => row.has_pdf)},
  ];
  const openList = (next: boolean) => {
    setOpen(next);
    setQuery('');
  };
  const choose = (articleId: string | null) => {
    onChange(articleId);
    openList(false);
  };

  return (
    // Modal, else the dialog below keeps the wheel and the list cannot scroll.
    <Popover open={open} onOpenChange={openList} modal>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={label}
          disabled={disabled}
          className="flex min-h-8 w-full items-center justify-between gap-2 rounded-lg border border-input bg-background px-2.5 py-1 text-left text-[13px] hover:border-muted-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:bg-muted disabled:text-muted-foreground [@media(pointer:coarse)]:min-h-11"
        >
          {chosen ? (
            <span className="min-w-0">
              <span className="line-clamp-2">{chosen.title}</span>
              {byWhom(chosen) && <span className="block text-[12px] text-muted-foreground">{byWhom(chosen)}</span>}
            </span>
          ) : (
            <span className="text-placeholder">{t('screening', 'batchReportPlaceholder')}</span>
          )}
          <ChevronDown className="size-4 shrink-0 opacity-50" />
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[max(var(--radix-popover-trigger-width),20rem)] p-0">
        <Command shouldFilter={false}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t('screening', 'reportSearch')}
            aria-label={t('screening', 'reportSearch')}
          />
          <CommandList className="max-h-[min(300px,40dvh)]">
            <CommandEmpty>{t('screening', 'reportSearchEmpty')}</CommandEmpty>
            {chosen && words.length === 0 && (
              <CommandGroup>
                <CommandItem value="none" className="text-[13px]" onSelect={() => choose(null)}>
                  {t('screening', 'reportNone')}
                </CommandItem>
              </CommandGroup>
            )}
            {groups.map(
              (group) =>
                group.rows.length > 0 && (
                  <CommandGroup key={group.heading} heading={group.heading}>
                    {group.rows.map((row) => (
                      <CommandItem
                        key={row.article_id}
                        value={row.article_id}
                        className="items-start gap-2 text-[13px]"
                        onSelect={() => choose(row.article_id)}
                      >
                        <Check className={cn('mt-0.5 size-3.5 shrink-0', row.article_id !== value && 'invisible')} />
                        <span className="min-w-0">
                          {row.title}{' '}
                          {byWhom(row) && (
                            <span className="block text-[12px] text-muted-foreground">{byWhom(row)}</span>
                          )}
                        </span>
                      </CommandItem>
                    ))}
                  </CommandGroup>
                ),
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
