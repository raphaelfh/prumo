import {Loader2} from 'lucide-react';

/** `quiet`: seen, not announced. */
export function LoadingState({message = 'Loading PDF...', quiet = false}: {message?: string; quiet?: boolean}) {
  return (
    <div
      role={quiet ? undefined : 'status'}
      aria-live={quiet ? undefined : 'polite'}
      className="flex flex-col items-center justify-center h-full gap-3 text-muted-foreground"
    >
      <Loader2 className="h-8 w-8 animate-spin text-primary" aria-hidden="true" />
      <span className="text-sm">{message}</span>
    </div>
  );
}
