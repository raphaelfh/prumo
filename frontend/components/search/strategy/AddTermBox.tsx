/**
 * The one box of a concept. Enter adds its text as a phrase; while it has text,
 * the other ways to add stand under it, and with none the keywords of the
 * protocol are one press away.
 */
import {useId, useState} from 'react';

import {Choice} from '@/components/search/strategy/Choice';
import {SynonymList} from '@/components/search/strategy/SynonymList';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import type {TermBox} from '@/hooks/search/useTermBox';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {
  canBeNearby,
  collapse,
  hasTerm,
  termProblem,
  type BlocksStrategy,
} from '@/lib/search/strategyDocument';

interface AddTermBoxProps {
  box: TermBox;
  concept: BlocksStrategy['concepts'][number];
  /** Those of the protocol, each once. */
  keywords: string[];
  disabled: boolean;
  /** The id of the line that says why it is disabled. */
  reasonId?: string;
  boxRef: React.RefObject<HTMLInputElement | null>;
  rootRef: React.RefObject<HTMLDivElement | null>;
}

const wayButtons = (group: Element | null) => [...(group?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])];

export function AddTermBox({box, concept, keywords, disabled, reasonId, boxRef, rootRef}: AddTermBoxProps) {
  const errorId = useId();
  const moreId = useId();
  const nearbyId = useId();
  const [open, setOpen] = useState(false);
  const {problem, headings} = box;

  const typed = collapse(box.text);
  const hasText = typed !== '';
  const ids = [problem ? errorId : '', hasText ? moreId : '', reasonId ?? ''];
  const describedBy = ids.join(' ').trim();
  const off = disabled || box.pending;
  const left = keywords.filter((keyword) => !hasTerm(concept, {kind: 'word', text: keyword}));
  const holdsTyped = (keyword: string) => collapse(keyword).toLowerCase().includes(typed.toLowerCase());
  // Never beside the headings: of the same words, nothing would tell one from the other.
  const shown = headings || (!typed && !open) ? [] : left.filter(holdsTyped);
  const {synonyms} = box;

  /** Escape closes the headings, then the keywords; the text stays. */
  const closeOnEscape = (event: React.KeyboardEvent) => {
    if (event.key !== 'Escape') return false;
    if (headings) box.closeHeadings();
    else if (open && !typed) {
      setOpen(false);
      boxRef.current?.focus();
    } else return false;
    event.preventDefault();
    return true;
  };

  const downFromBox = (event: React.KeyboardEvent) => {
    if (closeOnEscape(event) || event.key !== 'ArrowDown') return;
    const first = wayButtons(rootRef.current?.querySelector('[data-ways]') ?? null)[0];
    if (!first) return;
    event.preventDefault();
    first.focus();
  };

  const walkWays = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (closeOnEscape(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      boxRef.current?.focus();
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const all = wayButtons(event.currentTarget.closest('[data-ways]'));
    const at = all.indexOf(event.currentTarget);
    if (event.key === 'ArrowDown') all[at + 1]?.focus();
    else (all[at - 1] ?? boxRef.current)?.focus();
  };

  return (
    <div ref={rootRef} data-term-box className="grid gap-1 [@media(pointer:coarse)]:gap-3">
      <form
        className="grid gap-1 [@media(pointer:coarse)]:gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          box.add('word');
        }}
      >
        <Input
          ref={boxRef}
          size="sm"
          aria-label={t('strategy', 'addTerm')}
          placeholder={t('strategy', 'addTerm')}
          aria-invalid={problem?.invalid ?? false}
          aria-describedby={describedBy === '' ? undefined : describedBy}
          // A second lookup cannot start before the first is answered.
          readOnly={off}
          value={box.text}
          onKeyDown={downFromBox}
          onChange={(event) => box.write(event.target.value)}
        />
        {typed && (
          <div
            role="group"
            data-ways
            aria-label={t('strategy', 'waysToAdd')}
            className="flex flex-wrap gap-2"
          >
            <Button type="submit" variant="outline" size="sm" disabled={off} onKeyDown={walkWays}>
              {t('strategy', 'addPhrase')}
            </Button>
            {canBeNearby(typed) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={off}
                aria-describedby={nearbyId}
                onClick={() => box.add('nearby')}
                onKeyDown={walkWays}
              >
                {t('strategy', 'addNearby')}
              </Button>
            )}
            <Button type="button" variant="outline" size="sm" disabled={off} onClick={box.lookUp} onKeyDown={walkWays}>
              {t('strategy', 'lookUp')}
            </Button>
          </div>
        )}
        {canBeNearby(typed) && (
          <p id={nearbyId} className="text-xs text-muted-foreground">
            {t('strategy', 'nearbyHelp')}
          </p>
        )}
      </form>
      {typed && (
        <span id={moreId} className="sr-only">
          {t('strategy', 'moreWays')}
        </span>
      )}
      {problem && (
        <p id={errorId} role="alert" className="text-destructive">
          {problem.text}
        </p>
      )}
      {/* Always there, so that a change in it is announced. */}
      <p role="status" className="text-xs text-muted-foreground empty:sr-only">
        {box.status}
      </p>
      {headings && (
        <ul aria-label={t('strategy', 'meshHeadings')} className="flex flex-wrap gap-1.5 [@media(pointer:coarse)]:gap-3">
          {headings.map((heading) => (
            <li key={heading} className="min-w-0 max-w-full has-[>div]:w-full">
              <Choice
                text={heading}
                compact={heading}
                short={t('strategy', 'add')}
                name={fill(t('strategy', 'addSynonym'), {term: heading})}
              >
                {(face) => (
                  <Button
                    variant="outline"
                    size="xs"
                    className="max-w-full"
                    disabled={off}
                    onClick={() => box.pick(heading)}
                    onKeyDown={closeOnEscape}
                    {...face}
                  />
                )}
              </Choice>
            </li>
          ))}
        </ul>
      )}
      {headings && <p className="text-xs text-muted-foreground">{t('strategy', 'lookUpSends')}</p>}
      {!typed && left.length > 0 && (
        <div>
          <Button
            variant="ghost"
            size="sm"
            disabled={off}
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            onKeyDown={closeOnEscape}
          >
            {t('strategy', 'keywords')}
          </Button>
        </div>
      )}
      {typed && shown.length > 0 && <p className="text-muted-foreground">{t('strategy', 'keywords')}</p>}
      {shown.length > 0 && (
        <ul data-keywords aria-label={t('strategy', 'keywords')} className="flex flex-wrap gap-1.5 [@media(pointer:coarse)]:gap-3">
          {shown.map((keyword) => {
            const name = fill(t('strategy', 'addSynonym'), {term: keyword});
            return (
              <li key={keyword} className="min-w-0 max-w-full has-[>div]:w-full">
                <Choice text={keyword} compact={keyword} short={t('strategy', 'add')} name={name}>
                  {(face) => (
                    <Button
                      variant="outline"
                      size="xs"
                      className="max-w-full"
                      disabled={off}
                      onKeyDown={closeOnEscape}
                      onClick={(event) => {
                        // A keyword taken goes with its button: the focus moves to a neighbour first.
                        if (!termProblem(keyword)) {
                          const list = event.currentTarget.closest('[data-keywords]');
                          const all = [...(list?.querySelectorAll<HTMLElement>('button') ?? [])];
                          const at = all.indexOf(event.currentTarget);
                          (all[at + 1] ?? all[at - 1] ?? boxRef.current)?.focus();
                        }
                        box.addKeyword(keyword);
                      }}
                      {...face}
                      aria-label={name}
                    />
                  )}
                </Choice>
              </li>
            );
          })}
        </ul>
      )}
      {synonyms && synonyms.length > 0 && (
        <SynonymList
          synonyms={synonyms}
          disabled={off}
          onAdd={(synonym) => {
            // The last one closes the list.
            if (synonyms.length === 1) boxRef.current?.focus();
            box.addKeyword(synonym);
          }}
          onDismiss={box.dismissSynonyms}
        />
      )}
    </div>
  );
}
