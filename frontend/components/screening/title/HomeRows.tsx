/** The home's quiet rows, written as sentences: who decides, all records, the Methods text. */
import {ChevronRight} from 'lucide-react';

import {t} from '@/lib/copy';
import type {Decides} from '@/lib/screening/home';

const DECIDES = {one_person: 'decidesOne', two_people: 'decidesTwo'} as const;
const COUNT = new Intl.NumberFormat('en-US');

interface HomeRowsProps {
  /** Who decides in the phase of the home; null while nothing is chosen. */
  decides: Decides | null;
  answered: number;
  total: number;
  onSetup: () => void;
  onAllRecords: () => void;
  onMethods: () => void;
}

export function HomeRows({decides, answered, total, onSetup, onAllRecords, onMethods}: HomeRowsProps) {
  const who = decides === null || decides === 'none' ? 'decidesUnchosen' : DECIDES[decides];
  const rows = [
    {label: t('screeningHome', 'rowWho'), text: t('screeningHome', who), onClick: onSetup},
    {
      label: t('screeningHome', 'rowAll'),
      text: t('screeningHome', 'allAnswered')
        .replace('{{n}}', COUNT.format(answered))
        .replace('{{total}}', COUNT.format(total)),
      onClick: onAllRecords,
    },
    {label: t('screeningHome', 'rowMethods'), text: t('screeningHome', 'methodsText'), onClick: onMethods},
  ];
  return (
    <ul className="@container/rows flex min-w-0 flex-col">
      {rows.map(({label, text, onClick}) => (
        <li key={label} className="border-b border-border/40 last:border-b-0">
          <button
            type="button"
            onClick={onClick}
            className="flex min-h-11 w-full items-center gap-3 rounded-md py-2 text-left text-[13px] hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
          >
            <span className="flex min-w-0 flex-1 flex-col @[28rem]/rows:flex-row @[28rem]/rows:gap-3">
              <span className="shrink-0 text-muted-foreground @[28rem]/rows:w-40">{label}</span>{' '}
              <span className="min-w-0 text-foreground">{text}</span>
            </span>
            <ChevronRight aria-hidden="true" strokeWidth={1.5} className="h-4 w-4 shrink-0 text-muted-foreground" />
          </button>
        </li>
      ))}
    </ul>
  );
}
