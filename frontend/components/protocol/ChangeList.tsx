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

/** Removed and added text say so in words too, so the colour is never the only cue. */
function Removed({children}: {children: string}) {
  return (
    <div className="flex gap-1.5">
      <span className="sr-only">{t('protocol', 'changeRemoved')}</span>
      <del className="min-w-0 whitespace-pre-wrap break-words rounded-sm bg-destructive/10 px-1 text-foreground decoration-destructive">
        {children}
      </del>
    </div>
  );
}

function Added({children}: {children: string}) {
  return (
    <div className="flex gap-1.5">
      <span className="sr-only">{t('protocol', 'changeAdded')}</span>
      <ins className="min-w-0 whitespace-pre-wrap break-words rounded-sm bg-success/10 px-1 text-foreground decoration-success">
        {children}
      </ins>
    </div>
  );
}

function stageMoves(change: FieldChange): string[] {
  const was = (change.before ?? {}) as Record<string, string>;
  const will = (change.after ?? {}) as Record<string, string>;
  const stateName = (state: string): string => {
    const copy = STAGE_STATES.find(([stored]) => stored === state)?.[1];
    return copy ? t('protocol', copy) : state;
  };
  return REVIEW_PHASES.filter((phase) => (was[phase] ?? 'not_started') !== (will[phase] ?? 'not_started')).map((phase) =>
    t('protocol', 'changeStage')
      .replace('{{phase}}', t('protocol', PHASE_LABELS[phase]))
      .replace('{{from}}', stateName(was[phase] ?? 'not_started'))
      .replace('{{to}}', stateName(will[phase] ?? 'not_started')),
  );
}

function Change({change}: {change: FieldChange}) {
  const control = PROTOCOL_FIELDS[change.key].control;
  if (control === 'stage') {
    return (
      <>
        {stageMoves(change).map((move) => (
          <p key={move}>{move}</p>
        ))}
      </>
    );
  }
  if (Array.isArray(change.before) && Array.isArray(change.after)) {
    const before = change.before;
    const after = change.after;
    return (
      <>
        {before
          .filter((item) => !after.includes(item))
          .map((item) => (
            <Removed key={`-${item}`}>{item}</Removed>
          ))}
        {after
          .filter((item) => !before.includes(item))
          .map((item) => (
            <Added key={`+${item}`}>{item}</Added>
          ))}
      </>
    );
  }
  const was = wording(change, change.before);
  const will = wording(change, change.after);
  return (
    <>
      {was !== '' && <Removed>{was}</Removed>}
      {will !== '' && <Added>{will}</Added>}
    </>
  );
}

/** What a save would store: per changed field, the text taken out and the text put in. */
export function ChangeList({changes, labels}: {changes: FieldChange[]; labels: Record<string, string>}) {
  return (
    <ul aria-label={t('protocol', 'changesLabel')} className="space-y-3 text-[13px]">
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
