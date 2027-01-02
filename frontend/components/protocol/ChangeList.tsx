import {Fragment, useId, useState} from 'react';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {FieldChange} from '@/lib/protocol/changes';
import {
  changeInWords,
  entryOf,
  labelledQueries,
  queriesIn,
  queryLabel,
  type DatabaseQuery,
} from '@/lib/protocol/databaseQueries';
import {
  fieldLabel,
  listItems,
  PHASE_LABELS,
  PROTOCOL_FIELDS,
  REVIEW_PHASES,
  REVIEW_STATUSES,
  sameValue,
  STAGE_STATES,
  type FieldValue,
  type ProtocolFieldKey,
} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

/** A value as the page words it: a yes/no as Yes or No, a type or status by its label. */
function wording(key: ProtocolFieldKey, value: FieldValue): string {
  const control = PROTOCOL_FIELDS[key].control;
  if (typeof value === 'boolean') return t('protocol', value ? 'changeYes' : 'changeNo');
  if (typeof value !== 'string') return '';
  if (control === 'reviewType') return REVIEW_TYPES[value as ReviewType]?.label ?? value;
  if (control === 'status') {
    const copy = REVIEW_STATUSES.find(([stored]) => stored === value)?.[1];
    return copy ? t('protocol', copy) : value;
  }
  return value;
}

/** A long text shows three lines and the rest on demand; a short one shows as it is. */
const CLAMP_AT = 200;

