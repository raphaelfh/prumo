/** Under Databases: the usual ones for the review type on screen that are missing, each added in one click. */
import {Plus} from 'lucide-react';
import {useEffect, useId, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {writeFields} from '@/hooks/protocol/writeFields';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {missingUsual, shownType, usualDatabases} from '@/lib/protocol/startingTexts';

interface UsualDatabasesProps {
  doc: ProtocolDocumentApi;
  databases: string[];
  /** The field's box, which takes the focus when no chip is left. */
  boxId: string;
}

export function UsualDatabases({doc, databases, boxId}: UsualDatabasesProps) {
  const type = useProtocolFact(doc, (edits, ledger) => shownType(edits, ledger.read));
  const missing = missingUsual(type, databases);
  const {note} = usualDatabases(type);
  const labelId = useId();
  const chips = useRef<HTMLUListElement>(null);
  const [added, setAdded] = useState({count: 0, at: 0, names: ''});

  const add = (names: string[], at: number) => {
    writeFields(doc, [['protocol_metadata.databases', [...databases, ...names]]]);
    setAdded({count: added.count + 1, at, names: names.join(', ')});
  };
  // The chip pressed is gone: the one that took its place has the focus, else the last one, else the box.
  useEffect(() => {
    if (added.count === 0) return;
    const left = chips.current?.querySelectorAll('button') ?? [];
    (left[Math.min(added.at, left.length - 1)] ?? document.getElementById(boxId))?.focus();
  }, [added, boxId]);

  return (
    <>
      {/* It outlives the last chip, and a new child each time is read again for the same name. */}
      <span aria-live="polite" className="sr-only">
        {added.count > 0 && <span key={added.count}>{fillCopy(t('protocolTexts', 'addedItems'), {items: added.names})}</span>}
      </span>
      {missing.length > 0 && (
        <div role="group" aria-labelledby={labelId} className="space-y-2 text-[13px] text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2">
            <p id={labelId}>{t('protocolSearch', 'usual')}</p>
            <ul ref={chips} className="contents">
              {missing.map((name, index) => (
                <li key={name} className="max-w-full">
                  <Button type="button" variant="outline" size="xs" wraps className="max-w-full" onClick={() => add([name], index)}>
                    <Plus strokeWidth={1.5} aria-hidden="true" />
                    {name}
                  </Button>
                </li>
              ))}
            </ul>
            <Button type="button" variant="ghost" size="xs" onClick={() => add(missing, 0)}>
              {t('protocolSearch', 'usualAll')}
            </Button>
          </div>
          {note && <p>{t('protocolTexts', note)}</p>}
        </div>
      )}
    </>
  );
}
