/**
 * What the reports say of AI, from the stored facts only: Methods in its "AI use" line, and the PRISMA
 * page as a statement of its own. Plain numbers, never a share but the bound of a random check. A sentence whose figure is zero is left
 * out, and so is one the server holds back (null), because the figure would tell what the AI found in a
 * record that still waits.
 */
import {t} from '@/lib/copy';
import type {screeningAi} from '@/lib/copy/screeningAi';
import type {screeningAiOnly} from '@/lib/copy/screeningAiOnly';
import type {screeningCheck} from '@/lib/copy/screeningCheck';
import {formatCalendarDate} from '@/lib/format-date';
import {answers, grouped, reports} from '@/lib/reporting/counts';
import {fill} from '@/lib/reporting/fill';
import type {MethodsFactsRead} from '@/services/reportingService';

type ScreeningAi = NonNullable<MethodsFactsRead['screening_ai']>;
type Phase = NonNullable<ScreeningAi['title_abstract']>;
type Key = keyof typeof screeningAi;

const records = (n: number): string =>
  n === 1 ? t('reporting', 'mRecordsOne') : fill(t('reporting', 'mRecords'), {n: grouped(n)});

/** A sentence about `n` records; null for none. */
function ofRecords(n: number, one: Key, many: Key): string | null {
  if (n === 0) return null;
  return n === 1 ? t('screeningAi', one) : fill(t('screeningAi', many), {records: records(n)});
}

const ofAnswers = (n: number, key: Key): string | null =>
  n === 0 ? null : fill(t('screeningAi', key), {answers: answers(n)});

function between(first: string, last: string): string {
  const from = formatCalendarDate(first);
  const to = formatCalendarDate(last);
  return from === to ? fill(t('screeningAi', 'mOn'), {date: from}) : fill(t('screeningAi', 'mBetween'), {from, to});
}

function opening({models, prompt_versions: versions, first_read_at: first, last_read_at: last}: Phase): string | null {
  if (first === null || last === null) return null;
  return fill(t('screeningAi', 'mRead'), {
    models: models.join(', '),
    versions: versions.join(', '),
    dates: between(first, last),
  });
}

function changedSentence(n: number): string | null {
  if (n === 0) return null;
  return n === 1 ? t('screeningAi', 'mChangedAfterOne') : fill(t('screeningAi', 'mChangedAfter'), {n: grouped(n)});
}

function firstSentences(first: Phase['ai_first']): (string | null)[] {
  if (!first) return [];
  return [
    ofAnswers(first.findings_shown, 'mFirstShown'),
    ofAnswers(first.placed, 'mFirstPlaced'),
    ofAnswers(first.neither, 'mFirstNeither'),
    ofAnswers(first.followed ?? 0, 'mFollowed'),
    ofAnswers(first.not_followed ?? 0, 'mNotFollowed'),
  ];
}

function secondLookSentence(look: Phase['second_look']): string | null {
  if (look === null) return null;
  const parts = [
    [look.kept, 'mSecondLookKept'],
    [look.changed, 'mSecondLookChanged'],
    [look.waiting, 'mSecondLookWaiting'],
  ] as const;
  const list = parts.filter(([n]) => n > 0).map(([n, key]) => fill(t('screeningAi', key), {n: grouped(n)}));
  if (list.length === 0) return null;
  return fill(t('screeningAi', 'mSecondLook'), {
    records: records(look.kept + look.changed + look.waiting),
    list: list.join(', '),
  });
}

function agreementSentences(agreement: Phase['agreement']): (string | null)[] {
  if (agreement === null) return [];
  const {fitted, not_fitted: not, lost_finding: lost} = agreement;
  if (fitted + not === 0) return [];
  return [
    fill(t('screeningAi', 'mAgreement'), {records: records(fitted + not), fitted: grouped(fitted), not: grouped(not)}),
    ofRecords(lost, 'mLostOne', 'mLost'),
  ];
}

function lineSentences({value, by_hand: byHand, kept, kept_above: above, moves}: Phase['line']): (string | null)[] {
  const list = moves.map((move) => {
    const date = formatCalendarDate(move.at);
    return move.value === null
      ? fill(t('screeningAi', 'mMoveBack'), {date})
      : fill(t('screeningAi', 'mMoveTo'), {n: move.value, date});
  });
  return [
    ...(value === null
      ? []
      : [
          fill(t('screeningAi', byHand ? 'mLineByHand' : 'mLineSuggested'), {n: value}),
          above === null ? null : fill(t('screeningAi', 'mLineAbove'), {above: grouped(above), kept: grouped(kept)}),
          t('screeningAi', 'mLineExcludes'),
        ]),
    list.length === 0 ? null : fill(t('screeningAi', 'mMoves'), {list: list.join('; ')}),
  ];
}

