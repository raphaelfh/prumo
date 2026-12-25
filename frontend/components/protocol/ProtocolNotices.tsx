import {useQueryClient} from '@tanstack/react-query';
import {useEffect, useId, useRef, useState} from 'react';
import {get, useFormState, useWatch} from 'react-hook-form';
import {toast} from 'sonner';

import {AlreadyDrafted} from '@/components/protocol/AlreadyDrafted';
import {AskedQuestions} from '@/components/protocol/AskedQuestions';
import {ClashSides} from '@/components/protocol/ChangeList';
import {DRAFT_LIMIT, endedSentence, engineSentence, OUTCOME_CLASS, refusalSentence, skippedSentences} from '@/components/protocol/draftCopy';
import {Button} from '@/components/ui/button';
import {CLASH_FIRST_BUTTON_ID, CLASH_NOTICE_ID, focusVersionsControl} from '@/hooks/protocol/headerFocus';
import {useAskedQuestions, type AskedQuestions as Asked} from '@/hooks/protocol/useAskedQuestions';
import {firstErrorKey, useGoToField} from '@/hooks/protocol/useGoToField';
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
import {isDirty, isStarting, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {t} from '@/lib/copy';
import {fieldLabel, PROTOCOL_KEYS, readValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {QUESTION_LIMIT} from '@/lib/protocol/rules';
import {protocolKeys} from '@/lib/query-keys/protocol';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';
import {changeIdea, clearStartText, dismissStartText, useStartText} from '@/stores/protocolStartText';

const QUESTION: ProtocolFieldKey = 'protocol_metadata.review_question';

/** A flat line above the document, never a card: what the page must say before anything else. */
const LINE = 'flex flex-wrap items-center gap-x-2 gap-y-1.5 border-b border-border/40 px-4 py-2 text-[13px]';

/** The two choices of a line, side by side and together however narrow the page is. */
const CHOICES = 'flex shrink-0 items-center gap-2';

const atLimit = (error: Error | null): boolean => refusalState(error)?.engine_problem === 'PROTOCOL_DRAFT_LIMIT';

/** Today's drafts are used: why there is no button to draft, and until when. */
function LimitLine({sentence, refused}: {sentence: string; refused: boolean}) {
  const line = useRef<HTMLParagraphElement>(null);
  useRefusalFocus(line, refused);
  return (
    <p ref={line} tabIndex={-1} className={`${OUTCOME_CLASS} basis-full text-muted-foreground`}>
      {sentence}
    </p>
  );
}

interface KeptTextProps {
  doc: ProtocolDocumentApi;
  text: string;
  lead: string;
  failed: boolean;
  onDraft?: () => void;
  /** A start is on its way: no other may be pressed. */
  busy: boolean;
  /** Said in place of the button, when only the limit takes it away. */
  limit: string | null;
  /** The person asked just now and was refused. */
  refused: boolean;
}

/**
 * Text typed in the start box that is still waiting after the protocol stopped being empty (a
 * colleague or an agent wrote while the person typed). It goes into the review question, as an
 * unsaved edit, when that field is empty and can hold it; otherwise it can be copied. Dismissing drops it.
 */
function KeptText({doc, text, lead, failed, onDraft, busy, limit, refused}: KeptTextProps) {
  const goTo = useGoToField();
  const questionEmpty = useProtocolFact(doc, (edits, ledger) => {
    const value = QUESTION in edits ? edits[QUESTION] : readValue(ledger.read.document, QUESTION);
    return typeof value !== 'string' || value.trim() === '';
  });
  // The line goes with its button: focus goes to the bar, not to the page's top.
  const dismiss = () => {
    dismissStartText(doc.projectId);
    focusVersionsControl();
  };
  const put = () => {
    doc.form.setValue(QUESTION, text, {shouldValidate: true});
    clearStartText(doc.projectId);
    goTo(QUESTION);
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t('protocolStart', 'textCopied'));
    } catch {
      toast.error(t('protocolStart', 'textCopyFailed'));
    }
  };
  return (
    <div role="status" className={LINE}>
      <p {...(failed ? OUTCOME : {})} className={`${OUTCOME_CLASS} min-w-0 flex-1 basis-56`}>
        {lead}
      </p>
      {/* Three buttons at times: they wrap on a phone. */}
      <div className="flex flex-wrap items-center gap-2">
        {questionEmpty && text.length <= QUESTION_LIMIT ? (
          <Button size="sm" onClick={put}>
            {t('protocolStart', 'textPut')}
          </Button>
        ) : (
          <Button size="sm" onClick={() => void copy()}>
            {t('protocolStart', 'textCopy')}
          </Button>
        )}
        {onDraft && (
          <Button size="sm" variant="outline" disabled={busy} onClick={onDraft}>
            {t('protocolStart', 'draftEmptyFields')}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={dismiss}>
          {t('protocolStart', 'textDismiss')}
        </Button>
      </div>
      {limit && <LimitLine sentence={limit} refused={refused} />}
    </div>
  );
}

/** A draft that filled fields: how many, what it could not, and whether the page shows them yet. */
function DoneLine({doc, draft, onCheckAgain}: {doc: ProtocolDocumentApi; draft: ProtocolDraft; onCheckAgain: () => void}) {
  const dirty = useProtocolFact(doc, isDirty);
  const unread = useDocumentReadFailed(doc.projectId);
  const {version, labels} = doc.ledger.read;
  const drafted = draft.version ?? 0;
  // Saved over since, by me or anyone: the news is old.
  if ((version ?? 0) > drafted) return null;
  if ((version ?? 0) < drafted) {
    if (dirty) {
      return (
        <p role="status" {...OUTCOME} className={`${LINE} ${OUTCOME_CLASS}`}>
          {t('protocolStart', 'noticePending')}
        </p>
      );
    }
    // With nothing edited the page is about to read it, unless that read failed.
    if (!unread) return null;
    return (
      <div role="status" className={LINE}>
        <p {...OUTCOME} className={OUTCOME_CLASS}>
          {t('protocolStart', 'draftUnread')}
        </p>
        <Button size="sm" variant="outline" onClick={onCheckAgain}>
          {t('protocolStart', 'draftCheckAgain')}
        </Button>
      </div>
    );
  }
  const count = draft.filled.length;
  const sentences = [
    count === 1 ? t('protocolStart', 'noticeDoneOne') : fillCopy(t('protocolStart', 'noticeDone'), {n: count}),
    ...skippedSentences(draft, labels),
    draft.source === 'protocol' ? t('protocolStart', 'noticeReviewStage') : '',
  ];
  return (
    <p role="status" {...OUTCOME} className={`${LINE} ${OUTCOME_CLASS}`}>
      {sentences.filter(Boolean).join(' ')}
    </p>
  );
}

/** The draft is running: what the person fills in stays. */
function RunningLine({checkFailed, takeFocus, onFocused}: {checkFailed: boolean; takeFocus: boolean; onFocused: () => void}) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!takeFocus) return;
    // Only from a control that went away with the press: a person who went on to a field stays there.
    if (document.activeElement === document.body) line.current?.focus();
    onFocused();
  }, [takeFocus]);
  useFocusHandOff(line);
  return (
    <p ref={line} tabIndex={-1} role="status" className={`${LINE} ${OUTCOME_CLASS}`}>
      {t('protocolStart', 'noticeRunning')}
      {checkFailed && <span>{t('protocolStart', 'noticeRetrying')}</span>}
    </p>
  );
}

