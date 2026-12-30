/**
 * A button of Setup that asks before it does what cannot be undone. What it does begins once the question has gone and
 * given the focus back: a fast answer would lead the focus on while the closing question still holds it.
 */
import {useRef, useState} from 'react';

import {AppDialog} from '@/components/patterns/AppDialog';
import {Button} from '@/components/ui/button';
import {returnFocus} from '@/lib/dialogOpener';

interface AskedButtonProps {
  /** On the button, and on the one that confirms. */
  label: string;
  title: string;
  description: string;
  isBusy: boolean;
  onConfirm: () => void;
}

export function AskedButton({label, title, description, isBusy, onConfirm}: AskedButtonProps) {
  const [asks, setAsks] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const isConfirmed = useRef(false);
  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant="outline"
        size="sm"
        aria-disabled={isBusy}
        onClick={() => {
          if (!isBusy) setAsks(true);
        }}
      >
        {label}
      </Button>
      <AppDialog
        open={asks}
        onOpenChange={setAsks}
        title={title}
        description={description}
        confirmLabel={label}
        confirmVariant="destructive"
        onConfirm={() => {
          isConfirmed.current = true;
          setAsks(false);
        }}
        onCloseAutoFocus={(event) => {
          returnFocus(event, buttonRef.current);
          if (!isConfirmed.current) return;
          isConfirmed.current = false;
          onConfirm();
        }}
      >
        {null}
      </AppDialog>
    </>
  );
}
