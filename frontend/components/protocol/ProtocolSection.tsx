import {ChevronRight} from 'lucide-react';
import {useId, useState} from 'react';

import {AiContextPreview} from '@/components/protocol/AiContextPreview';
import {ProtocolField} from '@/components/protocol/ProtocolField';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {SECTION_HEADING} from '@/components/ui/typography';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {
  contentCount,
  PROTOCOL_FIELDS,
  readValue,
  type ProtocolFieldKey,
  type ProtocolRead,
  type ProtocolSectionId,
  type SlotKey,
} from '@/lib/protocol/fields';

const TITLES = {
  question: 'sectionQuestion',
  eligibility: 'sectionEligibility',
  searches: 'sectionSearches',
  methods: 'sectionMethods',
  registration: 'sectionRegistration',
} as const satisfies Record<ProtocolSectionId, string>;

export const SECTION_TITLES = TITLES;

const ALL = Object.keys(PROTOCOL_FIELDS) as ProtocolFieldKey[];
const keysOf = (section: ProtocolSectionId) => ALL.filter((key) => PROTOCOL_FIELDS[key].section === section);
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

const filledRare = (read: ProtocolRead, keys: ProtocolFieldKey[]): ProtocolFieldKey[] =>
  keys.filter((key) => PROTOCOL_FIELDS[key].rare && contentCount(readValue(read.document, key)) > 0);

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
            {block.kind === 'general' && (
              <h3 className="text-[13px] font-medium text-foreground">{t('protocol', 'generalCriteria')}</h3>
            )}
            {head && <ProtocolField doc={doc} fieldKey={head} />}
            <div className="space-y-3 border-l border-border/40 pl-4">
              {lists.map((key) => (
                <ProtocolField key={key} doc={doc} fieldKey={key} />
              ))}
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
 * are empty; one that has held text since the page was loaded stays in the page.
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
  // A field that held text once stays in the page, so saving what was typed behind "More details" never moves it.
  const [inPage, setInPage] = useState(() => new Set(filledRare(read, keys)));
  const filled = filledRare(read, keys);
  if (filled.some((key) => !inPage.has(key))) setInPage(new Set([...inPage, ...filled]));
  const shown = keys.filter((key) => !PROTOCOL_FIELDS[key].rare || inPage.has(key));
  const hidden = keys.filter((key) => PROTOCOL_FIELDS[key].rare && !inPage.has(key));

  return (
    <section
      ref={(el) => registerSection(section, el)}
      aria-labelledby={headingId}
      tabIndex={-1}
      className="scroll-mt-4 space-y-6 outline-hidden"
    >
      <h2 id={headingId} className={`${SECTION_HEADING} text-base`}>
        {t('protocol', TITLES[section])}
      </h2>
      {section === 'eligibility' && (
        <p className="text-[13px] text-muted-foreground">{t('protocol', 'eligibilityIntro')}</p>
      )}
      {section === 'registration' && (
        <p className="text-[13px] text-muted-foreground">{t('protocol', 'registrationIntro')}</p>
      )}
      <Fields doc={doc} keys={shown} />
      {hidden.length > 0 && (
        <Collapsible className="space-y-6">
          <CollapsibleTrigger className="group flex items-center gap-1 rounded-sm text-[13px] font-medium text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring">
            <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
            {t('protocol', 'moreDetails')}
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