interface QuestionsProps {
  doc: ProtocolDocumentApi;
  asked: Asked;
  state: ProtocolDraftState;
  start: ReturnType<typeof useStartDraft>;
  /** The kept text's start is on its way, or a draft runs. */
  busy: boolean;
  open: boolean;
  onToggle: () => void;
}

/** Questions still waiting once the document is open: one line, which opens them where it stands. */
function QuestionsLine({doc, asked, state, start, busy, open, onToggle}: QuestionsProps) {
  const panel = useId();
  const dirty = useProtocolFact(doc, isDirty);
  const change = () => {
    changeIdea(doc.projectId, {draftId: asked.ask.draft_id, text: asked.idea});
    doc.backToStart();
  };
  return (
    <>
      <div className={LINE}>
        {/* Open, the title inside is where a wait that ends hands the focus. */}
        <p role="status" {...(open ? {} : OUTCOME)} className={`${OUTCOME_CLASS} min-w-0 flex-1 basis-56`}>
          {t('protocolAsk', 'waiting')}
        </p>
        <Button size="sm" variant="outline" aria-expanded={open} aria-controls={open ? panel : undefined} onClick={onToggle}>
          {t('protocolAsk', open ? 'hide' : 'see')}
        </Button>
      </div>
      {open && (
        // Three questions are taller than a phone: they scroll here, and the document stays in reach. In a
        // short window the lines above take most of the rest, so the panel takes less.
        <div id={panel} className="max-h-[60vh] shrink-0 overflow-y-auto border-b border-border/40 px-4 py-3 [@media(max-height:500px)]:max-h-[35vh]">
          <AskedQuestions projectId={doc.projectId} asked={asked} state={state} start={start} busy={busy} onChangeIdea={dirty ? undefined : change} />
        </div>
      )}
    </>
  );
}

