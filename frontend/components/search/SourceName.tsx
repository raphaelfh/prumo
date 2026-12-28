/** The name of a source, in one column of every row: cut there, and whole for the pointer; with no pointer, on several lines. */
import {useIsNarrow} from '@/hooks/use-mobile';
import {cn} from '@/lib/utils';

export function SourceName({id, name}: {id: string; name: string}) {
  const isNarrow = useIsNarrow();
  return (
    <span
      id={id}
      title={isNarrow ? undefined : name}
      className={cn(
        'min-w-0 font-medium',
        isNarrow
          ? 'break-words'
          : 'w-40 shrink-0 truncate [@media(pointer:coarse)]:whitespace-normal [@media(pointer:coarse)]:break-words',
      )}
    >
      {name}
    </span>
  );
}
