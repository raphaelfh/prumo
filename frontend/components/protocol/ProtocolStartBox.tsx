import {zodResolver} from '@hookform/resolvers/zod';
import {useQueryClient} from '@tanstack/react-query';
import {Lightbulb, Loader2} from 'lucide-react';
import {useEffect, useRef} from 'react';
import {useForm, useWatch} from 'react-hook-form';
import {Link, useSearchParams} from 'react-router';
import {z} from 'zod';

import {AlreadyDrafted} from '@/components/protocol/AlreadyDrafted';
import {DRAFT_LIMIT, endedSentence, engineSentence, isEngineCode, OUTCOME_CLASS, QUESTION_LIMIT, refusalSentence, runsOnSentence} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {useClearMyEngine} from '@/hooks/extraction/useLlmEngine';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {
  DraftRefused,
  OUTCOME,
  refusalState,
  useDocumentReadFailed,
  useEndedDraft,
  useFocusHandOff,
  useProtocolDraft,
  useRefusalFocus,
  useStartDraft,
} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';
import {
  clearStartText,
  keepStartText,
  startTextOf,
  useStartText,
  useUnsettled,
} from '@/stores/protocolStartText';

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

/** The way on from each problem: a key is added in one's own settings, an engine is chosen in the project's, and an
 * own choice that is gone gives way to the project's engine on the spot. */
const WAY_ON = {
  MISSING_API_KEY: 'draftSetUp',
  PROTOCOL_DRAFT_LIMIT: 'draftAddKey',
  ENGINE_RETIRED: 'draftChooseEngine',
  OWN_ENGINE_RETIRED: 'draftUseProjectEngine',
  LLM_ENDPOINT_UNAVAILABLE: 'draftUseProjectEngine',
} as const satisfies Record<NonNullable<ProtocolDraftState['engine_problem']>, string>;

interface NoEngineProps {
  projectId: string;
  state: ProtocolDraftState;
  problem: keyof typeof WAY_ON;
  refused: boolean;
  /** The engine is the project's again, and this block is about to go: focus moves to the text. */
  onRepaired: () => void;
}

/** Where no draft can start: why, and the ways on, in place of its button. */
function NoEngine({projectId, state, problem, refused, onRepaired}: NoEngineProps) {
  const line = useRef<HTMLParagraphElement>(null);
  useRefusalFocus(line, refused);
  const [, setSearchParams] = useSearchParams();
  const queryClient = useQueryClient();
  const clearMine = useClearMyEngine(projectId);
  const wayOn = WAY_ON[problem];
  const backToProjectEngine = () => {
    // The button is disabled while it waits, and would drop the focus.
    line.current?.focus();
    clearMine.mutate(undefined, {
      onSuccess: () => {
        // Not from somebody who went elsewhere meanwhile.
        if (document.activeElement === line.current) onRepaired();
        void queryClient.invalidateQueries({queryKey: protocolKeys.draft(projectId)});
      },
    });
  };
  // The connect dialog opens on this; every other part of the address stays. Replaced, not added:
  // Back would open the dialog again.
  const connect = () =>
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.set('connect', 'claude');
        return next;
      },
      {replace: true},
    );
  return (
    <div className="space-y-2">
      <p ref={line} tabIndex={-1} role="status" className={`${OUTCOME_CLASS} text-[13px] text-foreground`}>
        {engineSentence(state)}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {wayOn === 'draftUseProjectEngine' ? (
          <Button type="button" size="sm" disabled={clearMine.isPending} onClick={backToProjectEngine}>
            {t('protocolStart', wayOn)}
          </Button>
        ) : (
          <Button asChild size="sm">
            <Link to={wayOn === 'draftChooseEngine' ? `/projects/${projectId}?tab=settings&section=ai-engine` : '/settings?tab=integrations'}>
              {t('protocolStart', wayOn)}
            </Link>
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={connect}>
          {t('protocolStart', 'draftConnectClaude')}
        </Button>
      </div>
      {clearMine.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {t('protocolStart', 'draftUseProjectEngineFailed')}
        </p>
      )}
    </div>
  );
}

interface FormProps {
  doc: ProtocolDocumentApi;
  draft: ReturnType<typeof useProtocolDraft>;
  start: ReturnType<typeof useStartDraft>;
}

