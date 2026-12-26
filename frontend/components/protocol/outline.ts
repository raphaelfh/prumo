import {ClipboardList, FileQuestion, FlaskConical, ListChecks, Search} from 'lucide-react';

import type {ProtocolSectionId} from '@/lib/protocol/fields';

/** The five sections of the protocol, in order: what the page draws and the sidebar lists. */
export const PROTOCOL_OUTLINE = [
  {id: 'question', icon: FileQuestion, title: 'sectionQuestion', intro: 'questionIntro'},
  {id: 'eligibility', icon: ListChecks, title: 'sectionEligibility', intro: 'eligibilityIntro'},
  {id: 'searches', icon: Search, title: 'sectionSearches', intro: 'searchesIntro'},
  {id: 'methods', icon: FlaskConical, title: 'sectionMethods', intro: 'methodsIntro'},
  {id: 'registration', icon: ClipboardList, title: 'sectionRegistration', intro: 'registrationIntro'},
] as const satisfies readonly {id: ProtocolSectionId; icon: unknown; title: string; intro: string}[];

/** The sidebar's entry for Registration, by the id `sidebarConfig` gives it. */
export const isRegistrationEntry = (id: string): boolean => id === 'protocol-registration';
