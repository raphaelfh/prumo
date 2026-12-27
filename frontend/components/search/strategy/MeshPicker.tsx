/** Finds a MeSH heading by name. Typing sends nothing: Enter or the button does. */
import {Search} from 'lucide-react';
import {useId, useRef, useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {Choice} from '@/components/search/strategy/Choice';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {useFindHeadings, useMeshHeading} from '@/hooks/search/useMesh';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {ApiError} from '@/integrations/api/client';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';
import {collapse, oneLine, termProblem, termProblemMessage} from '@/lib/search/strategyDocument';
import type {MeshHeadingRead} from '@/services/strategyService';

/** What went wrong; `invalid` when the text is the reason. */
interface Problem {
  text: string;
  invalid: boolean;
}

const noHeading = (): Problem => ({text: t('strategy', 'noHeading'), invalid: true});

function meshProblem(error: unknown): Problem {
  if (error instanceof ApiError && error.code === 'MESH_HEADING_UNKNOWN') return noHeading();
  const down = isAnswerLost(error) || (error instanceof ApiError && error.code === 'EXTERNAL_SERVICE_ERROR');
  return {text: down ? t('strategy', 'meshDown') : searchErrorMessage(error), invalid: false};
}

/** The server searches inside names from three characters on; a shorter one is looked up as it is. */
const SEARCHABLE = 3;

interface MeshPickerProps {
  projectId: string;
  disabled: boolean;
  /** The id of the line that says why it is disabled. */
  reasonId?: string;
  inputRef: React.RefObject<HTMLInputElement | null>;
  onPick: (heading: MeshHeadingRead) => void;
  onUnfinished: OnUnfinished;
}

export function MeshPicker({projectId, disabled, reasonId, inputRef: boxRef, onPick, onUnfinished}: MeshPickerProps) {
  const errorId = useId();
  const [text, setText] = useState('');
  const [headings, setHeadings] = useState<string[] | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const find = useFindHeadings(projectId);
  const lookup = useMeshHeading(projectId);
  useUnfinished(text.trim() !== '', onUnfinished);

  // An abandoned lookup still holds the next press back.
  const pending = find.isBusy || lookup.isBusy;
  const found = headings
    ? headings.length === 1
      ? t('strategy', 'meshFoundOne')
      : fill(t('strategy', 'meshFoundMany'), {n: headings.length})
    : picked && fill(t('strategy', 'meshFound'), {heading: picked});
  const status = pending ? t('strategy', 'meshLooking') : found;

  // `reset` drops the callbacks of a lookup under way: its answer is for another text.
  const clear = () => {
    find.reset();
    lookup.reset();
    setHeadings(null);
    setProblem(null);
    setPicked(null);
  };
  const fail = (error: Error) => setProblem(meshProblem(error));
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
    const refused = termProblem(wanted, 'word');
    if (refused) {
      setProblem({text: termProblemMessage(refused), invalid: true});
      return;
    }
    holdFocus();
    if ([...wanted].length < SEARCHABLE) {
      lookup.mutate(wanted, {onSuccess: (found) => setHeadings([found.heading]), onError: fail});
      return;
    }
    find.mutate(wanted, {
      onSuccess: (found) => {
        if (found.headings.length === 0) setProblem(noHeading());
        else setHeadings(found.headings.map((hit) => hit.heading));
      },
      onError: fail,
    });
  };

  const pick = (heading: string) => {
    setProblem(null);
    holdFocus();
    lookup.mutate(heading, {
      onSuccess: (found) => {
        onPick(found);
        setText('');
        // Not from somebody who went elsewhere while MeSH answered.
        const stayed = document.activeElement === document.body || root.current?.contains(document.activeElement);
        clear();
        setPicked(found.heading);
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
          aria-invalid={problem?.invalid ?? false}
          aria-describedby={[problem && errorId, reasonId].filter(Boolean).join(' ') || undefined}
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
      {problem && (
        <p id={errorId} role="alert" className="text-destructive">
          {problem.text}
        </p>
      )}
      {/* Always there, so that a change in it is announced. */}
      <p role="status" className="text-xs text-muted-foreground empty:sr-only">
        {status}
      </p>
      {headings && (
        <ul className="flex flex-wrap gap-1">
          {headings.map((heading) => (
            <li key={heading} className="min-w-0 max-w-full has-[>div]:w-full">
              <Choice
                text={heading}
                compact={heading}
                short={t('strategy', 'add')}
                name={fill(t('strategy', 'addSynonym'), {term: heading})}
              >
                {(face) => (
                  <Button
                    variant="outline"
                    size="xs"
                    className="max-w-full"
                    disabled={disabled || pending}
                    onClick={() => pick(heading)}
                    onKeyDown={closeOnEscape}
                    {...face}
                  />
                )}
              </Choice>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
