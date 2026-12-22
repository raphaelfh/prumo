import {ChevronRight} from 'lucide-react';
import {useEffect, useId, useState} from 'react';

import {AiContextPreview} from '@/components/protocol/AiContextPreview';
import {CriteriaPair} from '@/components/protocol/CriteriaField';
import {ElementLabel} from '@/components/protocol/ElementLabel';
import {ProtocolField} from '@/components/protocol/ProtocolField';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {COARSE_HIT} from '@/components/ui/touch';
import {REVEAL_FIELD} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {
  contentCount,
  PROTOCOL_FIELDS,
  PROTOCOL_KEYS,
  readValue,
  type FieldValue,
  type ProtocolFieldKey,
  type ProtocolRead,
  type ProtocolSectionId,
  type SlotKey,
} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';

export const SECTION_TITLES = {
  question: 'sectionQuestion',
  eligibility: 'sectionEligibility',
  searches: 'sectionSearches',
  methods: 'sectionMethods',
  registration: 'sectionRegistration',
} as const satisfies Record<ProtocolSectionId, string>;

const keysOf = (section: ProtocolSectionId) => PROTOCOL_KEYS.filter((key) => PROTOCOL_FIELDS[key].section === section);
const GENERAL: ProtocolFieldKey[] = ['eligibility_criteria.inclusion', 'eligibility_criteria.exclusion'];
const SWITCH_TO_AI: ProtocolFieldKey = 'picots_enabled';

type Block = {kind: 'field'; key: ProtocolFieldKey} | {kind: 'slot'; slot: SlotKey} | {kind: 'general'};

/** Fields in page order; a PICOTS element and the general criteria are one block each. */
function blocksOf(keys: ProtocolFieldKey[]): Block[] {
  const blocks: Block[] = [];
  const seen = new Set<string>();
  for (const key of keys) {
    const {slot} = PROTOCOL_FIELDS[key];
    if (key === SWITCH_TO_AI) continue;
    if (slot) {
      if (!seen.has(slot)) blocks.push({kind: 'slot', slot});
      seen.add(slot);
    } else if (GENERAL.includes(key)) {
      if (!seen.has('general')) blocks.push({kind: 'general'});
      seen.add('general');
    } else {
      blocks.push({kind: 'field', key});
    }
  }
  return blocks;
}

/** What the section says about the AI: true to the switch as it is now, typed and not yet saved included. */
function EligibilityIntro({doc}: {doc: ProtocolDocumentApi}) {
  const on = useProtocolFact(doc, (edits, ledger) => (SWITCH_TO_AI in edits ? edits[SWITCH_TO_AI] : readValue(ledger.read.document, SWITCH_TO_AI)) === true);
  return <p className="text-[13px] text-muted-foreground">{t('protocol', on ? 'eligibilityIntro' : 'eligibilityIntroOff')}</p>;
}

const filledRare = (read: ProtocolRead, keys: ProtocolFieldKey[]): ProtocolFieldKey[] =>
  keys.filter((key) => PROTOCOL_FIELDS[key].rare && contentCount(readValue(read.document, key)) > 0);

/** "More details", and how many fields behind it hold something: one filled while the page is open stays there. */
function MoreDetails({doc, keys}: {doc: ProtocolDocumentApi; keys: ProtocolFieldKey[]}) {
  const filled = useProtocolFact(
    doc,
    (edits, ledger) => keys.filter((key) => contentCount(key in edits ? (edits[key] as FieldValue) : readValue(ledger.read.document, key)) > 0).length,
  );
  return filled === 0 ? t('protocol', 'moreDetails') : fillCopy(t('protocol', 'moreDetailsFilled'), {n: filled});
}

function Fields({doc, keys}: {doc: ProtocolDocumentApi; keys: ProtocolFieldKey[]}) {
  return (
    <>
      {blocksOf(keys).map((block) => {
        if (block.kind === 'field') return <ProtocolField key={block.key} doc={doc} fieldKey={block.key} />;
        const own = block.kind === 'slot' ? keys.filter((key) => PROTOCOL_FIELDS[key].slot === block.slot) : GENERAL;
        const head = own.find((key) => PROTOCOL_FIELDS[key].control === 'prose');
        const lists = own.filter((key) => key !== head);
        return (
          <div key={block.kind === 'slot' ? block.slot : 'general'} className="space-y-3">
            {block.kind === 'general' && <ElementLabel label={t('protocol', 'generalCriteria')} />}
            {head && <ProtocolField doc={doc} fieldKey={head} />}
            <div className="border-l border-border/40 pl-4">
              <CriteriaPair doc={doc} includeKey={lists[0]} excludeKey={lists[1]} />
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
 * are empty on load; one that was filled on load sits in the page.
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
  const keys = keysOf(section);
  // Decided once, by what was loaded: a field typed behind "More details" never moves or remounts while
  // the page is open, a save included. It moves on the next visit.
  const [inPage] = useState(() => new Set(filledRare(read, keys)));
  const shown = keys.filter((key) => !PROTOCOL_FIELDS[key].rare || inPage.has(key));
  const hidden = keys.filter((key) => PROTOCOL_FIELDS[key].rare && !inPage.has(key));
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
      <h2 id={headingId} className="text-xl font-semibold text-foreground">
        {t('protocol', SECTION_TITLES[section])}
      </h2>
      {section === 'eligibility' && <EligibilityIntro doc={doc} />}
      {section === 'registration' && (
        <p className="text-[13px] text-muted-foreground">{t('protocol', 'registrationIntro')}</p>
      )}
      <Fields doc={doc} keys={shown} />
      {hidden.length > 0 && (
        <Collapsible open={open} onOpenChange={setOpen} className="space-y-6">
          <CollapsibleTrigger className={`group relative flex items-center gap-1 rounded-sm text-[13px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}>
            <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
            <MoreDetails doc={doc} keys={hidden} />
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-6">
            <Fields doc={doc} keys={hidden} />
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
