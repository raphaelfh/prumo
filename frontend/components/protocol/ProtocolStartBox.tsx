import {zodResolver} from '@hookform/resolvers/zod';
import {useQueryClient} from '@tanstack/react-query';
import {Loader2, PenLine, Plug, Sparkles} from 'lucide-react';
import {useEffect, useRef} from 'react';
import {flushSync} from 'react-dom';
import {useForm, useWatch} from 'react-hook-form';
import {toast} from 'sonner';

import {AlreadyDrafted} from '@/components/protocol/AlreadyDrafted';
import {AskedQuestions} from '@/components/protocol/AskedQuestions';
import {DRAFT_LIMIT, endedSentence, isEngineCode, OUTCOME_CLASS, refusalSentence, runsOnSentence} from '@/components/protocol/draftCopy';
import {NoEngine, useConnectAgent} from '@/components/protocol/NoEngine';
import {overLimit, startQuestionSchema, type StartQuestion} from '@/components/protocol/startQuestion';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {START_HEADING_ID} from '@/hooks/protocol/headerFocus';
import {useAskedQuestions} from '@/hooks/protocol/useAskedQuestions';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {
  DraftRefused,
  OUTCOME,
  refusalState,
  useDocumentReadFailed,
  useEndedDraft,
  useFocusHandOff,
  useProtocolDraft,
  useStartDraft,
} from '@/hooks/protocol/useProtocolDraft';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {holdsDraftBack} from '@/lib/protocol/ledger';
import {QUESTION_LIMIT} from '@/lib/protocol/rules';
import {protocolKeys} from '@/lib/query-keys/protocol';
import {useProtocolOutline} from '@/stores/protocolOutline';
import type {ProtocolDraft} from '@/services/protocolDraftService';
import {
  backToQuestions,
  changeIdea,
  clearStartText,
  keepStartText,
  startTextOf,
  takeArrival,
  useChangingIdea,
  useStartText,
  useUnsettled,
} from '@/stores/protocolStartText';

const EXAMPLES = [
  {kind: 'kindIntervention', text: 'exampleBackPain'},
  {kind: 'kindDiagnostic', text: 'exampleMammography'},
  {kind: 'kindPrediction', text: 'exampleHeartFailure'},
] as const;

const NOTE = 'text-[13px] text-muted-foreground';
const QUESTION_BOX_ID = 'protocol-start-question';

interface FormProps {
  doc: ProtocolDocumentApi;
  draft: ReturnType<typeof useProtocolDraft>;
  start: ReturnType<typeof useStartDraft>;
}

