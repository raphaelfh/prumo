import {t} from '@/lib/copy';
import type {FieldChange} from '@/lib/protocol/changes';
import {
  fieldLabel,
  PHASE_LABELS,
  PROTOCOL_FIELDS,
  REVIEW_PHASES,
  REVIEW_STATUSES,
  STAGE_STATES,
  type FieldValue,
} from '@/lib/protocol/fields';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

/** A value as the page words it: a yes/no as Yes or No, a type or status by its label. */
function wording(change: FieldChange, value: FieldValue): string {
  const control = PROTOCOL_FIELDS[change.key].control;
  if (typeof value === 'boolean') return t('protocol', value ? 'changeYes' : 'changeNo');
  if (typeof value !== 'string') return '';
  if (control === 'reviewType') return REVIEW_TYPES[value as ReviewType]?.label ?? value;
  if (control === 'status') {
    const copy = REVIEW_STATUSES.find(([stored]) => stored === value)?.[1];
    return copy ? t('protocol', copy) : value;
  }
  return value;
}

/** Removed and added text say so in words and in a sign, so the tint is never the only cue. */
function Mark({sign, word, tone, children}: {sign: string; word: string; tone: 'removed' | 'added'; children: string}) {
  const Tag = tone === 'removed' ? 'del' : 'ins';
  return (
    <div className="flex gap-1.5">
      <span aria-hidden="true" className="w-3 shrink-0 text-center text-muted-foreground">
        {sign}
      </span>
      <span className="sr-only">{word}</span>
      <Tag
        className={
          tone === 'removed'
            ? 'min-w-0 whitespace-pre-wrap break-words rounded-sm bg-destructive/10 px-1 text-foreground line-through decoration-destructive'
            : 'min-w-0 whitespace-pre-wrap break-words rounded-sm bg-success/10 px-1 text-foreground no-underline'
        }
      >
        {children}
      </Tag>
    </div>
  );
}

const Removed = ({children}: {children: string}) => (
  <Mark sign={'\u2212'} word={t('protocol', 'changeRemoved')} tone="removed">
    {children}
  </Mark>
);
const Added = ({children}: {children: string}) => (
  <Mark sign="+" word={t('protocol', 'changeAdded')} tone="added">
    {children}
  </Mark>
);

/** Items of `from` that `against` does not hold, counting repeats. */
function without(from: string[], against: string[]): string[] {
  const rest = [...against];
  return from.filter((item) => {
    const at = rest.indexOf(item);
    if (at < 0) return true;
    rest.splice(at, 1);
    return false;
  });
}

function stageMoves(change: FieldChange): string[] {
  const was = (change.before ?? {}) as Record<string, string>;
  const will = (change.after ?? {}) as Record<string, string>;
  const known: readonly string[] = REVIEW_PHASES;
  const phases = [...known, ...[...new Set([...Object.keys(was), ...Object.keys(will)])].filter((name) => !known.includes(name)).sort()];
  const stateName = (state: string): string => {
    const copy = STAGE_STATES.find(([stored]) => stored === state)?.[1];
    return copy ? t('protocol', copy) : state;
  };
  return phases
    .filter((phase) => (was[phase] ?? 'not_started') !== (will[phase] ?? 'not_started'))
    .map((phase) =>
      t('protocol', 'changeStage')
        .replace('{{phase}}', phase in PHASE_LABELS ? t('protocol', PHASE_LABELS[phase as keyof typeof PHASE_LABELS]) : phase)
        .replace('{{from}}', stateName(was[phase] ?? 'not_started'))
        .replace('{{to}}', stateName(will[phase] ?? 'not_started')),
    );
}

const Kept = () => <p className="text-muted-foreground">{t('protocol', 'changeKept')}</p>;

function Change({change}: {change: FieldChange}) {
  const control = PROTOCOL_FIELDS[change.key].control;
  if (control === 'stage') {
    const moves = stageMoves(change);
    if (moves.length === 0) return <Kept />;
    return (
      <>
        {moves.map((move) => (
          <p key={move}>{move}</p>
        ))}
      </>
    );
  }
  if (Array.isArray(change.before) && Array.isArray(change.after)) {
    const before = change.before;
    const after = change.after;
    const gone = without(before, after);
    const added = without(after, before);
    if (before.length === 0 && after.length === 0) return <Kept />;
    const reordered = gone.length === 0 && added.length === 0 && before.some((item, at) => item !== after[at]);
    return (
      <>
        {gone.map((item, at) => (
          <Removed key={`-${at}`}>{item}</Removed>
        ))}
        {added.map((item, at) => (
          <Added key={`+${at}`}>{item}</Added>
        ))}
        {reordered && <p className="text-muted-foreground">{t('protocol', 'changeOrder')}</p>}
        {gone.length === 0 && added.length === 0 && !reordered && after.map((item, at) => <p key={at}>{item}</p>)}
      </>
    );
  }
  const was = wording(change, change.before);
  const will = wording(change, change.after);
  // A field chosen over a stored text can read the same as before: it is shown as it stands.
  if (was === will) return will === '' ? <Kept /> : <p className="whitespace-pre-wrap break-words">{will}</p>;
  return (
    <>
      {was !== '' && <Removed>{was}</Removed>}
      {will !== '' && <Added>{will}</Added>}
    </>
  );
}

/** What a save would store: per changed field, the text taken out and the text put in. */
export function ChangeList({
  changes,
  labels,
  label = t('protocol', 'changesLabel'),
}: {
  changes: FieldChange[];
  labels: Record<string, string>;
  /** What the list is: a save, a version, a restore. */
  label?: string;
}) {
  return (
    <ul aria-label={label} className="space-y-3 text-[13px]">
      {changes.map((change) => (
        <li key={change.key} className="space-y-1">
          <p className="font-medium text-foreground">{fieldLabel(change.key, labels)}</p>
          <div className="space-y-1">
            <Change change={change} />
          </div>
        </li>
      ))}
    </ul>
  );
}
