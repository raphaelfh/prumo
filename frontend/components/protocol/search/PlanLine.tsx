/** Where and when to search, in one line, with the button that opens its panel. */
import type {Ref} from 'react';

import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {listItems, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import type {BlocksStrategy} from '@/lib/search/strategyDocument';

interface PlanLineProps {
  doc: ProtocolDocumentApi;
  /** A strategy with concepts holds the dates and languages; without one they are the protocol's fields. */
  concepts: BlocksStrategy | null;
  /** The strategy is still being read: whose dates to show is not known. */
  loading: boolean;
  /** Missing for who can change nothing here. */
  onEdit?: () => void;
  editRef: Ref<HTMLButtonElement>;
}

/** A field as it is typed now. Who cannot edit the protocol reads what it has stored, never the form. */
function useFieldText(doc: ProtocolDocumentApi, key: ProtocolFieldKey): string {
  return useProtocolFact(doc, (edits, {read}) => {
    const value = read.can_edit && key in edits ? edits[key] : readValue(read.document, key);
    return Array.isArray(value) ? listItems(value).join(', ') : typeof value === 'string' ? value.trim() : '';
  });
}

function datesText(from: string, to: string): string {
  if (from && to) return fillCopy(t('protocolSearch', 'betweenDates'), {from, to});
  if (from) return fillCopy(t('protocolSearch', 'fromDate'), {from});
  return to ? fillCopy(t('protocolSearch', 'untilDate'), {to}) : t('protocolSearch', 'any');
}

/** Written in the field to say that there is no limit: read as a value it would look like something missing. */
const NO_LIMIT = /^(none|no (limits?|restrictions?))\.?$/i;

export function PlanLine({doc, concepts, loading, onEdit, editRef}: PlanLineProps) {
  const databases = useFieldText(doc, 'protocol_metadata.databases');
  const fieldFrom = useFieldText(doc, 'protocol_metadata.search_date_from');
  const fieldTo = useFieldText(doc, 'protocol_metadata.search_date_to');
  const fieldLanguages = useFieldText(doc, 'protocol_metadata.language_restrictions');
  const limits = concepts?.limits;
  const dates = concepts
    ? datesText(limits?.dates?.from_date ?? '', limits?.dates?.to_date ?? '')
    : datesText(fieldFrom, fieldTo);
  const languages = concepts
    ? (limits?.languages?.languages ?? []).map((name) => t('strategy', name)).join(', ')
    : fieldLanguages.replace(NO_LIMIT, '');
  const waiting = loading ? <Skeleton className="h-4 w-16" /> : null;
  const parts = [
    {name: t('protocolSearch', 'databases'), value: databases || t('protocolSearch', 'notSet')},
    {name: t('protocolSearch', 'dates'), value: waiting ?? dates},
    {name: t('protocolSearch', 'languages'), value: waiting ?? (languages || t('protocolSearch', 'any'))},
  ];
  return (
    // The button stays on the first line when the values take more.
    <div className="flex items-baseline gap-x-4 px-2 pt-2 text-[13px] @[56rem]/strategy:px-4">
      <dl className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1">
        {parts.map(({name, value}) => (
          <div key={name} className="flex min-w-0 items-baseline gap-1.5">
            <dt className="shrink-0 text-muted-foreground">{name}</dt>
            <dd className="min-w-0 text-foreground wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      {onEdit && (
        <Button ref={editRef} variant="outline" size="xs" className="shrink-0" aria-label={t('protocolSearch', 'editLabel')} onClick={onEdit}>
          {t('protocolSearch', 'edit')}
        </Button>
      )}
    </div>
  );
}
