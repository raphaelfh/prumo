/**
 * The AI-use statement, built from the stored pre-screen rows only. Pure: the PRISMA tab and the
 * later outputs slice both call it.
 *
 * The purpose sentence follows when the suggestions were first shown (`aiVisibleSince`), never the
 * current flag. A key without figures (`recall` null) is either a non-manager's read, where every
 * figure is withheld and the statement says nothing about a blind sample, or a manager's read with
 * no blind sample for that key (`human_positive` is 0, not null), which the statement says.
 */
import {t} from '@/lib/copy';
import {pct} from '@/lib/screening/aiFormat';
import type {CalibrationKeyRead} from '@/services/screeningService';

export interface AiUseStatementInput {
  /** Reviewers per record at title/abstract; null while unknown. */
  reviewerCount: number | null;
  /** When a manager first showed the suggestions to reviewers; null while they are hidden. */
  aiVisibleSince: string | null;
  /** The blind-sample size; null for a non-manager. */
  prefixSize: number | null;
  keys: CalibrationKeyRead[];
}

/** `YYYY-MM-DD` in UTC. */
function day(iso: string): string {
  return new Date(iso).toISOString().slice(0, 10);
}

function intro(reviewerCount: number | null): string[] {
  if (reviewerCount === null) return [];
  return [
    reviewerCount === 1
      ? t('screeningAi', 'statementIntroOne')
      : t('screeningAi', 'statementIntroMany').replace('{{n}}', String(reviewerCount)),
    ...(reviewerCount > 1 ? [t('screeningAi', 'statementConflicts')] : []),
  ];
}

function purpose(aiVisibleSince: string | null): string {
  return aiVisibleSince === null
    ? t('screeningAi', 'statementPurposeHidden')
    : t('screeningAi', 'statementPurposeShown').replace('{{date}}', day(aiVisibleSince));
}

function aiSentence(key: CalibrationKeyRead): string {
  const from = day(key.first_run_at);
  const to = day(key.last_run_at);
  const template = from === to ? t('screeningAi', 'statementAiDay') : t('screeningAi', 'statementAiRange');
  return template
    .replace('{{model}}', key.engine.model)
    .replace('{{provider}}', key.engine.provider)
    .replace('{{name}}', key.prompt.name)
    .replace('{{version}}', key.prompt.version)
    .replace('{{revision}}', String(key.prompt.protocol_revision))
    .replace('{{from}}', from)
    .replace('{{to}}', to)
    .replace('{{date}}', from);
}

function calibrationSentence(key: CalibrationKeyRead, prefixSize: number | null): string | null {
  // Every figure is null for a non-manager: nothing is claimed about a sample they cannot see.
  if (key.human_positive === null || prefixSize === null) return null;
  const {recall, specificity} = key;
  if (recall === null || specificity === null) return t('screeningAi', 'statementNoCalibration');
  return t('screeningAi', 'statementCalibration')
    .replace('{{prefix}}', String(prefixSize))
    .replace('{{recall}}', pct(recall.value))
    .replace('{{rlow}}', pct(recall.low))
    .replace('{{rhigh}}', pct(recall.high))
    .replace('{{humanPositive}}', String(key.human_positive))
    .replace('{{includes}}', t('screeningAi', key.human_positive === 1 ? 'statementIncludesOne' : 'statementIncludesMany'))
    .replace('{{spec}}', pct(specificity.value))
    .replace('{{slow}}', pct(specificity.low))
    .replace('{{shigh}}', pct(specificity.high));
}

/** Paragraphs separated by a blank line, newest configuration first; null when no AI pre-screen ran. */
export function buildAiUseStatement(input: AiUseStatementInput): string | null {
  if (input.keys.length === 0) return null;
  const newestFirst = [...input.keys].sort((a, b) => Date.parse(b.last_run_at) - Date.parse(a.last_run_at));
  const paragraphs = [
    [...intro(input.reviewerCount), purpose(input.aiVisibleSince)].join(' '),
    ...newestFirst.map((key) =>
      [aiSentence(key), calibrationSentence(key, input.prefixSize)].filter((s) => s !== null).join(' '),
    ),
  ];
  return paragraphs.join('\n\n');
}
