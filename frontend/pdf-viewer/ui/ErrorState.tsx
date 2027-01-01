import {AlertCircle} from 'lucide-react';
import type {ReactNode} from 'react';

/** What the viewer shows in the place of a file it cannot show, and the one thing to do about it. */
export function ErrorState({message, children}: {message: string; children?: ReactNode}) {
  return (
    <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 px-4 text-center">
      <AlertCircle className="h-8 w-8 text-destructive" aria-hidden="true" />
      <p className="font-medium">{message}</p>
      {children}
    </div>
  );
}
