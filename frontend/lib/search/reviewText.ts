/** The strategy as a colleague reads it, to paste into a message or a file. */
import {t} from '@/lib/copy';
import {LIMIT_COPY, limitDetail} from '@/lib/search/limitText';
import {documentToSave, type BlocksStrategy, type StrategyDocument, type Term} from '@/lib/search/strategyDocument';

const LIMIT_KINDS = ['dates', 'languages', 'types', 'humans'] as const;
const SOURCE_COPY = {strategy: 'reusedStrategy', filter: 'reusedFilter'} as const;

function termText(term: Term): string {
  if (term.kind === 'word') return term.text;
  if (term.kind === 'nearby') return t('strategy', 'copyNearby').replace('{{term}}', () => term.text);
  return t('strategy', term.narrower ? 'copyHeadingNarrower' : 'copyHeading').replace('{{term}}', () => term.heading);
}

const conceptLine = ({name, terms}: BlocksStrategy['concepts'][number], index: number): string =>
  `${index + 1}. ${name}: ${terms.map(termText).join('; ') || t('strategy', 'notUsed')}`;

/** One line for each limit, with its reason. */
export const limitLines = (limits: NonNullable<BlocksStrategy['limits']>): string[] =>
  LIMIT_KINDS.flatMap((kind) => {
    const limit = limits[kind];
    if (!limit) return [];
    const value = [t('strategy', LIMIT_COPY[kind]), limitDetail(kind, limits)].filter(Boolean).join(': ');
    return [`${value}. ${t('strategy', 'reason')}: ${limit.reason}`];
  });

/** What a colleague needs to read the query: plain text. */
export function reviewText(document: StrategyDocument, queryText: string): string {
  const stored = documentToSave(document);
  const blocks: [title: string, lines: string[]][] = [
    [t('strategy', 'textLabel'), queryText ? [queryText] : []],
    [t('strategy', 'copyConcepts'), stored.mode === 'blocks' ? stored.concepts.map(conceptLine) : []],
    [
      t('strategy', 'limits'),
      stored.mode === 'blocks' ? limitLines(stored.limits ?? {}) : stored.limits_note ? [stored.limits_note] : [],
    ],
    [
      t('strategy', 'copyReused'),
      stored.reused.flatMap(({kind, note, reference}) => [
        `${t('strategy', SOURCE_COPY[kind])}: ${note}`,
        `${t('strategy', 'reusedReference')}: ${reference}`,
      ]),
    ],
  ];
  return blocks
    .filter(([, lines]) => lines.length > 0)
    .map(([title, lines]) => [title, ...lines].join('\n'))
    .join('\n\n');
}