/**
 * Where the AI draft is, above the document, and the text still waiting. One state read serves both,
 * so a text that can be drafted again is never offered twice.
 */
function DraftNotices({doc, keptText}: {doc: ProtocolDocumentApi; keptText: string}) {
  const state = useProtocolDraft(doc.projectId, true);
  const start = useStartDraft(doc.projectId);
  // The questions' own start: what it is refused is said over them, what the kept text's is, by a toast.
  const chosen = useStartDraft(doc.projectId);
  const busy = start.isPending || chosen.isPending;
  const data = state.data;
  const draft = data?.draft;
  const dirty = useProtocolFact(doc, isDirty);
  const unread = useDocumentReadFailed(doc.projectId);
  // Done, but the page is still reading what it wrote: the same line waits, so focus has where to stay.
  const arriving = draft?.status === 'done' && (doc.ledger.read.version ?? 0) < (draft.version ?? 0) && !dirty && !unread;
  const running = draft?.status === 'running' || arriving;
  // What happened is said only over the text it happened to.
  const ended = useEndedDraft(doc.projectId, data);
  const queryClient = useQueryClient();
  // Asked from a line that goes (the kept text, a failed read): focus moves to what happens next,
  // once, never to a later draft somebody else starts.
  const [wantsFocus, setWantsFocus] = useState(false);
  const asked = useAskedQuestions(doc.projectId, data, doc.ledger.read.version);
  // Kept here: a chosen question takes the line away while it runs, and a failure brings it back open.
  const [open, setOpen] = useState(false);
  // One place for one idea: the questions hold it, so it is not offered again as a kept text.
  const waitingText = asked && keptText.trim() === asked.idea.trim() ? '' : keptText;

  const lead = ended
    ? endedSentence(ended, !running && !data?.engine_problem)
    : t('protocolStart', draft?.mine || doc.ledger.started ? 'draftTextKept' : 'textKept');

  const draftable = data && !running && keptText.trim().length <= DRAFT_LIMIT;
  const canDraft = draftable && !data.engine_problem;
  const limit = draftable && data.engine_problem === 'PROTOCOL_DRAFT_LIMIT' ? engineSentence(data) : null;
  const ask = () => {
    setWantsFocus(true);
    // Another choice: what the questions were refused no longer answers anything.
    chosen.reset();
    const pressed = document.activeElement;
    // Over written fields no question could be acted on: the draft is not told to ask.
    start.mutate(doc.ledger.read.is_empty ? undefined : {own: true}, {
      onSuccess: (answer) => {
        if (answer?.draft?.status === 'running') return;
        // Already over: no wait line comes, so nothing later may take the focus.
        setWantsFocus(false);
        // Not from somebody who went elsewhere meanwhile.
        const stayed = document.activeElement === pressed || document.activeElement === document.body;
        if (stayed && answer?.kept?.status !== 'done') focusVersionsControl();
      },
      onError: (error) => {
        // Refused because a draft runs: its line takes the button's place, and the focus.
        if (error instanceof DraftRefused && error.why === null) return;
        setWantsFocus(false);
        // The limit is said where the button was.
        const sentence = atLimit(error) ? null : refusalSentence(error);
        if (sentence) toast.error(sentence);
      },
    });
  };

  // A question chosen here leaves with its button too: the running line takes the focus.
  const choose = {
    ...chosen,
    mutate: (how: Parameters<typeof chosen.mutate>[0]) => {
      setWantsFocus(true);
      start.reset();
      chosen.mutate(how, {
        // No wait line comes, so nothing later may take the focus.
        onSuccess: (answer) => {
          if (answer?.draft?.status !== 'running') setWantsFocus(false);
        },
        onError: (error) => {
          // The refusal is said in the panel, which may have been hidden meanwhile.
          setOpen(true);
          if (!(error instanceof DraftRefused && error.why === null)) setWantsFocus(false);
        },
      });
    },
  } as typeof chosen;

  const checkAgain = () => {
    setWantsFocus(true);
    void queryClient.refetchQueries({queryKey: protocolKeys.document(doc.projectId)});
  };

  return (
    <>
      {running && (
        <RunningLine
          checkFailed={state.isError}
          takeFocus={wantsFocus && !busy}
          onFocused={() => setWantsFocus(false)}
        />
      )}
      {state.isError && !data && (
        <div role="status" className={LINE}>
          <p>{t('protocolStart', 'noticeCheckFailed')}</p>
          <Button size="sm" variant="outline" onClick={() => void state.refetch()}>
            {t('protocolStart', 'draftCheckAgain')}
          </Button>
        </div>
      )}
      {draft?.status === 'done' && <DoneLine doc={doc} draft={draft} onCheckAgain={checkAgain} />}
      <AlreadyDrafted projectId={doc.projectId} state={data} takeFocus={start.isSuccess || chosen.isSuccess} className={LINE} />
      {asked && data && (
        <QuestionsLine doc={doc} asked={asked} state={data} start={choose} busy={start.isPending || running} open={open} onToggle={() => setOpen(!open)} />
      )}
      {waitingText !== '' && (
        <KeptText
          doc={doc}
          text={waitingText}
          lead={lead}
          failed={ended !== null}
          onDraft={canDraft ? ask : undefined}
          busy={busy}
          limit={limit}
          refused={atLimit(start.error)}
        />
      )}
    </>
  );
}

