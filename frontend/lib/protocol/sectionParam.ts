import type {ProtocolSectionId} from '@/lib/protocol/fields';

/** What `?section=` may say, including the names older links use. */
const SECTIONS: Record<string, ProtocolSectionId> = {
  overview: 'question',
  details: 'question',
  question: 'eligibility',
  eligibility: 'eligibility',
  searches: 'searches',
  methods: 'methods',
  timeline: 'registration',
  admin: 'registration',
  registration: 'registration',
};

/** The section a link asks for, or null: no scroll for none and for an unknown name. */
export function sectionOfParam(value: string | null): ProtocolSectionId | null {
  return value !== null && Object.hasOwn(SECTIONS, value) ? SECTIONS[value] : null;
}

/** What the page writes. Never `question`: in links that exist today it means Eligibility. */
export const PARAM_OF_SECTION: Record<ProtocolSectionId, string> = {
  question: 'overview',
  eligibility: 'eligibility',
  searches: 'searches',
  methods: 'methods',
  registration: 'registration',
};