function phaseSentences(phase: Phase): (string | null)[] {
  const start = opening(phase);
  // It read nothing, so nobody was shown anything.
  if (start === null) return [];
  return [
    start,
    ofRecords(phase.read, 'mCurrentOne', 'mCurrent'),
    ofRecords(phase.outdated, 'mOutdatedOne', 'mOutdated'),
    ofRecords(phase.not_scored.no_abstract, 'mNoAbstractOne', 'mNoAbstract'),
    ofRecords(phase.not_scored.failed, 'mFailedOne', 'mFailed'),
    ofAnswers(phase.answers.before, 'mBefore'),
    ofAnswers(phase.answers.after, 'mAfter'),
    changedSentence(phase.answers.changed_after),
    ...firstSentences(phase.ai_first),
    ofRecords(phase.rulings_after, 'mRulingsOne', 'mRulings'),
    secondLookSentence(phase.second_look),
    ...agreementSentences(phase.agreement),
    ofAnswers(phase.full_text_answers_after, 'mFullText'),
    ...lineSentences(phase.line),
  ];
}

type Check = NonNullable<ScreeningAi['checks']>[number];

const ofCheck = (key: keyof typeof screeningCheck, vars: Record<string, string | number> = {}) =>
  fill(t('screeningCheck', key), vars);

/** `n` answers; null for none, and for what an end without a result does not tell. */
const checkAnswers = (n: number | null, one: keyof typeof screeningCheck, many: keyof typeof screeningCheck) =>
  n ? ofCheck(n === 1 ? one : many, {n: grouped(n)}) : null;

/** How a check ended, with its figures as they were stored then. */
function endSentences({ended_how: how, answered, kept, dropped, shown_percent: percent}: Check): string[] {
  const vars = {answered: grouped(answered ?? 0), kept: grouped(kept ?? 0)};
  if (how === null) return [ofCheck('mOpen')];
  if (how === 'given_up') return [ofCheck('mGivenUp', vars)];
  if (dropped === null || percent === null) return [ofCheck('mTooFew', vars)];
  return [ofCheck('mFinished', {...vars, dropped: grouped(dropped)}), ofCheck('mBound', {percent})];
}

type OnlyKey = keyof typeof screeningAiOnly;
const ofOnly = (key: OnlyKey, vars: Record<string, string> = {}) => fill(t('screeningAiOnly', key), vars);

/** Who let the AI decide on the strength of a check, and since when it decides no more. */
function acceptedSentences({accepted_by: by, accepted_at: at, stopped_at: stopped}: Check): string[] {
  // An older server sends no such field.
  if (!at) return [];
  const on = (time: string) => ofOnly('mUtc', {date: formatCalendarDate(time)});
  return [
    by ? ofOnly('accepted', {name: by, date: on(at)}) : ofOnly('acceptedNoName', {date: on(at)}),
    ...(stopped ? [ofOnly('stoppedOn', {date: on(stopped)})] : []),
  ];
}

const LEFT = [
  ['rule', 'mLeftRule'],
  ['seen', 'mLeftSeen'],
  ['text', 'mLeftText'],
  ['duplicate', 'mLeftDuplicate'],
  ['work', 'mLeftWork'],
] as const;

/** What the AI decided alone. While one exclusion of it stands, also that nobody read it and that no guidance accepts that. */
function decisionSentences(ai: NonNullable<MethodsFactsRead['ai_decisions']>): (string | null)[] {
  const {excluded, kept, left_to_people: why} = ai;
  const ofN = (n: number, one: OnlyKey, many: OnlyKey) =>
    n === 0 ? null : ofOnly(n === 1 ? one : many, {n: grouped(n), records: records(n)});
  const reasons = LEFT.filter(([reason]) => why[reason] > 0);
  const left = reasons.reduce((sum, [reason]) => sum + why[reason], 0);
  return [
    ...(excluded === 0
      ? []
      : [
          ofOnly('mExcluded', {records: records(excluded)}),
          ofOnly('mUnread', {records: records(excluded)}),
          ofOnly('mNoGuidance'),
        ]),
    ofN(kept, 'mKept', 'mKept'),
    left === 0
      ? null
      : ofOnly('mLeft', {
          records: records(left),
          list: reasons.map(([reason, key]) => ofOnly(key, {n: grouped(why[reason])})).join(', '),
        }),
    ofN(ai.changed, 'mChangedOne', 'mChanged'),
    ofN(ai.confirmed, 'mConfirmedOne', 'mConfirmed'),
    ofN(ai.taken_back, 'mTakenBackOne', 'mTakenBack'),
    ofN(ai.earlier_criteria, 'mEarlierCriteriaOne', 'mEarlierCriteria'),
    ofN(ai.not_covered, 'mNotCoveredOne', 'mNotCovered'),
  ];
}

