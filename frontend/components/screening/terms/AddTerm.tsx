/**
 * *Add a term*: a word and the criterion it answers to, all by keyboard. The field keeps the focus
 * after each, and Esc in it goes to the heading of the panel, from which Esc closes it.
 */
import {useId, useRef, useState, type FormEvent, type KeyboardEvent} from 'react';

import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {t} from '@/lib/copy';
import {announce} from '@/lib/screening/announce';
import {bareWords} from '@/lib/screening/selectedWords';
import {fitsLimits} from '@/lib/screening/termMatch';
import {targetValue, type TermTarget} from '@/lib/screening/termTargets';

interface AddTermProps {
  targets: readonly TermTarget[];
  /** `targetValue` of the one that is chosen already. */
  lastTarget: string | null;
  onAdd: (text: string, target: TermTarget) => void;
  onLeave: () => void;
}

export function AddTerm({targets, lastTarget, onAdd, onLeave}: AddTermProps) {
  const id = useId();
  const fieldRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [refusal, setRefusal] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const targetOf = (value: string | null) => targets.find((target) => targetValue(target) === value);
  const target = targetOf(picked) ?? targetOf(lastTarget) ?? targets[0];

  const submit = (event: FormEvent) => {
    event.preventDefault();
    fieldRef.current?.focus();
    const word = bareWords(text);
    const why = !fitsLimits(word) ? 'outsideLimits' : target.has(word) ? 'alreadyThere' : null;
    if (why) {
      setRefusal(t('keyTerms', why));
      announce(t('keyTerms', why));
      return;
    }
    onAdd(word, target);
    setText('');
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    onLeave();
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <div className="flex flex-col gap-1">
        <Label htmlFor={`${id}-word`}>{t('keyTerms', 'add')}</Label>
        <Input
          ref={fieldRef}
          id={`${id}-word`}
          size="sm"
          autoComplete="off"
          enterKeyHint="done"
          placeholder={t('keyTerms', 'addPlaceholder')}
          value={text}
          aria-invalid={refusal !== null}
          aria-describedby={refusal ? `${id}-why` : undefined}
          onChange={(event) => {
            setText(event.target.value);
            setRefusal(null);
          }}
          onKeyDown={onKeyDown}
        />
        {refusal && (
          <p id={`${id}-why`} className="text-destructive">
            {refusal}
          </p>
        )}
      </div>
      <div className="flex items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <Label htmlFor={`${id}-for`}>{t('keyTerms', 'addFor')}</Label>
          <Select
            value={targetValue(target)}
            onValueChange={(value) => {
              setPicked(value);
              setRefusal(null);
            }}
          >
            <SelectTrigger id={`${id}-for`} size="sm" className="text-left">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-w-[var(--radix-select-trigger-width)]">
              {targets.map((one) => (
                <SelectItem key={targetValue(one)} value={targetValue(one)} className="text-[13px] wrap-anywhere">
                  {one.number !== null && `${one.number} `}
                  {one.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <Button type="submit" variant="outline" size="sm" className="mb-0.5 shrink-0">
          {t('keyTerms', 'addButton')}
        </Button>
      </div>
    </form>
  );
}