/** The text and what can be done with it. */
function StartForm({doc, draft, start}: FormProps) {
  const {projectId} = doc;
  const keep = (text: string) => keepStartText(projectId, text);
  const form = useForm<StartForm>({
    resolver: zodResolver(schema),
    defaultValues: {question: startTextOf(projectId)},
  });
  const question = useWatch({control: form.control, name: 'question'});
  // The box shows the held text: one given back by a draft goes into it, one the server has leaves
  // it. `setValue`, never `reset`, which would cut the box from its form. (Blanks are not held.)
  const held = useStartText(projectId);
  useEffect(() => {
    const shown = form.getValues('question');
    if (held !== shown && (held || shown.trim())) form.setValue('question', held, {shouldValidate: held !== ''});
  }, [held]);
  const unsettled = useUnsettled(projectId, start.error instanceof DraftRefused ? start.error.requestId : undefined);
  const tooLongForQuestion = question.length > QUESTION_LIMIT;
  const length = question.trim().length;
  const error = length > DRAFT_LIMIT ? overLimit('draftLimit', question.length) : form.formState.errors.question?.message;
  const describedBy = [error && 'protocol-start-error', tooLongForQuestion && 'protocol-start-limit'].filter(Boolean);

  const ask = form.handleSubmit(() => start.mutate());
  const fill = () => {
    const text = form.getValues('question');
    clearStartText(projectId);
    doc.start(text);
  };

  const engine = draft.data?.engine_problem;
  const unchecked = draft.isError && !draft.data;
  // A refusal whose POST turned out to arrive is taken back; one the state read names is said by
  // the engine row, for as long as it holds.
  const named = refusalState(start.error) !== null;
  const refused = unsettled && !named ? refusalSentence(start.error) : null;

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
              // Not while it is on its way: the reset would turn the button back on.
              if (!start.isPending) start.reset();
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
                onClick={() => keep(t('protocolStart', example))}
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
          <p>{t('protocolStart', question.trim() ? 'draftCheckFailed' : 'noticeCheckFailed')}</p>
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
      {draft.data && engine && <NoEngine projectId={projectId} state={draft.data} problem={engine} refused={named} onRepaired={() => form.setFocus('question')} />}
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
      {!engine && draft.data?.engine && <p className={NOTE}>{runsOnSentence(draft.data.engine)}</p>}
    </form>
  );
}

interface WaitProps {
  doc: ProtocolDocumentApi;
  waiting: ProtocolDraft;
  checkFailed: boolean;
  /** The draft is in and the page's read of the protocol failed. */
  unread: boolean;
  /** The person asked just now: the form they were in is gone, so focus comes here. */
  takeFocus: boolean;
}

/**
 * A draft is running (mine or a colleague's), or done and not yet on the page. The page can be left,
 * or the document filled by hand.
 */
function Waiting({doc, waiting, checkFailed, unread, takeFocus}: WaitProps) {
  const queryClient = useQueryClient();
  const holdsText = useStartText(doc.projectId) !== '';
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (takeFocus) line.current?.focus();
  }, [takeFocus]);
  useFocusHandOff(line);
  const checkAgain = () => {
    // The button goes while the page reads.
    line.current?.focus();
    void queryClient.refetchQueries({queryKey: protocolKeys.document(doc.projectId)});
  };
  const name = waiting.author_name;
  const lead = waiting.mine
    ? t('protocolStart', 'draftRunning')
    : name
      ? fillCopy(t('protocolStart', 'draftRunningBy'), {name})
      : t('protocolStart', 'draftRunningByColleague');
  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2">
        {!unread && (
          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" strokeWidth={1.5} />
        )}
        <p ref={line} tabIndex={-1} role="status" className={`${OUTCOME_CLASS} text-[13px] text-foreground`}>
          {unread ? t('protocolStart', 'draftUnread') : `${lead} ${t('protocolStart', 'draftRunningRest')}`}
        </p>
      </div>
      {holdsText && <p className={NOTE}>{t('protocolStart', 'draftTextKept')}</p>}
      {checkFailed && !unread && (
        <p role="status" className={NOTE}>
          {t('protocolStart', 'noticeRetrying')}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {unread && (
          <Button type="button" size="sm" onClick={checkAgain}>
            {t('protocolStart', 'draftCheckAgain')}
          </Button>
        )}
        <Button type="button" size="sm" variant="outline" onClick={() => doc.start('')}>
          {t('protocolStart', 'fillMyself')}
        </Button>
      </div>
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
  const latest = draft.data?.draft;
  // Done, but the page has not read what it wrote: the wait goes on, the box does not come back.
  const arriving = latest?.status === 'done' && (doc.ledger.read.version ?? 0) < (latest.version ?? 0);
  const waiting = latest && (latest.status === 'running' || arriving) ? latest : null;
  const readFailed = useDocumentReadFailed(projectId);
  const ended = useEndedDraft(projectId, draft.data);
  const engine = draft.data?.engine_problem;
  // With no usable engine now, the ways on say it: a second sentence about the engine adds nothing.
  const showEnded = !waiting && ended && !(engine && isEngineCode(ended.error_code));

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-8 sm:py-16">
        <div className="space-y-1.5">
          <h2 className="text-xl font-semibold text-foreground">{t('protocolStart', 'title')}</h2>
          {/* The hint is about the box, which gives way while a draft runs. */}
          {!waiting && <p className={NOTE}>{t('protocolStart', 'hint')}</p>}
        </div>
        {showEnded && (
          <p role="status" {...OUTCOME} className={`${OUTCOME_CLASS} text-[13px] text-foreground`}>
            {endedSentence(ended, !engine)}
          </p>
        )}
        <AlreadyDrafted projectId={projectId} state={draft.data} takeFocus={start.isSuccess} className="text-[13px] text-foreground" />
        {waiting ? (
          <Waiting
            doc={doc}
            waiting={waiting}
            checkFailed={draft.isError}
            unread={arriving && readFailed}
            takeFocus={start.isSuccess || start.isError}
          />
        ) : (
          <StartForm doc={doc} draft={draft} start={start} />
        )}
      </div>
    </div>
  );
}