/** One clashed field: what the other writer stored and what waits here, as it is typed now. */
function ClashRow({doc, fieldKey, theirs}: {doc: ProtocolDocumentApi; fieldKey: ProtocolFieldKey; theirs: FieldValue}) {
  const mine = useWatch({control: doc.form.control, name: fieldKey, exact: true}) as FieldValue;
  return <ClashSides fieldKey={fieldKey} theirs={theirs} mine={mine} />;
}

/** What the page says above its body: a reader's note, a clash waiting for a choice, fields the server refused. */
export function ProtocolNotices({doc}: {doc: ProtocolDocumentApi}) {
  const {labels, can_edit: canEdit} = doc.ledger.read;
  const clashing = useProtocolFact(doc, (_edits, ledger) => ledger.clashes.length);
  const starting = useProtocolFact(doc, isStarting) && canEdit;
  const keptText = useStartText(doc.projectId);
  const goTo = useGoToField();
  const leadId = useId();
  const {errors} = useFormState({control: doc.form.control});
  const refused = PROTOCOL_KEYS.filter((key) => (get(errors, key) as {type?: string} | undefined)?.type === 'server');

  const keepMine = async () => {
    const outcome = await doc.keepMine();
    // The button is gone with the banner: focus goes to the bar, not to the page's top.
    if (outcome === 'saved' || outcome === 'kept') focusVersionsControl();
    if (outcome !== 'invalid') return;
    // Nothing was stored: another field of the page is refused. Say so, and go to it.
    const broken = PROTOCOL_KEYS.filter((key) => doc.form.getFieldState(key).error);
    toast.error(fillCopy(t('protocol', 'keepMineInvalid'), {fields: broken.map((key) => fieldLabel(key, labels)).join(', ')}));
    const first = firstErrorKey(doc);
    if (first) goTo(first);
  };

  const loadLatest = async () => {
    if (await doc.loadLatest()) focusVersionsControl();
  };

  return (
    <>
      {!canEdit && (
        <p role="status" className={`${LINE} text-muted-foreground`}>
          {t('protocol', 'readOnlyNote')}
        </p>
      )}
      {canEdit && !starting && <DraftNotices doc={doc} keptText={keptText} />}
      {clashing > 0 && (
        <div role="group" aria-labelledby={leadId} className="flex max-h-[60vh] flex-col gap-2 overflow-hidden border-b border-border/40 px-4 py-2 text-[13px]">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
            {/* The only part announced by itself: the texts below follow what is typed. */}
            <p id={leadId} role="alert" className="min-w-0 flex-1 basis-56">
              {t('protocol', 'clashLead')}
            </p>
            <div className={CHOICES}>
              <Button id={CLASH_FIRST_BUTTON_ID} size="sm" variant="outline" disabled={doc.saving} onClick={() => void loadLatest()}>
                {t('protocol', 'clashLoadLatest')}
              </Button>
              <Button size="sm" variant="outline" disabled={doc.saving} onClick={() => void keepMine()}>
                {t('protocol', 'clashKeepMine')}
              </Button>
            </div>
          </div>
          <p id={CLASH_NOTICE_ID} className="text-muted-foreground">
            <span>{t('protocol', doc.ledger.refused ? 'clashChoicesRefused' : 'clashChoicesFound')}</span> <span>{t('protocol', 'clashSaveOff')}</span>
          </p>
          <ul aria-label={t('protocol', 'clashFieldsLabel')} className="min-h-0 space-y-3 overflow-y-auto">
            {doc.ledger.clashes.map(({key, current}) => (
              <li key={key} className="space-y-1">
                <p className="font-medium text-foreground">{fieldLabel(key as ProtocolFieldKey, labels)}</p>
                <ClashRow doc={doc} fieldKey={key as ProtocolFieldKey} theirs={current as FieldValue} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {refused.length > 0 && (
        <p role="alert" className={LINE}>
          {t('protocol', 'refusedLead')} <strong>{refused.map((key) => fieldLabel(key, labels)).join(', ')}</strong>
        </p>
      )}
    </>
  );
}