export function Clamped({text, className}: {text: string; className?: string}) {
  const [open, setOpen] = useState(false);
  const long = text.length > CLAMP_AT || text.split('\n').length > 3;
  return (
    <span className="min-w-0">
      <span className={cn(className, long && !open && 'line-clamp-3')}>{text}</span>
      {long && (
        <Button type="button" variant="ghost" size="xs" className="mt-0.5" onClick={() => setOpen(!open)}>
          {t('protocol', open ? 'showLess' : 'showMore')}
        </Button>
      )}
    </span>
  );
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

/** The phases whose state differs between two stages, each with both states, in words. */
function stageDifferences(a: FieldValue, b: FieldValue): {phase: string; from: string; to: string}[] {
  const was = (a ?? {}) as Record<string, string>;
  const will = (b ?? {}) as Record<string, string>;
  const known: readonly string[] = REVIEW_PHASES;
  const phases = [...known, ...[...new Set([...Object.keys(was), ...Object.keys(will)])].filter((name) => !known.includes(name)).sort()];
  const stateName = (state: string): string => {
    const copy = STAGE_STATES.find(([stored]) => stored === state)?.[1];
    return copy ? t('protocol', copy) : state;
  };
  return phases
    .filter((phase) => (was[phase] ?? 'not_started') !== (will[phase] ?? 'not_started'))
    .map((phase) => ({
      phase: phase in PHASE_LABELS ? t('protocol', PHASE_LABELS[phase as keyof typeof PHASE_LABELS]) : phase,
      from: stateName(was[phase] ?? 'not_started'),
      to: stateName(will[phase] ?? 'not_started'),
    }));
}

/** A database with its query as one text, as the Word file prints it. */
const queryText = (name: string, entry: DatabaseQuery): string => `${queryLabel(name, entry)}:\n${entry.query}`;

/** Every database of two maps by name, with its query on each side. */
function queryPairs(a: FieldValue, b: FieldValue) {
  const [was, will] = [queriesIn(a), queriesIn(b)];
  return [...new Set([...Object.keys(was), ...Object.keys(will)])].sort().map((name) => {
    const [from, to] = [entryOf(was, name), entryOf(will, name)];
    const same = from?.query === to?.query && from?.state === to?.state && from?.base === to?.base;
    return {name, from, to, same, words: from && to ? changeInWords(name, from, to) : null};
  });
}

function QueryChanges({before, after}: {before: FieldValue; after: FieldValue}) {
  const differ = queryPairs(before, after).filter(({same}) => !same);
  if (differ.length > 0) {
    return differ.map(({name, from, to, words}) =>
      words ? (
        <p key={name}>{words}</p>
      ) : (
        <Fragment key={name}>
          {from && <Removed>{queryText(name, from)}</Removed>}
          {to && <Added>{queryText(name, to)}</Added>}
        </Fragment>
      ),
    );
  }
  const stand = labelledQueries(queriesIn(after));
  if (stand.length === 0) return <Kept />;
  return stand.map(([label, query]) => (
    <p key={label} className="whitespace-pre-wrap break-words">{`${label}:\n${query}`}</p>
  ));
}

const Kept = () => <p className="text-muted-foreground">{t('protocol', 'changeKept')}</p>;

function Change({change}: {change: FieldChange}) {
  const control = PROTOCOL_FIELDS[change.key].control;
  if (control === 'stage') {
    const moves = stageDifferences(change.before, change.after).map(({phase, from, to}) =>
      fillCopy(t('protocol', 'changeStage'), {phase, from, to}),
    );
    if (moves.length === 0) return <Kept />;
    return (
      <>
        {moves.map((move) => (
          <p key={move}>{move}</p>
        ))}
      </>
    );
  }
  if (control === 'queries') return <QueryChanges before={change.before} after={change.after} />;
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
  const was = wording(change.key, change.before);
  const will = wording(change.key, change.after);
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

interface Sides {
  theirs: string[];
  mine: string[];
  /** Said under both: what the two have in common, or how they differ when both read the same. */
  common?: string;
}

/** What to read on each side: for a list, the stage or the queries only where they differ, for anything else the value. */
function sidesOf(key: ProtocolFieldKey, theirs: FieldValue, mine: FieldValue): Sides {
  if (PROTOCOL_FIELDS[key].control === 'stage') {
    const phases = stageDifferences(theirs, mine);
    return {theirs: phases.map(({phase, from}) => `${phase}: ${from}`), mine: phases.map(({phase, to}) => `${phase}: ${to}`)};
  }
  if (PROTOCOL_FIELDS[key].control === 'queries') {
    const pairs = queryPairs(theirs, mine);
    const differ = pairs.filter(({same}) => !same);
    const side = (name: string, entry?: DatabaseQuery) => (entry ? queryText(name, entry) : fillCopy(t('protocol', 'queryNone'), {name}));
    const equal = pairs.filter(({same}) => same).map(({name}) => name);
    const common = [
      // The state is in the label of each side; the base alone is on neither.
      ...differ.flatMap(({from, to, words}) => (words && from?.state === to?.state ? [words] : [])),
      ...(equal.length > 0 ? [fillCopy(t('protocol', 'querySame'), {names: equal.join(', ')})] : []),
    ];
    // A chosen field can come to read the same on both sides.
    const none = differ.length === 0 && pairs.length > 0 ? [t('protocol', 'clashNothingElse')] : null;
    return {
      theirs: none ?? differ.map(({name, from}) => side(name, from)),
      mine: none ?? differ.map(({name, to}) => side(name, to)),
      common: common.join(' ') || undefined,
    };
  }
  if (Array.isArray(theirs) && Array.isArray(mine)) {
    const [left, right] = [listItems(theirs), listItems(mine)];
    const [onlyLeft, onlyRight] = [without(left, right), without(right, left)];
    const shared = left.length - onlyLeft.length;
    const reordered = onlyLeft.length === 0 && onlyRight.length === 0 && !sameValue(left, right);
    if (reordered) return {theirs: left, mine: right, common: t('protocol', 'clashOrder')};
    const rest = (all: string[], only: string[]) => (only.length === 0 && all.length > 0 ? [t('protocol', 'clashNothingElse')] : only);
    return {
      theirs: rest(left, onlyLeft),
      mine: rest(right, onlyRight),
      common: shared > 0 ? fillCopy(t('protocol', 'clashShared'), {n: shared}) : undefined,
    };
  }
  const text = (value: FieldValue) => [wording(key, value)].filter((words) => words.trim() !== '');
  return {theirs: text(theirs), mine: text(mine)};
}

function Side({name, lines}: {name: string; lines: string[]}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="min-w-0 space-y-1 rounded-lg bg-muted px-3 py-2">
      <p id={id} className="text-muted-foreground">
        {name}
      </p>
      {lines.map((line, at) => (
        <p key={at} className="whitespace-pre-wrap break-words text-foreground">
          <Clamped text={line} />
        </p>
      ))}
      {lines.length === 0 && <p className="text-muted-foreground">{t('protocol', 'clashEmpty')}</p>}
    </div>
  );
}

interface ClashSidesProps {
  fieldKey: ProtocolFieldKey;
  theirs: FieldValue;
  mine: FieldValue;
  /** What each side is called, when not "Theirs" and "Yours". */
  names?: {theirs: string; mine: string};
  /** When the two stand side by side. */
  columns?: string;
}

/** A field two people changed: two valid values to choose from, so neither is marked as removed or added. */
export function ClashSides({
  fieldKey,
  theirs,
  mine,
  names = {theirs: t('protocol', 'clashTheirs'), mine: t('protocol', 'clashYours')},
  columns = '@[40rem]/view:grid-cols-2',
}: ClashSidesProps) {
  const sides = sidesOf(fieldKey, theirs, mine);
  return (
    <div className="space-y-1.5">
      <div className={cn('grid gap-2', columns)}>
        <Side name={names.theirs} lines={sides.theirs} />
        <Side name={names.mine} lines={sides.mine} />
      </div>
      {sides.common && <p className="text-muted-foreground">{sides.common}</p>}
    </div>
  );
}
