/** The marks of one version, under its row in the versions list. */
import {Clamped} from '@/components/protocol/ChangeList';
import {t} from '@/lib/copy';
import {formatTimestamp} from '@/lib/format-date';
import {fieldLabel, isFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {personName} from '@/lib/protocol/personName';
import type {components} from '@/types/api/schema';

type Mark = components['schemas']['ProtocolMarkRead'];

function sentenceOf(mark: Mark): string {
  const by = {who: personName(mark), date: formatTimestamp(mark.created_at)};
  switch (mark.kind) {
    case 'final':
      return fillCopy(t('protocolFinal', 'rowFinal'), by);
    case 'amendment':
      return fillCopy(t('protocolFinal', 'rowAmendment'), {a: mark.amendment ?? '', ...by});
    case 'withdrawn':
      return fillCopy(t('protocolFinal', 'rowWithdrawn'), by);
  }
}

/** `marks`: those of this version, oldest first, as the list sends them. */
export function MarkLines({marks, labels}: {marks: Mark[]; labels: Record<string, string>}) {
  if (marks.length === 0) return null;
  return (
    <ul aria-label={t('protocolFinal', 'marksLabel')} className="space-y-1 px-3 pb-1 text-[13px]">
      {marks.map((mark) => {
        const open = mark.kind === 'final' ? mark.open_fields.filter(isFieldKey) : [];
        return (
          <li key={mark.number} className="break-words text-muted-foreground">
            <span className="block text-foreground">{sentenceOf(mark)}</span>
            {mark.kind === 'amendment' && (
              <div>
              <Clamped className="whitespace-pre-wrap break-words" text={mark.reason ?? t('protocolFinal', 'noReason')} />
            </div>
            )}
            {mark.screening_begun && <span className="block">{t('protocolFinal', 'rowBegun')}</span>}
            {open.length > 0 && (
              <span className="block">
                {fillCopy(t('protocolFinal', 'rowOpen'), {fields: open.map((key) => fieldLabel(key, labels)).join(', ')})}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
