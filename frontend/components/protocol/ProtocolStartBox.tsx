import {zodResolver} from '@hookform/resolvers/zod';
import {Lightbulb, Loader2} from 'lucide-react';
import {useEffect, useRef} from 'react';
import {useForm, useWatch} from 'react-hook-form';
import {Link, useSearchParams} from 'react-router';
import {z} from 'zod';

import {DRAFT_LIMIT, endedSentence, engineSentence, isEngineCode, refusalSentence} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {myEndedDraft, useProtocolDraft, useStartDraft} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';
import {
  clearStartText,
  keepStartText,
  startTextOf,
  useDraftDismissed,
  useReturnedDraft,
  useStartText,
} from '@/stores/protocolStartText';

/** The review question's own limit: the box names it when it is passed, and never cuts a paste. */
const QUESTION_LIMIT = 4000;

const overLimit = (key: 'limit' | 'draftLimit', n: number): string =>
  fillCopy(t('protocolStart', key), {n: n.toLocaleString('en-US')});

const schema = z.object({
  question: z
    .string()
    .trim()
    .min(1, {error: () => t('protocolStart', 'draftEmptyText')})
    .max(DRAFT_LIMIT, {error: (issue) => overLimit('draftLimit', String(issue.input).length)}),
});
type StartForm = z.infer<typeof schema>;

const EXAMPLES = ['exampleHeartFailure', 'exampleMammography'] as const;

const NOTE = 'text-[13px] text-muted-foreground';

/** Where the draft cannot run: the ways on, in place of its button. */
function NoEngine({problem}: {problem: NonNullable<ProtocolDraftState['engine_problem']>}) {
  const [, setSearchParams] = useSearchParams();
  // The connect dialog opens on this; every other part of the address stays.
  const connect = () =>
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.set('connect', 'claude');
      return next;
    });
  return (
    <div className="space-y-2">
      <p className="text-[13px] text-foreground">{engineSentence(problem)}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild size="sm">
          <Link to="/settings?tab=integrations">{t('protocolStart', 'draftSetUp')}</Link>
        </Button>
        <Button type="button" size="sm" variant="outline" onClick={connect}>
          {t('protocolStart', 'draftConnectClaude')}
        </Button>
      </div>
    </div>
  );
}

interface FormProps {
  doc: ProtocolDocumentApi;
  draft: ReturnType<typeof useProtocolDraft>;
  start: ReturnType<typeof useStartDraft>;
}

/** The text and what can be done with it. Mounted anew when a draft gives a text back. */
function StartForm({doc, draft, start}: FormProps) {
  const {projectId} = doc;
  const keep = (text: string) => keepStartText(projectId, text);
  const form = useForm<StartForm>({
    resolver: zodResolver(schema),
    defaultValues: {question: startTextOf(projectId)},
  });
  const question = useWatch({control: form.control, name: 'question'});
  const tooLongForQuestion = question.length > QUESTION_LIMIT;
  const length = question.trim().length;
  const error = length > DRAFT_LIMIT ? overLimit('draftLimit', question.length) : form.formState.errors.question?.message;
  const describedBy = [error && 'protocol-start-error', tooLongForQuestion && 'protocol-start-limit'].filter(Boolean);

  const ask = form.handleSubmit((values) => start.mutate(values.question));
  const fill = () => {
    const text = form.getValues('question');
    clearStartText(projectId);
    doc.start(text);
  };

  const engine = draft.data?.engine_problem;
  const unchecked = draft.isError && !draft.data;
  const refused = start.error ? refusalSentence(start.error) : null;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!engine) void ask();
      }}
      className="space-y-4"
    >
      <div className="space-y-1.5">
        <Label htmlFor="protocol-start-question" className="sr-only">
          {t('protocolStart', 'label')}
        </Label>
        <Textarea
          grip={false}
          id="protocol-start-question"
          className="min-h-32"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy.join(' ') || undefined}
          {...form.register('question', {
            onChange: (event: {target: {value: string}}) => {
              keep(event.target.value);
              start.reset();
            },
          })}
        />
        {error && (
          <p id="protocol-start-error" role="alert" className="text-[13px] text-destructive">
            {error}
          </p>
        )}
        {/* Not an error: a pasted protocol is long, and can still be drafted. */}
        {tooLongForQuestion && (
          <p id="protocol-start-limit" role="status" className={NOTE}>
            {overLimit('limit', question.length)}
          </p>
        )}
      </div>
      {/* Only while the box is empty: an example replaces the text, and under a paste it pushes the buttons away. */}
      {question.trim() === '' && (
        <div className="space-y-1.5">
          <p className={NOTE}>{t('protocolStart', 'examplesLabel')}</p>
          <div className="flex flex-col items-start gap-1">
            {EXAMPLES.map((example) => (
              <button
                key={example}
                type="button"
                className="flex items-start gap-2 rounded px-2 py-1.5 text-left text-[13px] text-foreground hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => {
                  keep(t('protocolStart', example));
                  form.setValue('question', t('protocolStart', example), {shouldValidate: true});
                }}
              >
                <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" strokeWidth={1.5} />
                {t('protocolStart', example)}
              </button>
            ))}
          </div>
        </div>
      )}
      {unchecked && (
        <div role="status" className="flex flex-wrap items-center gap-2 text-[13px]">
          <p>{t('protocolStart', 'draftCheckFailed')}</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void draft.refetch()}>
            {t('protocolStart', 'draftCheckAgain')}
          </Button>
        </div>
      )}
      {refused && (
        <p role="alert" className="text-[13px] text-foreground">
          {refused}
        </p>
      )}
      {engine && <NoEngine problem={engine} />}
      <div className="flex flex-wrap items-center gap-2">
        {!engine && (
          <Button type="submit" size="sm" disabled={draft.isPending || start.isPending || length > DRAFT_LIMIT}>
            {t('protocolStart', 'draft')}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" disabled={tooLongForQuestion} onClick={fill}>
          {t('protocolStart', 'fillMyself')}
        </Button>
      </div>
    </form>
  );
}

