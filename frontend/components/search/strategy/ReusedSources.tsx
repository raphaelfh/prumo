/**
 * The published strategies and filters this one builds on. A source without its
 * note or its reference stays in its form.
 */
import {X} from 'lucide-react';
import {useId, useRef, useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {SECTION_HEADING} from '@/components/ui/typography';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {fill} from '@/lib/reporting/fill';
import {oneLine, type StrategyDocument} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';

type Source = StrategyDocument['reused'][number];

/** The bounds of `reused` and `Note` on the server. */
const MAX_SOURCES = 10;
const MAX_NOTE_LENGTH = 2_000;
const KIND_COPY = {strategy: 'reusedStrategy', filter: 'reusedFilter'} as const;
const EMPTY: Source = {kind: 'strategy', note: '', reference: ''};

interface ReusedSourcesProps {
  document: StrategyDocument;
  canReview: boolean;
  locked: boolean;
  onEdit: StrategyDraft['edit'];
  onUnfinished: OnUnfinished;
}

export function ReusedSources({document, canReview, locked, onEdit, onUnfinished}: ReusedSourcesProps) {
  const id = useId();
  const section = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [written, setWritten] = useState<Source>(EMPTY);
  const [missing, setMissing] = useState(false);
  const sources = document.reused;
  const full = sources.length >= MAX_SOURCES;
  useUnfinished(canReview && (written.note.trim() !== '' || written.reference.trim() !== ''), onUnfinished);
  if (!canReview && sources.length === 0) return null;

  const write = (change: Partial<Source>) => {
    setWritten((now) => ({...now, ...change}));
    setMissing(false);
  };
  /** The message under the form is about each box still empty. */
  const refusal = (text: string) => {
    const invalid = missing && text.trim() === '';
    return {'aria-invalid': invalid, 'aria-describedby': invalid ? `${id}-missing` : undefined};
  };
  const add = () => {
    if (locked || full) return;
    const source = {kind: written.kind, note: written.note.trim(), reference: written.reference.trim()};
    const unfinished = !source.note || !source.reference;
    setMissing(unfinished);
    if (unfinished) return;
    // The form goes: its button takes the focus, or the section when the list is now full.
    const next = sources.length + 1 >= MAX_SOURCES ? focusableUntilBlur(section.current) : addButton.current;
    next?.focus();
    onEdit({...document, reused: [...sources, source]});
    setWritten(EMPTY);
    setOpen(false);
  };

  return (
    <section
      ref={section}
      aria-labelledby={`${id}-title`}
      // With no source it is one line: the title, None and the button.
      className={cn('max-w-[36em] gap-2', sources.length > 0 ? 'grid' : 'flex flex-wrap items-center')}
    >
      <h2 id={`${id}-title`} className={cn(SECTION_HEADING, 'min-w-0 flex-1')}>
        {t('strategy', 'reused')}
      </h2>
      {sources.length === 0 && !open && <p className="text-muted-foreground">{t('strategy', 'none')}</p>}
      {sources.length > 0 && (
        <ul className="grid gap-1">
          {sources.map((source, index) => (
            <li key={`${source.reference}-${index}`} className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-xs text-muted-foreground">{t('strategy', KIND_COPY[source.kind])}</p>
                <p className="whitespace-pre-wrap text-foreground">{source.note}</p>
                <p className="text-muted-foreground">{source.reference}</p>
              </div>
              {canReview && (
                <IconButton
                  size="icon-xs"
                  label={fill(t('strategy', 'removeTerm'), {term: source.reference})}
                  icon={<X />}
                  disabled={locked}
                  onClick={() => {
                    // A full list has its button off until the edit is drawn.
                    (full ? focusableUntilBlur(section.current) : addButton.current)?.focus();
                    onEdit({...document, reused: sources.filter((_, i) => i !== index)});
                  }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
      {canReview && (
        <>
          {full && (
            <p id={`${id}-full`} className="text-xs text-muted-foreground">
              {fill(t('strategy', 'reusedFull'), {n: MAX_SOURCES})}
            </p>
          )}
          <div>
            <Button
              ref={addButton}
              variant="outline"
              size="sm"
              disabled={locked || full}
              aria-expanded={open && !full}
              aria-describedby={full ? `${id}-full` : undefined}
              onClick={() => setOpen((shown) => !shown)}
            >
              {t('strategy', 'addReused')}
            </Button>
          </div>
          {open && !full && (
            <form
              aria-labelledby={`${id}-title`}
              className="grid basis-full gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                add();
              }}
            >
              <ToggleGroup
                type="single"
                aria-label={t('strategy', 'reused')}
                value={written.kind}
                disabled={locked}
                onValueChange={(kind) => {
                  if (kind === 'strategy' || kind === 'filter') write({kind});
                }}
              >
                <ToggleGroupItem value="strategy">{t('strategy', 'reusedStrategy')}</ToggleGroupItem>
                <ToggleGroupItem value="filter">{t('strategy', 'reusedFilter')}</ToggleGroupItem>
              </ToggleGroup>
              <div className="grid gap-2">
                <Label htmlFor={`${id}-note`}>{t('strategy', 'reusedNote')}</Label>
                <Textarea
                  id={`${id}-note`}
                  {...refusal(written.note)}
                  size="sm"
                  maxLength={MAX_NOTE_LENGTH}
                  readOnly={locked}
                  value={written.note}
                  onChange={(event) => write({note: event.target.value.replaceAll('\u0000', '')})}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor={`${id}-reference`}>{t('strategy', 'reusedReference')}</Label>
                <Input
                  id={`${id}-reference`}
                  {...refusal(written.reference)}
                  size="sm"
                  maxLength={MAX_NOTE_LENGTH}
                  readOnly={locked}
                  value={written.reference}
                  onChange={(event) => write({reference: oneLine(event.target.value)})}
                />
              </div>
              {missing && (
                <p id={`${id}-missing`} role="alert" className="text-destructive">
                  {t('strategy', 'needSource')}
                </p>
              )}
              <div>
                <Button type="submit" variant="outline" size="sm" disabled={locked}>
                  {t('strategy', 'add')}
                </Button>
              </div>
            </form>
          )}
        </>
      )}
    </section>
  );
}