/** The text and what can be done with it. */
function StartForm({doc, draft, start}: FormProps) {
  const {projectId} = doc;
  const keep = (text: string) => keepStartText(projectId, text);
  const form = useForm<StartQuestion>({
    resolver: zodResolver(startQuestionSchema),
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

  const connect = useConnectAgent();
  const byHand = (
    <Button type="button" size="sm" variant="outline" onClick={doc.startByHand}>
      <PenLine aria-hidden="true" strokeWidth={1.5} />
      {t('protocolStart', 'fillMyself')}
    </Button>
  );
  const ask = form.handleSubmit(() => start.mutate());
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
      className="space-y-8"
    >
      <div className="space-y-3">
        <Label htmlFor={QUESTION_BOX_ID} className="sr-only">
          {t('protocolStart', 'label')}
        </Label>
        <Textarea
          grip={false}
          id={QUESTION_BOX_ID}
          placeholder={t('protocolStart', 'placeholder')}
          className="min-h-28 px-4 py-3 text-base leading-relaxed shadow-elev-card"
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
        {draft.data && engine ? (
          <NoEngine projectId={projectId} state={draft.data} problem={engine} refused={named} onRepaired={() => form.setFocus('question')}>
            {byHand}
          </NoEngine>
        ) : (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="min-w-0 flex-1 basis-60 text-xs text-muted-foreground">
              {draft.data?.engine && <span>{runsOnSentence(draft.data.engine)}</span>} <span>{t('protocolStart', 'textGoes')}</span>
            </p>
            <Button type="submit" className="ml-auto shrink-0" disabled={draft.isPending || start.isPending || length > DRAFT_LIMIT}>
              <Sparkles aria-hidden="true" strokeWidth={1.5} />
              {t('protocolStart', 'draft')}
            </Button>
          </div>
        )}
      </div>
      {/* Only while the box is empty: an example replaces the text. */}
      {question.trim() === '' && (
        <div className="space-y-3">
          <p className={`${NOTE} text-center`}>{t('protocolStart', 'examplesLabel')}</p>
          <div className="grid gap-2 @[40rem]/start:grid-cols-3">
            {EXAMPLES.map(({kind, text}) => (
              <button
                key={text}
                type="button"
                className="flex flex-col items-start gap-2 rounded-lg bg-muted/50 p-3 text-left text-[13px] leading-snug text-foreground transition-colors duration-75 hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring"
                onClick={() => {
                  keep(t('protocolStart', text));
                  // The example goes with its button: the text it wrote is next.
                  form.setFocus('question');
                }}
              >
                <span className="rounded-md bg-info/10 px-1.5 py-0.5 text-[11px] font-medium">{t('protocolStart', kind)}</span>
                <span className="sr-only">: </span>
                {t('protocolStart', text)}
              </button>
            ))}
          </div>
        </div>
      )}
      {/* With no engine they stand under the box, beside the way to add one. */}
      {!engine && (
        <div className="space-y-3">
          <div className="flex items-center gap-3 text-xs text-muted-foreground before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">
            {t('protocolStart', 'otherWays')}
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            {byHand}
            {/* Not drawn before the engine is known, or it would jump. */}
            {!draft.isPending && (
              <Button type="button" size="sm" variant="outline" onClick={connect}>
                <Plug aria-hidden="true" strokeWidth={1.5} />
                {t('protocolStart', 'draftConnectAgent')}
              </Button>
            )}
          </div>
          {question.trim() === '' && <p className="text-center text-xs text-muted-foreground">{t('protocolStart', 'pasteHint')}</p>}
        </div>
      )}
    </form>
  );
}

interface WaitProps {
  doc: ProtocolDocumentApi;
  waiting: ProtocolDraft;
  checkFailed: boolean;
  /** The draft is in and the page's read of the protocol failed. */
  unread: boolean;
  /** The draft is in and waits for a choice or a save. */
  heldBack: boolean;
  /** The person asked just now: the form they were in is gone, so focus comes here. */
  takeFocus: boolean;
}

/**
 * A draft is running (mine or a colleague's), or done and not yet on the page. The page can be left,
 * or the document filled by hand.
 */
function Waiting({doc, waiting, checkFailed, unread, heldBack, takeFocus}: WaitProps) {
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
  // Still deciding whether to ask which question is meant; said of one's own draft only.
  const says = waiting.reading ? t('protocolAsk', 'reading') : `${lead} ${t('protocolStart', 'draftRunningRest')}`;
  const settled = unread || heldBack;
  const outcome = heldBack ? t('protocolStart', 'noticePending') : t('protocolStart', 'draftUnread');
  return (
    <div className="space-y-4 rounded-lg bg-muted/50 p-4">
      <div className="flex items-start gap-2">
        {!settled && (
          <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-muted-foreground motion-reduce:animate-none" aria-hidden="true" strokeWidth={1.5} />
        )}
        <p ref={line} tabIndex={-1} role="status" className={`${OUTCOME_CLASS} text-[13px] text-foreground`}>
          {settled ? outcome : says}
        </p>
      </div>
      {holdsText && <p className={NOTE}>{t('protocolStart', 'draftTextKept')}</p>}
      {checkFailed && !settled && (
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
  // Whatever section the address names, this is where the protocol starts.
  useEffect(() => {
    useProtocolOutline.setState({active: 'question'});
    return () => useProtocolOutline.setState({active: null});
  }, []);
  const draft = useProtocolDraft(projectId, doc.ledger.read.can_edit);
  // The document can be opened while the request is on its way: the box that would say no is gone then.
  const start = useStartDraft(projectId, (error) => {
    const sentence = refusalSentence(error);
    if (sentence) toast.error(sentence);
  });
  // Arrived to draft: the held text goes as soon as the first state read has answered, or failed. No
  // look at the engine: a refusal says why. Taking the note is what makes it once.
  useEffect(() => {
    if (!draft.isPending && takeArrival(projectId, 'draft')) start.mutate();
    // Only the read's first answer: `start` is new every render.
  }, [draft.isPending]);
  const latest = draft.data?.draft;
  // Done, but the page has not read what it wrote: the wait goes on, the box does not come back.
  const arriving = latest?.status === 'done' && (doc.ledger.read.version ?? 0) < (latest.version ?? 0);
  const heldBack = useProtocolFact(doc, holdsDraftBack) && arriving;
  const waiting = latest && (latest.status === 'running' || arriving) ? latest : null;
  const readFailed = useDocumentReadFailed(projectId);
  const ended = useEndedDraft(projectId, draft.data);
  const engine = draft.data?.engine_problem;
  // With no usable engine now, the ways on say it: a second sentence about the engine adds nothing.
  const showEnded = !waiting && ended && !(engine && isEngineCode(ended.error_code));
  const asked = useAskedQuestions(projectId, draft.data, doc.ledger.read.version);
  const changing = useChangingIdea(projectId);
  const changingAsked = asked !== null && changing === asked.ask.draft_id;
  const questions = asked && !changingAsked ? asked : null;
  // The button goes with the screen it is on: focus goes to what takes its place.
  const change = () => {
    if (!asked) return;
    start.reset();
    flushSync(() => changeIdea(projectId, {draftId: asked.ask.draft_id, text: asked.idea}));
    document.getElementById(QUESTION_BOX_ID)?.focus();
  };
  const back = () => {
    // What the form was refused was said there.
    start.reset();
    flushSync(() => {
      // Untouched, the text is still the questions': nothing waits to be used.
      if (startTextOf(projectId) === asked?.idea) clearStartText(projectId);
      backToQuestions(projectId);
    });
    document.querySelector<HTMLElement>('[data-draft-outcome]')?.focus();
  };

  return (
    <div className="@container/start min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 @[40rem]/start:py-14">
        <div className="mx-auto max-w-xl space-y-1.5 text-center">
          <h2 id={START_HEADING_ID} tabIndex={-1} className="text-2xl font-semibold tracking-tight text-foreground outline-hidden">{t('protocolStart', 'title')}</h2>
          {/* The hint is about the box, which gives way while a draft runs. */}
          {!waiting && !questions && <p className="text-sm text-muted-foreground">{t('protocolStart', 'hint')}</p>}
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
            unread={arriving && readFailed && !heldBack}
            heldBack={heldBack}
            takeFocus={start.isSuccess || start.isError}
          />
        ) : questions && draft.data ? (
          <AskedQuestions
            projectId={projectId}
            asked={questions}
            state={draft.data}
            start={start}
            onChangeIdea={change}
            onByHand={doc.startByHand}
          />
        ) : (
          <>
            {changingAsked && (
              <Button type="button" size="sm" variant="ghost" className="self-start" disabled={start.isPending} onClick={back}>
                {t('protocolAsk', 'back')}
              </Button>
            )}
            <StartForm doc={doc} draft={draft} start={start} />
          </>
        )}
      </div>
    </div>
  );
}
