/** A query to look at before it becomes the strategy: nothing is saved nor sent before *Use this query*. */
import {useEffect, useId, useRef, useState} from 'react';

import {DropTextDialog} from '@/components/search/strategy/DropTextDialog';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';
import {returnFocus} from '@/lib/dialogOpener';
import {fill} from '@/lib/reporting/fill';
import {MAX_QUERY_LENGTH} from '@/lib/search/sources';

interface CheckQueryProps {
  /** The protocol's text, or `''` for one to paste. */
  seed: string;
  /** A conflict waits for its answer. */
  disabled: boolean;
  /** What says why. */
  disabledBy: string;
  visible: boolean;
  /** Whether the box holds something of the person's, which leaving would lose. */
  onHold: (typed: boolean) => void;
  onUse: (query: string) => void;
  onBack: () => void;
}

export function CheckQuery({seed, disabled, disabledBy, visible, onHold, onUse, onBack}: CheckQueryProps) {
  const id = useId();
  const box = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState(seed);
  const [tried, setTried] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  useEffect(() => box.current?.focus(), []);

  const isTheirs = (written: string) => written !== seed && written.trim() !== '';
  // Counted in code points, as the server does.
  const tooLong = [...text].length > MAX_QUERY_LENGTH;
  const empty = text.trim() === '';
  const refused = tooLong || (tried && empty);
  return (
    <>
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t('strategy', seed ? 'checkTitle' : 'pasteTitle')}</h2>
        <p className="text-muted-foreground">{t('strategy', 'checkBody')}</p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={`${id}-query`}>{t('strategy', 'textLabel')}</Label>
        <Textarea
          ref={box}
          id={`${id}-query`}
          size="sm"
          className="min-h-32 font-mono"
          placeholder={t('strategy', 'checkPlaceholder')}
          value={text}
          aria-invalid={refused}
          aria-describedby={refused ? `${id}-refused` : `${id}-note`}
          onChange={(event) => {
            const next = event.target.value.replaceAll('\u0000', '');
            setText(next);
            setTried(false);
            onHold(isTheirs(next));
          }}
        />
        {refused && (
          <p id={`${id}-refused`} role="alert" className="text-destructive">
            {tooLong
              ? fill(t('search', 'queryTooLong'), {n: MAX_QUERY_LENGTH.toLocaleString('en-US')})
              : t('strategy', 'checkEmpty')}
          </p>
        )}
        <p id={`${id}-note`} className="text-muted-foreground">{t('strategy', 'checkNote')}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          disabled={disabled}
          aria-describedby={disabled ? disabledBy : undefined}
          onClick={() => {
            if (!empty && !tooLong) return onUse(text);
            setTried(true);
            box.current?.focus();
          }}
        >
          {t('strategy', 'checkUse')}
        </Button>
        <Button ref={back} variant="outline" size="sm" onClick={() => (isTheirs(text) ? setLeaving(true) : onBack())}>
          {t('strategy', 'checkBack')}
        </Button>
      </div>
      <DropTextDialog
        // A dialog is not hidden with the view: it waits.
        open={visible && leaving}
        onClose={() => setLeaving(false)}
        onConfirm={onBack}
        // Confirmed, this box is gone, and the start screen takes the focus.
        onCloseAutoFocus={(event) => returnFocus(event, back.current)}
      />
    </>
  );
}
