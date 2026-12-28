/**
 * The copies of one group, the kept one first. Wide: columns that share the width, the
 * kept one fixed, the others at least 240px and scrolling. Under 800px: a card per copy
 * with only the rows in which it differs. Rows that are equal in all copies fold into one
 * quiet line each. Every copy is a labelled group, and every value carries its field's name.
 */
import type {ReactNode} from 'react';

import {Checkbox} from '@/components/ui/checkbox';
import {KbdBadge} from '@/components/ui/kbd-badge';
import {t} from '@/lib/copy';
import {
  differingRows,
  equalRows,
  isPair,
  isTicked,
  sourceLabel,
  whyAlike,
  whyUnticked,
  type GroupField,
  type Ticks,
} from '@/lib/duplicates/groups';
import {cn} from '@/lib/utils';
import type {DuplicateCopyRead, DuplicateGroupRead} from '@/services/duplicateGroupsService';

/** The narrowest column. With more copies than fit, every column has this width. */
const COLUMN_PX = 240;
/** The last copy that has a digit of its own. */
const LAST_KEY = 9;

const FIELD_LABEL: Record<GroupField, Parameters<typeof t<'duplicates'>>[1]> = {
  title: 'fieldTitle',
  authors: 'fieldAuthors',
  publication_year: 'fieldYear',
  journal_title: 'fieldJournal',
  doi: 'fieldDoi',
  pmid: 'fieldPmid',
  abstract: 'fieldAbstract',
  ingestion_source: 'fieldSource',
  has_pdf: 'fieldPdf',
};

const WORK_LABEL = {
  extraction: 'workExtraction',
  full_text: 'workFullText',
  title_abstract: 'workTitleAbstract',
} as const;

function fieldText(copy: DuplicateCopyRead, field: GroupField): string {
  switch (field) {
    case 'authors':
      return copy.authors.join('; ');
    case 'ingestion_source':
      return sourceLabel(copy.ingestion_source);
    case 'has_pdf':
      return copy.has_pdf ? t('duplicates', 'yes') : t('duplicates', 'no');
    default:
      return copy[field] == null ? '' : String(copy[field]);
  }
}

/** The element of a copy, for the key that ticks it. */
export const copyElementId = (articleId: string) => `duplicate-copy-${articleId}`;

const tickId = (articleId: string) => `${copyElementId(articleId)}-tick`;

/**
 * Bring a copy into view, clear of the fixed column (the scroller's `scrollPaddingLeft`),
 * then its tick: a copy taller than the window counts as in view with its tick above it.
 */
export function showCopy(articleId: string) {
  for (const id of [copyElementId(articleId), tickId(articleId)]) {
    document.getElementById(id)?.scrollIntoView({block: 'nearest', inline: 'nearest'});
  }
}

interface Props {
  group: DuplicateGroupRead;
  ticks: Ticks;
  onTick: (articleId: string, ticked: boolean) => void;
  busy: boolean;
  /** Under 800px: cards instead of columns. */
  narrow: boolean;
  myName?: string;
}

export function DuplicateGroupTable({group, ticks, onTick, busy, narrow, myName}: Props) {
  const {copies} = group;
  const [kept] = copies;
  const rows = differingRows(copies);

  const items = copies.map((copy, index) => (
    <Copy
      key={copy.article_id}
      copy={copy}
      number={index + 1}
      // The kept card shows every row in which some copy differs from it.
      rows={narrow && index > 0 ? differingRows([kept, copy]) : rows}
      narrow={narrow}
      why={index > 0 ? (whyUnticked(group, copy, myName) ?? whyAlike(copy)) : null}
      tick={
        index === 0 || isPair(group) ? null : (
          <Tick
            copy={copy}
            number={index + 1}
            checked={isTicked(copy, ticks)}
            disabled={busy}
            onChange={(ticked) => onTick(copy.article_id, ticked)}
          />
        )
      }
    />
  ));

  return (
    <div className="flex flex-col gap-3">
      {narrow ? (
        <div className="flex flex-col gap-2">{items}</div>
      ) : (
        <section
          aria-label={t('duplicates', 'copiesRegion')}
          tabIndex={0}
          className="overflow-x-auto rounded-md border border-border/40 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          style={{scrollPaddingLeft: COLUMN_PX}}
        >
          <div
            className="grid"
            style={{
              // As wide as its columns: a fixed column goes no further than the edge of its grid.
              minWidth: copies.length * COLUMN_PX,
              gridTemplateColumns: `repeat(${copies.length}, minmax(${COLUMN_PX}px, 1fr))`,
              gridTemplateRows: `auto repeat(${rows.length}, auto)`,
            }}
          >
            {items}
          </div>
        </section>
      )}
      <EqualRows copy={kept} fields={equalRows(copies)} />
      {group.more > 0 && (
        <p className="text-[13px] text-muted-foreground">
          {group.more === 1
            ? t('duplicates', 'moreCopiesOne')
            : t('duplicates', 'moreCopies').replace('{{n}}', String(group.more))}
        </p>
      )}
    </div>
  );
}

