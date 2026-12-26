/**
 * A strategy written as PubMed text. The boxes keep their own text: an answer
 * from the server is shown only in a box that is not being typed in, and a
 * query the server refuses stays in its box while the last good one is kept.
 */
import {useEffect, useId, useRef, useState} from 'react';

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
  /** `null`: a new one, not written yet. */
  document: TextStrategy | null;
  saved: StrategyRead | null;
  readOnly: boolean;
  /** Focus the query box on mounting. */
  autoFocus: boolean;
  onEdit: (next: TextStrategy, from?: StrategyRead | null) => void;
  onRefused: (refused: boolean, writtenOn?: StrategyRead | null) => void;
}

const boxesOf = (document: TextStrategy | null) => ({
  query: document?.query_text ?? '',
  note: document?.limits_note ?? '',
});

/** Counted in code points, as the server does. */
const tooLong = (query: string) => [...query].length > MAX_QUERY_LENGTH;

export function TextStrategyEditor({document, saved, readOnly, autoFocus, onEdit, onRefused}: TextStrategyEditorProps) {
  const id = useId();
  const queryBox = useRef<HTMLTextAreaElement>(null);
  const source = boxesOf(document);
  const [box, setBox] = useState(source);
  /** What the boxes already account for, and the version it came from or was last saved as. */
  const [seen, setSeen] = useState({...source, saved});
  const [typing, setTyping] = useState(false);

  const isRefused = (next: typeof box) =>
    tooLong(next.query) ||
    (next.query.trim() === '' && (document !== null || next.query !== '' || next.note.trim() !== ''));
  const refused = !readOnly && isRefused(box);
  const stale = seen.query !== source.query || seen.note !== source.note;
  if (stale && (readOnly || (!typing && !refused))) {
    setBox(source);
    setSeen({...source, saved});
  } else if (!stale && seen.saved !== saved) {
    setSeen({...seen, saved});
  }

  useEffect(() => {
    if (autoFocus) queryBox.current?.focus();
  }, [autoFocus]);

  const change = (next: typeof box) => {
    setBox(next);
    const good = next.query.trim() !== '' && !tooLong(next.query);
    const query = good ? next.query : document?.query_text;
    // A new strategy starts at its first good query. Over a newer version nothing is
    // written until the text can be sent: the last good query is that version's.
    if (query !== undefined && (good || !stale)) {
      onEdit(
        {
          ...(document ?? {version: 1, mode: 'text', known_articles: [], reused: []}),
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
    <div className="grid max-w-[36em] gap-3">
      <div className="grid gap-2">
        <Label htmlFor={`${id}-query`}>{t('strategy', 'textLabel')}</Label>
        <Textarea
          {...field}
          ref={queryBox}
          id={`${id}-query`}
          className="min-h-24"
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
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-note`}>{t('strategy', 'textLimits')}</Label>
        <Textarea
          {...field}
          id={`${id}-note`}
          maxLength={MAX_NOTE_LENGTH}
          value={box.note}
          onChange={(event) => change({...box, note: event.target.value.replaceAll('\u0000', '')})}
        />
      </div>
    </div>
  );
}
