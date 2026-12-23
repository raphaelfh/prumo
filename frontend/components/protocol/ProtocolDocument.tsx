import {Check, ClipboardList, FileQuestion, FlaskConical, ListChecks, Search} from 'lucide-react';
import {useEffect, useRef} from 'react';
import {useSearchParams} from 'react-router';

import {ProtocolSection, SECTION_TITLES} from '@/components/protocol/ProtocolSection';
import {SectionLayout} from '@/components/settings/SectionLayout';
import {useActiveSection} from '@/hooks/extraction/useActiveSection';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {openNeeds, type ProtocolSectionId} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {PARAM_OF_SECTION, sectionOfParam} from '@/lib/protocol/sectionParam';

const SECTIONS = [
  {id: 'question', icon: FileQuestion},
  {id: 'eligibility', icon: ListChecks},
  {id: 'searches', icon: Search},
  {id: 'methods', icon: FlaskConical},
  {id: 'registration', icon: ClipboardList},
] as const satisfies readonly {id: ProtocolSectionId; icon: unknown}[];

const IDS: string[] = SECTIONS.map((section) => section.id);

/** Done, or how many needed fields are still open, counting what is typed and not yet saved. */
function OutlineStatus({doc, section}: {doc: ProtocolDocumentApi; section: ProtocolSectionId}) {
  const left = useProtocolFact(doc, (edits, ledger) => openNeeds(edits, ledger.read).filter((need) => need.section === section).length);
  if (left === 0) {
    return (
      <>
        <Check className="ml-auto h-3.5 w-3.5 text-success" strokeWidth={1.5} aria-hidden="true" />
        <span className="sr-only">, {t('protocol', 'outlineDone')}</span>
      </>
    );
  }
  return (
    <>
      {/* The label and the status are two spans of one button: without this its name runs them together. */}
      <span className="sr-only">, </span>
      <span className="ml-auto text-[11px] font-normal text-muted-foreground in-data-[active=true]:text-foreground">
        {fillCopy(t('protocol', 'outlineLeft'), {n: left})}
      </span>
    </>
  );
}

/**
 * The protocol as one document: five sections in one column, a rail that says what is left in each.
 * Sections are read once; every field follows its own edits.
 */
export function ProtocolDocument({doc}: {doc: ProtocolDocumentApi}) {
  const {activeId, registerSection, scrollToSection} = useActiveSection(IDS);
  const current = SECTIONS.find((section) => section.id === activeId)?.id ?? SECTIONS[0].id;
  const [params, setParams] = useSearchParams();
  const wanted = sectionOfParam(params.get('section'));
  // The section the outline just wrote into the URL: it was scrolled to by the click already.
  const written = useRef<ProtocolSectionId | null>(null);
  // Once the document is on screen, and again whenever the link changes: scroll to its section.
  useEffect(() => {
    if (wanted === null) return;
    if (written.current === wanted) {
      written.current = null;
      return;
    }
    scrollToSection(wanted);
  }, [wanted, scrollToSection]);
  const select = (id: string) => {
    scrollToSection(id);
    const section = SECTIONS.find((item) => item.id === id)?.id;
    if (!section) return;
    // Only a new section writes a new link: the same one leaves the URL, and the marker, as they were.
    written.current = wanted === section ? null : section;
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set('section', PARAM_OF_SECTION[section]);
        return next;
      },
      {replace: true},
    );
  };
  return (
    <SectionLayout
      items={SECTIONS.map(({id, icon}) => ({
        id,
        icon,
        label: t('protocol', SECTION_TITLES[id]),
        status: <OutlineStatus doc={doc} section={id} />,
      }))}
      activeId={current}
      onSelect={select}
      ariaLabel={t('protocol', 'outlineLabel')}
      current="location"
    >
      <article className="mx-auto max-w-3xl divide-y divide-border/40 px-4 py-8 @[42rem]/section:px-8">
        {SECTIONS.map(({id}) => (
          <ProtocolSection key={id} doc={doc} section={id} registerSection={registerSection} />
        ))}
      </article>
    </SectionLayout>
  );
}
