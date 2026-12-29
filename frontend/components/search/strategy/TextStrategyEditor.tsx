/**
 * A strategy written as PubMed text. The boxes keep their own text: an answer
 * from the server is shown only in a box that is not being typed in, and a
 * query the server refuses stays in its box while the last good one is kept.
 */
import {useId, useRef, useState} from 'react';
import {createPortal} from 'react-dom';

import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {MAX_QUERY_LENGTH} from '@/lib/search/sources';
import type {TextStrategy} from '@/lib/search/strategyDocument';
import type {StrategyRead} from '@/services/strategyService';

/** `Note` of the server. */
const MAX_NOTE_LENGTH = 2_000;

interface TextStrategyEditorProps {
  document: TextStrategy;
  saved: StrategyRead | null;
  readOnly: boolean;
  /** Where the note on limits is drawn: among the notes for the report. It is kept here because it is saved with the query. */
  noteSlot: HTMLElement | null;
  onEdit: (next: TextStrategy, from?: StrategyRead | null) => void;
  onRefused: (refused: boolean, writtenOn?: StrategyRead | null) => void;
}

const boxesOf = (document: TextStrategy) => ({query: document.query_text, note: document.limits_note ?? ''});

/** Counted in code points, as the server does. */
const tooLong = (query: string) => [...query].length > MAX_QUERY_LENGTH;

export function TextStrategyEditor({document, saved, readOnly, noteSlot, onEdit, onRefused}: TextStrategyEditorProps) {
  const id = useId();
  const noteBox = useRef<HTMLTextAreaElement>(null);
  const source = boxesOf(document);
  const [box, setBox] = useState(source);
  /** What the boxes already account for, and the version it came from or was last saved as. */
  const [seen, setSeen] = useState({...source, saved});
  const [typing, setTyping] = useState(false);

  const isRefused = (next: typeof box) => tooLong(next.query) || next.query.trim() === '';
  const refused = !readOnly && isRefused(box);
  const stale = seen.query !== source.query || seen.note !== source.note;
  if (stale && (readOnly || (!typing && !refused))) {
    setBox(source);
    setSeen({...source, saved});
  } else if (!stale && seen.saved !== saved) {
    setSeen({...seen, saved});
  }

  const change = (next: typeof box) => {
    setBox(next);
    const good = !isRefused(next);
    const query = good ? next.query : document.query_text;
    // Over a newer version nothing is written until the text can be sent: the last good query is that version's.
    if (good || !stale) {
      onEdit(
        {
          ...document,
          query_text: query,
          limits_note: next.note || null,
        },
        stale ? seen.saved : undefined,
      );
      setSeen({query, note: next.note, saved: seen.saved});
    }
    // After the edit: a text that is good again is saved over the version it was refused on.
    onRefused(isRefused(next), stale ? seen.saved : undefined);
  };

  const field = {readOnly, size: 'sm' as const, onFocus: () => setTyping(true), onBlur: () => setTyping(false)};

  return (
    <>
      <div className="grid gap-2">
        {/* The title of the block says it to the eye. */}
        <Label htmlFor={`${id}-query`} className="sr-only">{t('strategy', 'textLabel')}</Label>
        <Textarea
          {...field}
          id={`${id}-query`}
          className="min-h-56 font-mono"
          value={box.query}
          aria-invalid={refused}
          onChange={(event) => change({...box, query: event.target.value.replaceAll('\u0000', '')})}
        />
        {refused && (
          <p role="alert" className="text-destructive">
            {tooLong(box.query)
              ? fill(t('search', 'queryTooLong'), {n: MAX_QUERY_LENGTH.toLocaleString('en-US')})
              : t('strategy', 'queryEmpty')}
          </p>
        )}
        <p className="text-muted-foreground">{t('strategy', 'pubmedOnly')}</p>
      </div>
      {noteSlot &&
        createPortal(
          <div className="grid gap-2">
            <p id={`${id}-about`} className="max-w-[36em] text-muted-foreground">
              {t('strategy', 'textLimitsAbout')}
            </p>
            <Textarea
              {...field}
              ref={noteBox}
              id={`${id}-note`}
              aria-label={t('strategy', 'textLimits')}
              aria-describedby={`${id}-about`}
              placeholder={t('strategy', 'textLimitsPlaceholder')}
              maxLength={MAX_NOTE_LENGTH}
              value={box.note}
              onChange={(event) => change({...box, note: event.target.value.replaceAll('\u0000', '')})}
            />
            {!readOnly && box.note.trim() === '' && (
              <div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    // This button goes as it is pressed.
                    noteBox.current?.focus();
                    change({...box, note: t('strategy', 'noLimitsNote')});
                  }}
                >
                  {t('strategy', 'noLimits')}
                </Button>
              </div>
            )}
          </div>,
          noteSlot,
        )}
    </>
  );
}
