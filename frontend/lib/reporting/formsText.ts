/**
 * What Methods says of data extraction and quality assessment: published reports only, as the server
 * counts them. What prumo does not store is a gap in square brackets for the author, never a guess.
 */
import {t} from '@/lib/copy';
import {grouped, reports, versionsText} from '@/lib/reporting/counts';
import {fill} from '@/lib/reporting/fill';
import type {MethodsFactsRead} from '@/services/reportingService';

type Form = NonNullable<MethodsFactsRead['forms']>['forms'][number];

const KINDS = [
  ['extraction', 'mFormExtraction', 'mFormExtractionGap'],
  ['quality_assessment', 'mFormQuality', 'mFormQualityGap'],
] as const;

/** An older server sends no such count. */
function incompleteSentences({incomplete = 0}: Form): string[] {
  if (incomplete === 0) return [];
  return [fill(t('reporting', incomplete === 1 ? 'mFormIncompleteOne' : 'mFormIncomplete'), {n: grouped(incomplete)})];
}

function peopleSentences({published, by_one: one, by_two: two}: Form): string[] {
  const unknown = published - one - two;
  return [
    ...(one > 0 && two > 0
      ? [fill(t('reporting', 'mFormPeopleBoth'), {one: reports(one), two: grouped(two)})]
      : one > 0
        ? [fill(t('reporting', 'mFormPeopleOne'), {reports: reports(one)})]
        : two > 0
          ? [fill(t('reporting', 'mFormPeopleTwo'), {reports: reports(two)})]
          : []),
    ...(unknown > 0 ? [fill(t('reporting', 'mFormPeopleGap'), {reports: reports(unknown)})] : []),
  ];
}

function settledSentence({differed, settled_by_answerer: answerer, settled_by_other: other}: Form): string {
  if (answerer + other !== differed) return t('reporting', 'mFormSettledGap');
  if (answerer > 0 && other > 0) {
    return fill(t('reporting', 'mFormSettledBoth'), {answerer: grouped(answerer), other: grouped(other)});
  }
  const who = t('reporting', answerer > 0 ? 'mFormByAnswerer' : 'mFormByOther');
  return fill(t('reporting', differed === 1 ? 'mFormSettledIt' : 'mFormSettledAll'), {who});
}

function differenceSentences(form: Form): string[] {
  const {questions_by_two: questions, differed} = form;
  if (questions === 0) return [];
  return [
    fill(t('reporting', questions === 1 ? 'mFormQuestionsOne' : 'mFormQuestions'), {
      questions: grouped(questions),
      differed: differed === 0 ? t('reporting', 'mFormNone') : grouped(differed),
    }),
    ...(differed === 0 ? [] : [settledSentence(form)]),
  ];
}

/** One line per form; a kind without one leaves its gap, once the review has reports. */
export function formLines({forms: facts, counts}: MethodsFactsRead): string[] {
  // An older server sends no such field.
  if (!facts || facts.in_review === 0) return [];
  const {in_review: total} = facts;
  const {selected_outside: outside = 0} = counts;
  // Two figures of the diagram make up the total of the sentences below.
  const split =
    outside === 0
      ? []
      : [fill(t('reporting', 'mInReview'), {total: grouped(total), included: grouped(total - outside), outside: grouped(outside)})];
  const lines = KINDS.flatMap(([kind, opening, gap]) => {
    const forms = facts.forms.filter((form) => form.kind === kind);
    if (forms.length === 0) return [t('reporting', gap)];
    return forms.map((form) =>
      [
        fill(t('reporting', opening), {
          n: grouped(form.published),
          total: reports(facts.in_review),
          form: form.name,
          versions: versionsText(form.versions),
        }),
        ...incompleteSentences(form),
        ...peopleSentences(form),
        ...differenceSentences(form),
        ...(form.by_two > 0 ? [t('reporting', 'mFormSeenGap')] : []),
      ].join(' '),
    );
  });
  return [...split, ...lines];
}