const whyId = (copy: DuplicateCopyRead) => `${copyElementId(copy.article_id)}-why`;

function Copy({
  copy,
  number,
  rows,
  narrow,
  why,
  tick,
}: {
  copy: DuplicateCopyRead;
  number: number;
  rows: GroupField[];
  narrow: boolean;
  why: string | null;
  tick: ReactNode;
}) {
  const kept = number === 1;
  const source = sourceLabel(copy.ingestion_source);
  const notes = [
    copy.work && t('duplicates', WORK_LABEL[copy.work]),
    copy.selected && t('duplicates', 'selectedOutside'),
    copy.in_study && t('duplicates', 'inStudy'),
  ].filter((note): note is string => Boolean(note));

  return (
    <div
      id={copyElementId(copy.article_id)}
      role="group"
      aria-label={
        kept
          ? t('duplicates', 'keptCopy').replace('{{source}}', source)
          : t('duplicates', 'copyNumber').replace('{{n}}', String(number)).replace('{{source}}', source)
      }
      // The tick says it where there is one.
      aria-describedby={why && !tick ? whyId(copy) : undefined}
      className={cn(
        'min-w-0 bg-card',
        narrow
          ? 'rounded-md border border-border/40'
          : // The fixed column carries the line on its own right edge: it stays while the rest scrolls.
            'grid grid-rows-subgrid border-border/40 not-first:not-last:border-r first:sticky first:left-0 first:z-10 first:border-r',
      )}
      style={narrow ? undefined : {gridRow: `span ${rows.length + 1}`}}
    >
      <div className="flex min-w-0 flex-col gap-1 p-3 text-[13px]">
        <p className="flex items-center gap-2 text-muted-foreground">
          {kept ? (
            <span className="font-semibold text-foreground">{t('duplicates', 'kept')}</span>
          ) : (
            <span>{t('duplicates', 'copyHeading').replace('{{n}}', String(number))}</span>
          )}
          <span>{source}</span>
        </p>
        {tick}
        {why && (
          <p id={whyId(copy)} className="max-w-[36em] break-words text-foreground">
            {why}
          </p>
        )}
        {notes.map((note) => (
          <p key={note} className="text-muted-foreground">
            {note}
          </p>
        ))}
      </div>
      {rows.length > 0 && (
        <dl
          className={narrow ? 'flex flex-col' : 'grid grid-rows-subgrid'}
          style={narrow ? undefined : {gridRow: `span ${rows.length}`}}
        >
          {rows.map((field) => (
            <div key={field} className="min-w-0 border-t border-border/40 px-3 py-2">
              <dt className="text-xs text-muted-foreground">{t('duplicates', FIELD_LABEL[field])}</dt>
              <dd
                className={cn(
                  'max-w-[36em] break-words text-[13px] text-foreground',
                  !fieldText(copy, field) && 'text-muted-foreground',
                )}
              >
                {fieldText(copy, field) || t('duplicates', 'noValue')}
              </dd>
            </div>
          ))}
        </dl>
      )}
    </div>
  );
}

function Tick({
  copy,
  number,
  checked,
  disabled,
  onChange,
}: {
  copy: DuplicateCopyRead;
  number: number;
  checked: boolean;
  disabled: boolean;
  onChange: (ticked: boolean) => void;
}) {
  const id = tickId(copy.article_id);
  return (
    <div className="flex items-center gap-2">
      <Checkbox
        id={id}
        checked={checked}
        disabled={disabled}
        aria-label={t('duplicates', 'sameAsKeptCopy').replace('{{n}}', String(number))}
        aria-describedby={whyId(copy)}
        onCheckedChange={(value) => onChange(value === true)}
        // Only for the keyboard: a scroll between press and release takes the tick from under the finger.
        onFocus={(event) => {
          if (event.currentTarget.matches(':focus-visible')) showCopy(copy.article_id);
        }}
      />
      <label htmlFor={id} className="flex flex-1 items-center text-foreground [@media(pointer:coarse)]:min-h-11">
        {t('duplicates', 'sameAsKept')}
      </label>
      {number <= LAST_KEY && <KbdBadge keys={[String(number)]} />}
    </div>
  );
}

function EqualRows({copy, fields}: {copy: DuplicateCopyRead; fields: GroupField[]}) {
  const filled = fields.filter((field) => fieldText(copy, field));
  if (filled.length === 0) return null;
  return (
    <ul aria-label={t('duplicates', 'equalRows')} className="flex flex-col gap-0.5 px-3 text-[13px] text-muted-foreground">
      {filled.map((field) => (
        <li key={field} className="flex min-w-0 gap-2">
          <span className="w-16 shrink-0">{t('duplicates', FIELD_LABEL[field])}</span>
          <span className="min-w-0 truncate">{fieldText(copy, field)}</span>
        </li>
      ))}
    </ul>
  );
}
