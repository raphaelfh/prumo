/** Three lines of a text, and the rest on demand where that cuts it. */
import {useId, useLayoutEffect, useRef, useState} from 'react';

import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

export function ClampedText({text, className}: {text: string; className?: string}) {
  const id = useId();
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // Measured while clamped, and again when the width changes: an open text is not cut, and says nothing.
  useLayoutEffect(() => {
    const node = paragraph.current;
    if (!node || open) return;
    const measure = () => setCut(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <>
      <p ref={paragraph} id={id} className={cn('whitespace-pre-wrap break-words text-foreground', !open && 'line-clamp-3', className)}>
        {text}
      </p>
      {cut && (
        <Button type="button" variant="ghost" size="xs" className="mt-0.5" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {t('protocol', open ? 'showLess' : 'showMore')}
        </Button>
      )}
    </>
  );
}
