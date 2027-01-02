import {ChevronRight} from 'lucide-react';
import {useEffect, useId, useState} from 'react';

import {AiContextPreview} from '@/components/protocol/AiContextPreview';
import {CriteriaPair} from '@/components/protocol/CriteriaField';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {ExistingReviews} from '@/components/protocol/ExistingReviews';
import {MoreDetails} from '@/components/protocol/MoreDetails';
import {PROTOCOL_OUTLINE} from '@/components/protocol/outline';
import {ProtocolField} from '@/components/protocol/ProtocolField';
import {ProtocolViewTabs} from '@/components/protocol/ProtocolViewTabs';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {COARSE_HIT} from '@/components/ui/touch';
import {REVEAL_FIELD} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useTuckedColumns} from '@/hooks/protocol/useTuckedColumns';
import {t} from '@/lib/copy';
import {columnKeys, columnOf, type CriteriaColumn} from '@/lib/protocol/criteria';
import {
  contentCount,
  DATABASE_QUERIES,
  PROTOCOL_FIELDS,
  PROTOCOL_KEYS,
  readValue,
  type ProtocolFieldKey,
  type ProtocolRead,
  type ProtocolSectionId,
} from '@/lib/protocol/fields';
import {announcesTexts} from '@/lib/protocol/frames';

const keysOf = (section: ProtocolSectionId) => PROTOCOL_KEYS.filter((key) => PROTOCOL_FIELDS[key].section === section);
const SWITCH_TO_AI: ProtocolFieldKey = 'picots_enabled';
const PLANNED_AI_USE: ProtocolFieldKey = 'protocol_metadata.planned_ai_use';

type Block = {kind: 'field'; key: ProtocolFieldKey} | {kind: 'column'; column: CriteriaColumn};

/** Fields in page order; a criteria column (an element, or the general criteria) is one block. */
function blocksOf(keys: ProtocolFieldKey[]): Block[] {
  const blocks: Block[] = [];
  const seen = new Set<CriteriaColumn>();
  for (const key of keys) {
    if (key === SWITCH_TO_AI) continue;
    const column = columnOf(key);
    if (!column) {
      blocks.push({kind: 'field', key});
    } else if (!seen.has(column)) {
      blocks.push({kind: 'column', column});
      seen.add(column);
    }
  }
  return blocks;
}

/** What the section says about the AI: true to the switch as it is now, typed and not yet saved included. */
function EligibilityIntro({doc}: {doc: ProtocolDocumentApi}) {
  const on = useProtocolFact(doc, (edits, ledger) => (SWITCH_TO_AI in edits ? edits[SWITCH_TO_AI] : readValue(ledger.read.document, SWITCH_TO_AI)) === true);
  return t('protocol', on ? 'eligibilityIntro' : 'eligibilityIntroOff');
}

const filledRare = (read: ProtocolRead, keys: ProtocolFieldKey[]): ProtocolFieldKey[] =>
  keys.filter((key) => PROTOCOL_FIELDS[key].rare && contentCount(readValue(read.document, key)) > 0);

const keysIn = (block: Block): ProtocolFieldKey[] => (block.kind === 'field' ? [block.key] : columnKeys(block.column));

type Holds = ReturnType<typeof useTuckedColumns>['holds'];

function Fields({doc, keys, holds}: {doc: ProtocolDocumentApi; keys: ProtocolFieldKey[]; holds: Holds}) {
  return (
    <>
      {blocksOf(keys).map((block) => {
        // The links belong to "Similar reviews" and stay with it.
        if (block.kind === 'field' && block.key === 'protocol_metadata.check_similar') {
          return (
            <div key={block.key} className="space-y-3">
              <ProtocolField doc={doc} fieldKey={block.key} />
              <ExistingReviews doc={doc} />
            </div>
          );
        }
        if (block.kind === 'field') return <ProtocolField key={block.key} doc={doc} fieldKey={block.key} />;
        const {id, description, inclusion, exclusion} = block.column;
        return (
          <div key={id} className="space-y-3" {...holds(id)}>
            {id === 'general' && <ElementLabel label={t('protocol', 'generalCriteria')} />}
            {description && <ProtocolField doc={doc} fieldKey={description} />}
            <div className="border-l border-border/40 pl-4">
              <CriteriaPair doc={doc} includeKey={inclusion} excludeKey={exclusion} />
            </div>
          </div>
        );
      })}
    </>
  );
}

