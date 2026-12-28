/** One word of the Key terms view: how it is underlined, where it comes from, its find in the PDF, and the way to be rid of it. */
import {TextSearch, X} from 'lucide-react';

import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {sameTerm} from '@/lib/screening/termGroups';
import type {TermLook} from '@/lib/screening/termMarks';
import type {KeyTermRead} from '@/services/keyTermsService';

import {termLine} from './termLines';

function originText({origin, mine, added_by: name}: KeyTermRead): string {
  if (origin === 'protocol') return t('keyTerms', 'fromProtocol');
  if (!mine) return name ? t('keyTerms', 'fromColleague').replace('{{name}}', () => name) : t('keyTerms', 'fromSomebody');
  return t('keyTerms', origin === 'ai' ? 'fromAi' : 'fromMe');
}

interface TermRowProps {
  term: KeyTermRead;
  look: TermLook;
  /** What it was a word of, where its group does not say. */
  of?: string | null;
  onFind?: (word: string) => void;
  /** It was removed or hidden just now. */
  isTaken: boolean;
  /** Left out where the person changes nothing. */
  onTake?: () => void;
  onUndo: () => void;
}

export function TermRow({term, look, of, onFind, isTaken, onTake, onUndo}: TermRowProps) {
  const {text, mine} = term;
  const about = [of, originText(term)].filter(Boolean).join(' · ');
  return (
    <li data-word={sameTerm(term)} className="flex min-h-8 items-center gap-2 [@media(pointer:coarse)]:min-h-11">
      <p className="min-w-0 flex-1 leading-5 wrap-anywhere">
        <span data-key-term="" className={isTaken ? 'text-muted-foreground' : termLine(look)}>
          {text}
        </span>{' '}
        <span className="ml-1 text-xs text-muted-foreground">
          {isTaken ? t('keyTerms', mine ? 'isRemoved' : 'isHidden') : about}
        </span>
      </p>
      {onFind && !isTaken && (
        <IconButton
          size="icon-xs"
          label={t('keyTerms', 'findInPdf').replace('{{term}}', () => text)}
          icon={<TextSearch strokeWidth={1.5} aria-hidden="true" />}
          onClick={() => onFind(text)}
        />
      )}
      {isTaken ? (
        <WordButton key="undo" label={t('screeningRead', 'undo')} word={text} onClick={onUndo} />
      ) : (
        onTake && (
          <IconButton
            key="take"
            size="icon-xs"
            label={t('keyTerms', mine ? 'remove' : 'hide').replace('{{term}}', () => text)}
            icon={<X strokeWidth={1.5} aria-hidden="true" />}
            onClick={onTake}
          />
        )
      )}
    </li>
  );
}

/** Its name says the word too, for who hears the buttons one after the other. */
export function WordButton({label, word, onClick}: {label: string; word: string; onClick: () => void}) {
  return (
    <Button type="button" variant="ghost" size="xs" className="shrink-0" onClick={onClick}>
      {label}
      <span className="sr-only">{t('keyTerms', 'aboutTerm').replace('{{term}}', () => word)}</span>
    </Button>
  );
}
