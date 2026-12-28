/**
 * The Key terms view of the side panel, on a record as on the home: the field to add one, the terms
 * by criterion, and what the person hid. A word taken away keeps its place with Undo until another
 * record opens. Loading and failing stay in here.
 *
 * It never says that a colleague did something: a word of theirs that comes or goes does so in silence.
 */
import {useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Switch} from '@/components/ui/switch';
import {useAuth} from '@/contexts/AuthContext';
import type {TermPanel} from '@/hooks/screening/useTermPanel';
import {t} from '@/lib/copy';
import {sameTerm, termGroups} from '@/lib/screening/termGroups';
import {termLook} from '@/lib/screening/termMarks';
import {toggleMarks, useMarksShown} from '@/lib/screening/termSettings';
import type {KeyTermRead, KeyTermsRead} from '@/services/keyTermsService';

import {LoadingState} from '../ScreeningParts';
import {AddTerm} from './AddTerm';
import {TermRow, WordButton} from './TermRow';

interface KeyTermsViewProps {
  terms: TermPanel;
  /** The element id of the side panel. */
  panelId: string;
  /** Finds a word in the PDF of the record; left out where there is none. */
  onFind?: (word: string) => void;
  /** After the field to add one. */
  children?: ReactNode;
}

interface Taken {
  term: KeyTermRead;
  /** Its place in the list it was taken from. */
  at: number;
}

/** The terms with those just taken away in their places, while the read agrees that they are gone. */
function withTaken(read: KeyTermsRead, taken: readonly Taken[]) {
  const terms = [...read.terms];
  const gone = new Set<string>();
  const there = new Set(terms.map(sameTerm));
  const hidden = new Set(read.hidden.map(sameTerm));
  [...taken]
    .sort((a, b) => a.at - b.at)
    .forEach(({term, at}) => {
      const same = sameTerm(term);
      if (there.has(same) || (!term.mine && !hidden.has(same))) return;
      terms.splice(at, 0, term);
      gone.add(same);
    });
  return {terms, gone};
}

export function KeyTermsView({terms, panelId, onFind, children}: KeyTermsViewProps) {
  const {read, isUnread, placeKey, note, targets} = terms;
  const boxRef = useRef<HTMLDivElement>(null);
  const [taken, setTaken] = useState<readonly Taken[]>([]);
  const [seen, setSeen] = useState(placeKey);
  if (seen !== placeKey) {
    setSeen(placeKey);
    setTaken([]);
  }

  const toHeading = () => document.getElementById(panelId)?.querySelector('h2')?.focus();
  /** The button that was pressed goes with what it did: the focus follows its word. */
  const pressed = useRef<{button: Element; word?: string} | null>(null);
  const press = (act: () => void, word?: string) => () => {
    pressed.current = document.activeElement && {button: document.activeElement, word};
    act();
  };
  useLayoutEffect(() => {
    const was = pressed.current;
    if (!was || was.button.isConnected) return;
    pressed.current = null;
    if (document.activeElement !== document.body) return;
    const row = [...(boxRef.current?.querySelectorAll('[data-word]') ?? [])].find(
      (one) => one.getAttribute('data-word') === was.word,
    );
    const next = row?.querySelector('button');
    if (next) next.focus();
    else toHeading();
  });

  let list: ReactNode = <LoadingState />;
  if (isUnread) {
    list = (
      <div className="flex flex-wrap items-center gap-2">
        <p>{t('keyTerms', 'notRead')}</p>
        <Button type="button" variant="outline" size="xs" onClick={press(terms.reload)}>
          {t('screeningRead', 'retry')}
        </Button>
      </div>
    );
  } else if (read) {
    const {terms: shown, gone} = withTaken(read, taken);
    const groups = termGroups(shown, read, terms.rows);
    const hidden = read.can_add ? read.hidden.filter((term) => !gone.has(sameTerm(term))) : [];
    const take = (term: KeyTermRead) => {
      setTaken([...taken.filter((one) => sameTerm(one.term) !== sameTerm(term)), {term, at: shown.indexOf(term)}]);
      terms.takeAway(term);
    };
    const undo = (term: KeyTermRead) => {
      setTaken(taken.filter((one) => sameTerm(one.term) !== sameTerm(term)));
      terms.putBack(term, shown.indexOf(term));
    };
    list = (
      <>
        {groups.length === 0 && <p className="text-muted-foreground">{t('keyTerms', 'none')}</p>}
        {groups.map(({key, number, title, terms: ofGroup}) => (
          <Group key={key} number={number} title={title}>
            {ofGroup.map((term) => {
              const same = sameTerm(term);
              return (
                <TermRow
                  key={same}
                  term={term}
                  look={termLook(read, term)}
                  of={key === 'gone' || key === 'others' ? term.criterion_text : null}
                  onFind={onFind}
                  isTaken={gone.has(same)}
                  onTake={read.can_add && !(term.mine && !term.id) ? press(() => take(term), same) : undefined}
                  onUndo={press(() => undo(term), same)}
                />
              );
            })}
          </Group>
        ))}
        {hidden.length > 0 && (
          <Group title={t('keyTerms', 'groupHidden')}>
            {hidden.map((term) => {
              const same = sameTerm(term);
              return (
                <li key={same} className="flex min-h-8 items-center gap-2 [@media(pointer:coarse)]:min-h-11">
                  <p className="min-w-0 flex-1 leading-5 text-muted-foreground wrap-anywhere">
                    {term.text}{' '}
                    {term.criterion_text && <span className="ml-1 text-xs">{term.criterion_text}</span>}
                  </p>
                  <WordButton
                    label={t('keyTerms', 'showAgain')}
                    word={term.text}
                    onClick={press(() => terms.showAgain(term), same)}
                  />
                </li>
              );
            })}
          </Group>
        )}
      </>
    );
  }

  return (
    <div ref={boxRef} className="flex flex-col gap-4 p-3 text-[13px] text-foreground">
      {read?.can_add && targets.length > 0 && (
        <div className="flex flex-col gap-2">
          <AddTerm targets={targets} lastTarget={terms.lastTarget} onAdd={terms.add} onLeave={toHeading} />
          {note && (
            <div className="flex min-h-6 flex-wrap items-center gap-2 leading-5 wrap-anywhere">
              <p className="min-w-0">{note.text}</p>
              {note.action && (
                <WordButton
                  label={t('screeningRead', note.action.kind)}
                  word={note.action.word}
                  onClick={press(note.action.run)}
                />
              )}
            </div>
          )}
          {read.own_until_answered && <p className="text-muted-foreground">{t('keyTerms', 'own')}</p>}
        </div>
      )}
      {children}
      {list}
      <UnderlineSwitch />
    </div>
  );
}

function Group({number = null, title, children}: {number?: number | null; title: string; children: ReactNode}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-0.5">
      <h3 id={id} className="flex gap-1.5 font-semibold leading-5 wrap-anywhere">
        {number !== null && <span className="shrink-0 tabular-nums text-muted-foreground">{number}</span>}{' '}
        <span className="min-w-0">{title}</span>
      </h3>
      <ul>{children}</ul>
    </section>
  );
}

/** The setting that `H` changes. */
function UnderlineSwitch() {
  const id = useId();
  const userId = useAuth().user?.id ?? '';
  return (
    <div className="flex items-center justify-between gap-3 border-t border-border/40 pt-3">
      <Label htmlFor={id}>{t('keyTerms', 'underline')}</Label>
      <Switch id={id} checked={useMarksShown(userId)} onCheckedChange={() => toggleMarks(userId)} />
    </div>
  );
}