function checkSentences(check: Check): (string | null)[] {
  return [
    ofCheck('mCheck', {
      number: check.number,
      model: check.model,
      version: check.prompt_version,
      dates: between(check.started_at, check.ended_at ?? check.started_at),
      people: ofCheck(check.people === 1 ? 'mOnePerson' : 'mTwoPeople'),
      drawn: grouped(check.drawn),
    }),
    ...endSentences(check),
    checkAnswers(check.placed_before, 'mPlacedOne', 'mPlacedMany'),
    checkAnswers(check.seen_before, 'seenOne', 'seenMany'),
    checkAnswers(check.left_the_review, 'mLeftOne', 'mLeftMany'),
    checkAnswers(check.changed_later, 'mChangedOne', 'mChangedMany'),
    ...acceptedSentences(check),
  ];
}

/** `ai` is null while no AI was ever let read here, `decided` while it never decided alone. An older server sends neither. */
export function screeningAiSentences({screening_ai: ai, ai_decisions: decided}: MethodsFactsRead): string[] {
  return [
    ...(ai?.title_abstract ? phaseSentences(ai.title_abstract) : []),
    // An older server sends no such field.
    ...(ai?.checks ?? []).flatMap(checkSentences),
    ...(decided ? decisionSentences(decided) : []),
    ...(ai?.earlier_runs ?? []).map(({ran_at: at, model, records: n}) =>
      fill(t('screeningAi', 'mEarlier'), {records: records(n), date: formatCalendarDate(at), model}),
    ),
  ].filter((sentence) => sentence !== null);
}

/** One sentence per model, which the server lists apart by whether the review question went with the request. */
function searchTermSentences(facts: MethodsFactsRead): string[] {
  const byModel = new Map<string, {offered: number; accepted: number}>();
  // An older server sends no such field.
  for (const {model, offered, accepted} of facts.search_term_suggestions ?? []) {
    const sum = byModel.get(model) ?? {offered: 0, accepted: 0};
    byModel.set(model, {offered: sum.offered + offered, accepted: sum.accepted + accepted});
  }
  return [...byModel].map(([model, {offered, accepted}]) =>
    offered === 0
      ? fill(t('reporting', 'mSearchTermsNone'), {model})
      : fill(t('reporting', accepted === 1 ? 'mSearchTermsOne' : 'mSearchTerms'), {model, accepted, offered}),
  );
}

/**
 * The key terms AI suggested. Null while a figure would tell of a colleague's work, and when there was
 * none. An older server sends no such field.
 */
export function keyTermText({term_suggestions: terms}: MethodsFactsRead): string | null {
  if (!terms) return null;
  const {suggested, used} = terms;
  return [
    fill(t('reporting', suggested === 1 ? 'mTermsOne' : 'mTerms'), {n: grouped(suggested)}),
    fill(t('reporting', used === 1 ? 'mTermsUsedOne' : 'mTermsUsed'), {n: grouped(used)}),
  ].join(' ');
}

/** One sentence per form in which AI suggested answers of a published report. */
function formSentences({forms: facts}: MethodsFactsRead): string[] {
  // An older server sends no such field.
  return (facts?.forms ?? [])
    .filter((form) => form.ai_reports > 0)
    .map((form) =>
      fill(t('reporting', form.kind === 'extraction' ? 'mFormAiExtraction' : 'mFormAiQuality'), {
        models: form.ai_models.join(', ') || t('reporting', 'mFormAiUnnamed'),
        reports: reports(form.ai_reports),
      }),
    );
}

/** The "AI use" of Methods, whose key terms stand beside screening. Null when there is nothing to say. */
export function aiUseText(facts: MethodsFactsRead): string | null {
  return [...searchTermSentences(facts), ...screeningAiSentences(facts), ...formSentences(facts)].join(' ') || null;
}

/** All of it, for a page that says nothing else of the methods. */
export function aiUseStatement(facts: MethodsFactsRead): string | null {
  return [aiUseText(facts), keyTermText(facts)].filter((text) => text !== null).join(' ') || null;
}
