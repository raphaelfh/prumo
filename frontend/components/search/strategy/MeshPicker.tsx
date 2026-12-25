/** Finds a MeSH heading by name. Typing sends nothing: Enter or the button does. */
import {Search} from 'lucide-react';
import {useRef, useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {useFindHeadings, useMeshHeading} from '@/hooks/search/useMesh';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';
import {collapse, oneLine, termProblem} from '@/lib/search/strategyDocument';
import type {MeshHeadingRead} from '@/services/strategyService';

function meshError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'MESH_HEADING_UNKNOWN') return t('strategy', 'noHeading');
  if (isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR')) {
    return t('strategy', 'meshDown');
  }
  return searchErrorMessage(error);
}

/** The server searches inside names from three characters on; a shorter one is looked up as it is. */
const SEARCHABLE = 3;

interface MeshPickerProps {
  projectId: string;
  disabled: boolean;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPick: (heading: MeshHeadingRead) => void;
}

export function MeshPicker({projectId, disabled, inputRef: boxRef, onPick}: MeshPickerProps) {
  const [text, setText] = useState('');
  const [headings, setHeadings] = useState<string[] | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const find = useFindHeadings(projectId);
  const lookup = useMeshHeading(projectId);

  const pending = find.isPending || lookup.isPending;

  // `reset` drops the callbacks of a lookup under way: its answer is for another text.
  const clear = () => {
    find.reset();
    lookup.reset();
    setHeadings(null);
    setMessage(null);
  };
  const fail = (error: Error) => setMessage(meshError(error));
  // A button that starts a lookup is disabled while it runs and drops the focus: the box, which
  // is only read-only then, holds it.
  const holdFocus = () => boxRef.current?.focus();
  const close = () => {
    clear();
    holdFocus();
  };

  const closeOnEscape = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape' && headings) close();
  };

  const submit = () => {
    const wanted = collapse(text);
    if (disabled || !wanted) return;
    clear();
    const problem = termProblem(wanted, 'word');
    if (problem) {
      setMessage(t('strategy', problem === 'long' ? 'termLong' : problem === 'empty' ? 'termEmpty' : 'termCharacters'));
      return;
    }
    holdFocus();
    if ([...wanted].length < SEARCHABLE) {
      lookup.mutate(wanted, {onSuccess: (found) => setHeadings([found.heading]), onError: fail});
      return;
    }
    find.mutate(wanted, {
      onSuccess: (found) => {
        if (found.headings.length === 0) setMessage(t('strategy', 'noHeading'));
        else setHeadings(found.headings.map((hit) => hit.heading));
      },
      onError: fail,
    });
  };

  const pick = (heading: string) => {
    setMessage(null);
    holdFocus();
    lookup.mutate(heading, {
      onSuccess: (found) => {
        onPick(found);
        setText('');
        // Not from somebody who went elsewhere while MeSH answered.
        const stayed = document.activeElement === document.body || root.current?.contains(document.activeElement);
        clear();
        if (stayed) holdFocus();
      },
      onError: fail,
    });
  };

  return (
    <div ref={root} className="grid gap-1">
      <form
        className="flex items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Input
          ref={boxRef}
          size="sm"
          aria-label={t('strategy', 'findHeading')}
          placeholder={t('strategy', 'findHeading')}
          // A second lookup cannot start before the first is answered.
          readOnly={disabled || pending}
          value={text}
          onKeyDown={closeOnEscape}
          onChange={(event) => {
            setText(oneLine(event.target.value));
            clear();
          }}
        />
        <IconButton
          type="submit"
          label={t('strategy', 'findHeading')}
          icon={<Search />}
          disabled={disabled || pending}
        />
      </form>
      {message && (
        <p role="alert" className="text-destructive">
          {message}
        </p>
      )}
      {headings && (
        <ul className="flex flex-wrap gap-1">
          {headings.map((heading) => (
            <li key={heading}>
              <Button variant="outline" size="xs" disabled={disabled || pending} onClick={() => pick(heading)} onKeyDown={closeOnEscape}>
                {heading}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