interface WaitProps {
  doc: ProtocolDocumentApi;
  running: ProtocolDraft;
  checkFailed: boolean;
  /** The person asked just now: the form they were in is gone, so focus comes here. */
  takeFocus: boolean;
}

/** A draft is running: mine or a colleague's. The page can be left, or the document filled by hand. */
function Waiting({doc, running, checkFailed, takeFocus}: WaitProps) {
  const holdsText = useStartText(doc.projectId) !== '';
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (takeFocus) line.current?.focus();
  }, [takeFocus]);
  const name = running.author_name;
  const lead = running.mine
    ? t('protocolStart', 'draftRunning')
    : name
      ? fillCopy(t('protocolStart', 'draftRunningBy'), {name})
      : t('protocolStart', 'draftRunningByColleague');
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" strokeWidth={1.5} />
        <p ref={line} tabIndex={-1} role="status" className="rounded text-[13px] text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          {lead} {t('protocolStart', 'draftRunningRest')}
        </p>
      </div>
      {holdsText && <p className={NOTE}>{t('protocolStart', 'draftTextKept')}</p>}
      {checkFailed && (
        <p role="status" className={NOTE}>
          {t('protocolStart', 'noticeRetrying')}
        </p>
      )}
      <Button type="button" size="sm" variant="outline" onClick={() => doc.start('')}>
        {t('protocolStart', 'fillMyself')}
      </Button>
    </div>
  );
}

/**
 * What a manager sees while nothing is written: a question, an idea or a protocol, then a draft by
 * the AI or the empty document. What is typed is kept in the store (an unsaved edit that outlives
 * the box), so a read that fills the protocol meanwhile, or leaving the page, never loses it.
 */
export function ProtocolStartBox({doc}: {doc: ProtocolDocumentApi}) {
  const {projectId} = doc;
  const draft = useProtocolDraft(projectId, doc.ledger.read.can_edit);
  const start = useStartDraft(projectId);
  const returned = useReturnedDraft(projectId);
  const running = draft.data?.draft?.status === 'running' ? draft.data.draft : null;
  const ended = myEndedDraft(draft.data);
  const dismissed = useDraftDismissed(ended?.id ?? '');
  // With no usable engine now, the ways on say it: a second sentence about the engine adds nothing.
  const showEnded = !running && ended && !dismissed && !(draft.data?.engine_problem && isEngineCode(ended.error_code));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-8 sm:py-16">
        <div className="space-y-1.5">
          <h2 className="text-xl font-semibold text-foreground">{t('protocolStart', 'title')}</h2>
          {/* The hint is about the box, which gives way while a draft runs. */}
          {!running && <p className={NOTE}>{t('protocolStart', 'hint')}</p>}
        </div>
        {showEnded && (
          <p role="status" className="text-[13px] text-foreground">
            {endedSentence(ended, !draft.data?.engine_problem)}
          </p>
        )}
        {running ? (
          <Waiting doc={doc} running={running} checkFailed={draft.isError} takeFocus={start.isSuccess || start.isError} />
        ) : (
          <StartForm key={returned} doc={doc} draft={draft} start={start} />
        )}
      </div>
    </div>
  );
}
