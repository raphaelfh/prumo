/** Where a word or a phrase is typed. It stays here until it is a term. */
import {useId, useState} from 'react';

import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {collapse, oneLine, termProblem, termProblemMessage, type Term} from '@/lib/search/strategyDocument';

type TextKind = 'word' | 'nearby';

/** The choice of how a text is matched: when it is added, and on its row. */
export function MatchAs({
  kind,
  disabled,
  onChange,
}: {
  kind: TextKind;
  disabled: boolean;
  onChange: (kind: TextKind) => void;
}) {
  return (
    <ToggleGroup
      type="single"
      aria-label={t('strategy', 'matchAs')}
      value={kind}
      disabled={disabled}
      // Pressing the chosen one asks for nothing.
      onValueChange={(next) => {
        if (next === 'word' || next === 'nearby') onChange(next);
      }}
    >
      <ToggleGroupItem value="word">{t('strategy', 'exactPhrase')}</ToggleGroupItem>
      <ToggleGroupItem value="nearby">{t('strategy', 'tagNearby')}</ToggleGroupItem>
    </ToggleGroup>
  );
}

interface AddTermProps {
  disabled: boolean;
  /** The id of the line that says why it is disabled. */
  reasonId?: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onAdd: (term: Term) => void;
  onUnfinished: OnUnfinished;
}

export function AddTerm({disabled, reasonId, inputRef: boxRef, onAdd, onUnfinished}: AddTermProps) {
  const errorId = useId();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<TextKind>('word');
  const [problem, setProblem] = useState<ReturnType<typeof termProblem>>(null);
  useUnfinished(text.trim() !== '', onUnfinished);

  const add = () => {
    if (disabled) return;
    const found = termProblem(text, kind);
    setProblem(found);
    if (found) return;
    onAdd({kind, text: collapse(text)});
    setText('');
    setKind('word');
    boxRef.current?.focus();
  };

  return (
    <form
      className="grid gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        add();
      }}
    >
      <div className="flex items-center gap-1">
        <Input
          ref={boxRef}
          size="sm"
          aria-label={t('strategy', 'addWord')}
          placeholder={t('strategy', 'addWord')}
          aria-invalid={problem !== null}
          aria-describedby={[problem && errorId, reasonId].filter(Boolean).join(' ') || undefined}
          readOnly={disabled}
          value={text}
          onChange={(event) => {
            setText(oneLine(event.target.value));
            setProblem(null);
          }}
        />
        <Button type="submit" variant="outline" size="sm" disabled={disabled}>
          {t('strategy', 'add')}
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span aria-hidden>{t('strategy', 'matchAs')}</span>
        <MatchAs
          kind={kind}
          disabled={disabled}
          onChange={(next) => {
            setKind(next);
            setProblem(null);
          }}
        />
        {kind === 'nearby' && <span>{t('strategy', 'nearbyHelp')}</span>}
      </div>
      {problem && (
        <p id={errorId} role="alert" className="text-destructive">
          {termProblemMessage(problem)}
        </p>
      )}
    </form>
  );
}