/**
 * One section of the document. It reads the loaded protocol alone: only the fields follow what is
 * typed, so a keystroke renders one field. Rarely used fields wait behind "More details" while they
 * are empty on load; one that was filled on load sits in the page. So do the elements the saved review
 * type leaves waiting, as whole blocks, ahead of the rare fields (`useTuckedColumns`).
 */
export function ProtocolSection({
  doc,
  section,
  registerSection,
}: {
  doc: ProtocolDocumentApi;
  section: ProtocolSectionId;
  registerSection: (id: string, el: HTMLElement | null) => void;
}) {
  const {read} = doc.ledger;
  const headingId = useId();
  const {icon: Icon, title, intro} = PROTOCOL_OUTLINE.find(({id}) => id === section) ?? PROTOCOL_OUTLINE[0];
  // An API that does not announce it would refuse it: no field, so it is never sent.
  // The queries by database have no block of their own: they stand in the tabs of the search strategy.
  const keys = keysOf(section).filter((key) => key !== DATABASE_QUERIES && (key !== PLANNED_AI_USE || announcesTexts(read)));
  // Decided once, by what was loaded: a field typed behind "More details" never moves or remounts while
  // the page is open, a save included. It moves on the next visit.
  const [inPage] = useState(() => new Set(filledRare(read, keys)));
  const {tucked, holds} = useTuckedColumns(read, () => doc.form.getValues(), (wasTucked) => wasTucked);
  const behind = (key: ProtocolFieldKey) => {
    const column = columnOf(key);
    return column ? tucked.has(column.id) : PROTOCOL_FIELDS[key].rare === true && !inPage.has(key);
  };
  const shown = keys.filter((key) => !behind(key));
  const hidden = keys.filter(behind);
  const [open, setOpen] = useState(false);
  // "Go to this field" for a field behind "More details": open it, the field exists on the next render.
  useEffect(() => {
    const reveal = (event: Event) => {
      if (hidden.includes((event as CustomEvent<ProtocolFieldKey>).detail)) setOpen(true);
    };
    window.addEventListener(REVEAL_FIELD, reveal);
    return () => window.removeEventListener(REVEAL_FIELD, reveal);
  });

  return (
    <section
      ref={(el) => registerSection(section, el)}
      aria-labelledby={headingId}
      tabIndex={-1}
      className="scroll-mt-4 space-y-6 py-10 outline-hidden first:pt-0"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
          <Icon className="h-4 w-4" strokeWidth={1.5} />
        </span>
        <div className="min-w-0 flex-1 basis-56">
          <h2 id={headingId} className="text-lg font-semibold text-foreground">
            {t('protocol', title)}
          </h2>
          <p className="text-[13px] text-muted-foreground">
            {section === 'eligibility' ? <EligibilityIntro doc={doc} /> : t('protocol', intro)}
          </p>
        </div>
        {section === 'question' && <ProtocolViewTabs />}
      </div>
      <Fields doc={doc} keys={shown} holds={holds} />
      {hidden.length > 0 && (
        <Collapsible open={open} onOpenChange={setOpen} className="space-y-6">
          <CollapsibleTrigger className={`group relative flex items-center gap-1 rounded-sm text-[13px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}>
            <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
            <MoreDetails doc={doc} blocks={blocksOf(hidden).map(keysIn)} />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-6">
            <Fields doc={doc} keys={hidden} holds={holds} />
          </CollapsibleContent>
        </Collapsible>
      )}
      {section === 'eligibility' && (
        <div className="space-y-3">
          <ProtocolField doc={doc} fieldKey={SWITCH_TO_AI} />
          <AiContextPreview preview={read.preview} />
        </div>
      )}
    </section>
  );
}
