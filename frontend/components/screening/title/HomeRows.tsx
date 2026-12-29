/** The home's quiet rows, written as sentences: who decides, the reading order, the AI match, all records, key terms, the Methods text. */
import {useId, useRef} from 'react';
import {ChevronRight} from 'lucide-react';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import type {Decides} from '@/lib/screening/home';
import type {ScreeningOrderRead} from '@/services/screeningService';

const DECIDES = {one_person: 'decidesOne', two_people: 'decidesTwo'} as const;
const COUNT = new Intl.NumberFormat('en-US');

/** The answers of each kind before the first order. */
const EACH = 5;

/** In which order this person reads. Fewer than 5 and 5 after an order, by Undo, keep the order there is. */
function orderText({is_on: isOn, learned_at: learnedAt, learned_from: from, kept, excluded}: ScreeningOrderRead): string {
  if (!isOn) return t('screeningHome', 'orderOff');
  if (learnedAt !== null) return t('screeningHome', 'orderSorted').replace('{{n}}', COUNT.format(from ?? 0));
  if (kept >= EACH && excluded >= EACH) return t('screeningHome', 'orderDue');
  return t('screeningHome', 'orderLearning')
    .replace('{{kept}}', COUNT.format(kept))
    .replace('{{excluded}}', COUNT.format(excluded));
}

const termsText = (count: number) =>
  count === 0 ? t('screeningHome', 'termsNone') : t('screeningHome', 'termsInUse').replace('{{n}}', COUNT.format(count));

export interface HomeAi {
  text: string;
  onOpen: () => void;
}

/** The order by AI match, in a sentence. */
export interface HomeAiOrder {
  text: string;
  /** It could not be loaded. */
  onRetry?: () => void;
}

export interface HomeTerms {
  /** Those this person sees. */
  count: number;
  onOpen: () => void;
}

interface HomeRowsProps {
  /** Who decides in the phase of the home; null while nothing is chosen. */
  decides: Decides | null;
  /** One person, who sees what the AI found first. */
  isAiFirst: boolean;
  /** The person's own sorting, or the order by AI match; left out where nobody reads by either. */
  order?: ScreeningOrderRead | HomeAiOrder;
  /** Left out while the AI reads nothing here. */
  ai?: HomeAi;
  answered: number;
  total: number;
  onSetup: () => void;
  onAllRecords: () => void;
  /** Left out until they are read, and with an API that has none. */
  terms?: HomeTerms;
  onMethods: () => void;
}

interface HomeRowProps {
  label: string;
  text: string;
  onClick: () => void;
  onRetry?: () => void;
}

function HomeRow({label, text, onClick, onRetry}: HomeRowProps) {
  const id = useId();
  const rowRef = useRef<HTMLButtonElement>(null);
  return (
    <li className="flex items-center gap-2 border-b border-border/40 last:border-b-0">
      <button
        ref={rowRef}
        id={id}
        type="button"
        onClick={onClick}
        className="flex min-h-11 min-w-0 flex-1 items-center gap-3 rounded-md py-2 text-left text-[13px] hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
      >
        <span className="flex min-w-0 flex-1 flex-col @[28rem]/rows:flex-row @[28rem]/rows:gap-3">
          <span className="shrink-0 text-muted-foreground @[28rem]/rows:w-40">{label}</span>{' '}
          <span className="min-w-0 text-foreground">{text}</span>
        </span>
        <ChevronRight aria-hidden="true" strokeWidth={1.5} className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
      {onRetry && (
        <Button
          type="button"
          variant="outline"
          size="xs"
          className="shrink-0"
          aria-describedby={id}
          onClick={() => {
            onRetry();
            // The button goes.
            rowRef.current?.focus();
          }}
        >
          {t('screeningRead', 'retry')}
        </Button>
      )}
    </li>
  );
}

export function HomeRows({decides, isAiFirst, order, ai, answered, total, onSetup, onAllRecords, terms, onMethods}: HomeRowsProps) {
  let who: 'decidesUnchosen' | 'decidesFirst' | (typeof DECIDES)[keyof typeof DECIDES] = 'decidesUnchosen';
  if (isAiFirst) who = 'decidesFirst';
  else if (decides !== null && decides !== 'none') who = DECIDES[decides];
  const rows: HomeRowProps[] = [
    {label: t('screeningHome', 'rowWho'), text: t('screeningHome', who), onClick: onSetup},
    ...(order
      ? [{label: t('screeningHome', 'rowOrder'), onClick: onSetup, ...('text' in order ? order : {text: orderText(order)})}]
      : []),
    ...(ai ? [{label: t('screeningAi', 'title'), text: ai.text, onClick: ai.onOpen}] : []),
    {
      label: t('screeningHome', 'rowAll'),
      text: t('screeningHome', 'allAnswered')
        .replace('{{n}}', COUNT.format(answered))
        .replace('{{total}}', COUNT.format(total)),
      onClick: onAllRecords,
    },
    ...(terms ? [{label: t('screeningHome', 'rowTerms'), text: termsText(terms.count), onClick: terms.onOpen}] : []),
    {label: t('screeningHome', 'rowMethods'), text: t('screeningHome', 'methodsText'), onClick: onMethods},
  ];
  return (
    <ul className="@container/rows flex min-w-0 flex-col">
      {rows.map((row) => (
        <HomeRow key={row.label} {...row} />
      ))}
    </ul>
  );
}
