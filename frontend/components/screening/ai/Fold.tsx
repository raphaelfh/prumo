/** A line that opens to more, closed at first. */
import type {ReactNode} from 'react';

export function Fold({label, children}: {label: string; children: ReactNode}) {
  return (
    <details>
      <summary className="w-fit select-none rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [@media(pointer:coarse)]:py-3">
        {label}
      </summary>
      <div className="pt-1 text-foreground">{children}</div>
    </details>
  );
}
