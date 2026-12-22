import {Check, ClipboardList, FileQuestion, FlaskConical, ListChecks, Search} from 'lucide-react';

import {ProtocolSection, SECTION_TITLES} from '@/components/protocol/ProtocolSection';
import {SectionLayout} from '@/components/settings/SectionLayout';
import {useActiveSection} from '@/hooks/extraction/useActiveSection';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {openNeeds, type ProtocolSectionId} from '@/lib/protocol/fields';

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
        <span className="sr-only">{t('protocol', 'outlineDone')}</span>
      </>
    );
  }
  return <span className="ml-auto text-[11px] font-normal text-muted-foreground">{t('protocol', 'outlineLeft').replace('{{n}}', String(left))}</span>;
}

/**
 * The protocol as one document: five sections in one column, a rail that says what is left in each.
 * Sections are read once; every field follows its own edits.
 */
export function ProtocolDocument({doc}: {doc: ProtocolDocumentApi}) {
  const {activeId, registerSection, scrollToSection} = useActiveSection(IDS);
  const current = SECTIONS.find((section) => section.id === activeId)?.id ?? SECTIONS[0].id;
  return (
    <SectionLayout
      items={SECTIONS.map(({id, icon}) => ({
        id,
        icon,
        label: t('protocol', SECTION_TITLES[id]),
        status: <OutlineStatus doc={doc} section={id} />,
      }))}
      activeId={current}
      onSelect={scrollToSection}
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
