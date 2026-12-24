import {useEffect, useRef} from 'react';
import {useLocation, useNavigate, useSearchParams} from 'react-router';

import {PROTOCOL_OUTLINE} from '@/components/protocol/outline';
import {ProtocolSection} from '@/components/protocol/ProtocolSection';
import {SectionStatus} from '@/components/protocol/SectionStatus';
import {SectionLayout} from '@/components/settings/SectionLayout';
import {useActiveSection} from '@/hooks/extraction/useActiveSection';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useSectionsLeft} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import type {ProtocolSectionId} from '@/lib/protocol/fields';
import {PARAM_OF_SECTION, sectionOfParam} from '@/lib/protocol/sectionParam';
import {useProtocolOutline} from '@/stores/protocolOutline';

const IDS: string[] = PROTOCOL_OUTLINE.map((section) => section.id);

/**
 * The protocol as one document: five sections in one column. The sidebar lists them, with what is left
 * in each; where the sidebar is not shown, a strip on top does.
 * Sections are read once; every field follows its own edits.
 */
export function ProtocolDocument({doc}: {doc: ProtocolDocumentApi}) {
  const {activeId, registerSection, scrollToSection} = useActiveSection(IDS);
  const current = PROTOCOL_OUTLINE.find((section) => section.id === activeId)?.id ?? PROTOCOL_OUTLINE[0].id;
  const left = useSectionsLeft(doc);
  useEffect(() => useProtocolOutline.setState({active: current}), [current]);
  useEffect(() => () => useProtocolOutline.setState({active: null}), []);
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const wanted = sectionOfParam(params.get('section'));
  // A click in the sidebar is a request of its own, also for the section the address names already.
  const request = (location.state as {goToSection?: unknown} | null)?.goToSection === true ? location.key : null;
  const seen = useRef<{wanted: ProtocolSectionId | null; request: string | null} | null>(null);
  // The section the strip just wrote into the URL: it was scrolled to by the click already.
  const written = useRef<ProtocolSectionId | null>(null);
  // Once the document is on screen, and again for each new link or request: scroll to its section.
  useEffect(() => {
    const before = seen.current;
    seen.current = {wanted, request};
    if (wanted === null) return;
    if (written.current === wanted) {
      written.current = null;
      return;
    }
    if (before?.wanted === wanted && (request === null || request === before.request)) return;
    scrollToSection(wanted);
  }, [wanted, request, scrollToSection]);
  // Taken once: the entry is replaced, so that a reload or Back is not a new request.
  useEffect(() => {
    if (request !== null) navigate(location, {replace: true, state: null});
    // Only a new request: the rest are new values every render.
  }, [request]);
  const select = (id: string) => {
    scrollToSection(id);
    const section = PROTOCOL_OUTLINE.find((item) => item.id === id)?.id;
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
      items={PROTOCOL_OUTLINE.map(({id, icon, title}) => ({
        id,
        icon,
        label: t('protocol', title),
        status: <SectionStatus left={left[id]} toRegister={id === 'registration'} />,
      }))}
      activeId={current}
      onSelect={select}
      ariaLabel={t('protocol', 'outlineLabel')}
      current="location"
      listedInSidebar
    >
      <article className="mx-auto max-w-3xl divide-y divide-border/40 px-4 py-8 @[42rem]/section:px-8">
        {PROTOCOL_OUTLINE.map(({id}) => (
          <ProtocolSection key={id} doc={doc} section={id} registerSection={registerSection} />
        ))}
      </article>
    </SectionLayout>
  );
}
