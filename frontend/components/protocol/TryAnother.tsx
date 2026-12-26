/** "Try another question": under the review question, its author may have it drawn again. */
import {useEffect, useId, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {toast} from 'sonner';

import {AskedQuestions} from '@/components/protocol/AskedQuestions';
import {endedSentence, isEngineCode, OUTCOME_CLASS, refusalSentence, suggestionFailure} from '@/components/protocol/draftCopy';
import {NoEngine} from '@/components/protocol/NoEngine';
import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import {RUNNING_LINE_ID} from '@/hooks/protocol/headerFocus';
import {useReadPast} from '@/hooks/protocol/useAskedQuestions';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {
  DraftRefused,
  OUTCOME,
  refusalState,
  useFocusHandOff,
  useProtocolDraft,
  useRefusalFocus,
  useStartDraft,
} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {formatLocalFrom} from '@/lib/format-date';
import {fillCopy} from '@/lib/protocol/fillCopy';
import type {ProtocolDraft, ProtocolDraftState} from '@/services/protocolDraftService';
import {
  againKey,
  handBackAgainText,
  keepStartText,
  setAgainPanel,
  useAgainPanel,
  useStartText,
  useUnsettled,
} from '@/stores/protocolStartText';

/** An idea is shorter than a pasted protocol: the API's own bound. */
const IDEA_MAX = 999;

type Start = ReturnType<typeof useStartDraft>;
type How = Parameters<Start['mutate']>[0];
type Again = NonNullable<ProtocolDraftState['again']>;

/** Why the last step gave nothing, or what stops the next: it takes the focus of a button that went. */
function Said({text, refused}: {text: string; refused: boolean}) {
  const line = useRef<HTMLParagraphElement>(null);
  useRefusalFocus(line, refused);
  return (
    <p ref={line} role="status" {...OUTCOME} className={`${OUTCOME_CLASS} text-foreground`}>
      {text}
    </p>
  );
}

/** My suggestion runs: the line the pressed button gave way to. */
function Waiting({takeFocus}: {takeFocus: boolean}) {
  const line = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (takeFocus && document.activeElement === document.body) line.current?.focus();
  }, [takeFocus]);
  useFocusHandOff(line);
  return (
    <p ref={line} tabIndex={-1} role="status" className={`${OUTCOME_CLASS} text-muted-foreground`}>
      {t('protocolAgain', 'waiting')}
    </p>
  );
}

/** My last suggestion or redraw, latest or kept beside a colleague's draft, when it gave nothing. */
function failedAgain(state: ProtocolDraftState | undefined): ProtocolDraft | null {
  const last = [state?.draft, state?.kept].find((draft) => draft?.mine && (draft.kind === 'suggest' || draft.replaces));
  return last && (last.status === 'failed' || last.status === 'nothing') ? last : null;
}

interface FormProps {
  projectId: string;
  state: ProtocolDraftState;
  again: Again;
  start: Start;
  /** Why the last suggestion or redraw gave nothing. */
  failed: ProtocolDraft | null;
  /** The person asked just now and was refused. */
  refused: string | null;
  onSuggest: (text: string) => void;
  onOwnWords: (text: string) => void;
  onType: () => void;
  textId: string;
}

/** The idea, and what can be asked of it. */
function IdeaForm({projectId, state, again, start, failed, refused, onSuggest, onOwnWords, onType, textId}: FormProps) {
  const typed = useStartText(againKey(projectId));
  // A box the person emptied stays empty; otherwise it holds the idea until something is typed.
  const [emptied, setEmptied] = useState(false);
  const value = typed || (emptied ? '' : again.idea);
  const engine = state.engine_problem;
  const limit = again.questions_until
    ? fillCopy(t('protocolAgain', 'limit'), {time: formatLocalFrom(again.questions_until)})
    : null;
  const suggestFailed = failed?.kind === 'suggest';
  const ended =
    failed && !(engine && isEngineCode(failed.error_code)) && !(suggestFailed && limit)
      ? suggestFailed
        ? suggestionFailure(failed.error_code)
        : endedSentence(failed, !engine)
      : null;
  const said = refused ?? ended;
  const retry = suggestFailed || (refused !== null && !!start.variables && 'suggest' in start.variables);
  // A way on beside the suggestion, once it or a redraw gave nothing, or none is left.
  const ownWords = said !== null || failed !== null || limit !== null;
  // The drafts' limit stops no suggestion; any other problem stops both.
  const canSuggest = !limit && (!engine || engine === 'PROTOCOL_DRAFT_LIMIT');
  const noEngine = engine && (!canSuggest || ownWords);
  const busy = start.isPending;
  const blank = value.trim() === '';
  const noteId = `${textId}-note`;

  return (
    <div className="space-y-3">
      <p className="text-muted-foreground">{t('protocolAgain', 'lead')}</p>
      <div className="space-y-1.5">
        <Label htmlFor={textId}>{t('protocolAgain', 'idea')}</Label>
        <Textarea
          grip={false}
          id={textId}
          size="sm"
          maxLength={IDEA_MAX}
          placeholder={t('protocolAgain', 'idea')}
          disabled={busy}
          value={value}
          onChange={(event) => {
            const text = event.target.value;
            setEmptied(text.trim() === '');
            keepStartText(againKey(projectId), text);
            onType();
          }}
        />
        <p className="text-right text-[11px] text-muted-foreground">
          {fillCopy(t('protocol', 'previewCounter'), {n: value.length, max: IDEA_MAX})}
        </p>
      </div>
      {said && said !== limit && <Said key={said} text={said} refused={refused !== null} />}
      {limit && <Said text={limit} refused={refused !== null} />}
      {noEngine && (
        <NoEngine
          projectId={projectId}
          state={state}
          problem={engine}
          refused={refusalState(start.error) !== null}
          onRepaired={() => document.getElementById(textId)?.focus()}
        />
      )}
      <div className="flex flex-wrap items-center gap-2 [@media(pointer:coarse)]:gap-3">
        {canSuggest && (
          <Button type="button" variant="outline" size="sm" disabled={busy || blank} onClick={() => onSuggest(value)}>
            {t('protocolAgain', retry ? 'retry' : 'suggest')}
          </Button>
        )}
        {ownWords && !engine && (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-describedby={noteId}
            disabled={busy || blank}
            onClick={() => onOwnWords(value)}
          >
            {t('protocolAgain', 'ownWords')}
          </Button>
        )}
      </div>
      {ownWords && !engine && (
        <p id={noteId} className="text-muted-foreground">
          {t('protocolAgain', 'ownWordsNote')}
        </p>
      )}
    </div>
  );
}

/** `offered`: the review question is still the AI's and has no unsaved edit. */
export function TryAnother({doc, offered}: {doc: ProtocolDocumentApi; offered: boolean}) {
  const {projectId} = doc;
  const {can_edit: canEdit, version} = doc.ledger.read;
  const {data} = useProtocolDraft(projectId, canEdit && offered);
  const again = canEdit ? (data?.again ?? null) : null;
  useReadPast(projectId, again?.draft_id ?? null, again?.version, version);
  // The screen that asked, and would say it, may be gone when a refusal comes.
  const start = useStartDraft(projectId, (error) => {
    const sentence = refusalSentence(error);
    if (sentence) toast.error(sentence);
  });
  const unsettled = useUnsettled(projectId, start.error instanceof DraftRefused ? start.error.requestId : undefined);
  // One the state read names is said by the engine row, for as long as it holds.
  const refused = unsettled && !refusalState(start.error) ? refusalSentence(start.error) : null;
  const panel = useAgainPanel(projectId);
  const typed = useStartText(againKey(projectId));
  const panelId = useId();
  const linkId = `${panelId}-link`;
  const textId = `${panelId}-idea`;
  const [suggested, setSuggested] = useState(false);
  // A redraw takes the panel away with its button: the running line then takes the focus.
  const handOff = useRef(false);
  useEffect(() => {
    if (!handOff.current || (offered && again)) return;
    // After the notices above have drawn their line.
    const later = setTimeout(() => {
      const line = document.getElementById(RUNNING_LINE_ID);
      if (!line) return;
      handOff.current = false;
      if (document.activeElement === document.body) line.focus();
    });
    return () => clearTimeout(later);
  });
  // No running draft only suspends the offer: it has ended, and a typed text must not wait unseen.
  const over = data?.again === null && data.draft?.status !== 'running';
  useEffect(() => {
    if (over && typed !== '') handBackAgainText(projectId);
  }, [over, typed, projectId]);

  if (!offered || !again) {
    // A refusal ended the offer: the link is gone, and the reason is still owed.
    return refused ? (
      <div className="text-[13px]">
        <Said text={refused} refused />
      </div>
    ) : null;
  }

  const waiting = data?.draft?.mine === true && data.draft.kind === 'suggest' && data.draft.status === 'running';
  const failed = waiting ? null : failedAgain(data);
  const ask = again.ask;
  const held = panel?.draftId === again.draft_id ? panel : undefined;
  const open = held?.open ?? (!!ask || waiting || failed !== null || refused !== null);
  const change = (patch: {open?: boolean; changing?: string}) => setAgainPanel(projectId, again.draft_id, patch);
  const questions = ask && held?.changing !== ask.draft_id && failed?.kind !== 'suggest' ? ask : null;
  const busy = start.isPending;

  const send = (how: How) =>
    start.mutate(how, {
      // No running line comes: nothing later may take the focus.
      onSuccess: (answer) => {
        if (answer?.draft?.status !== 'running') handOff.current = false;
      },
      onError: () => {
        handOff.current = false;
      },
    });
  const redraw = (how: How) => {
    handOff.current = !!document.getElementById(panelId)?.contains(document.activeElement);
    change({open: true, changing: undefined});
    send(how);
  };
  const ownWords = (text: string) => redraw({own: true, text, again: again.draft_id});
  const suggest = (text: string) => {
    setSuggested(true);
    change({open: true});
    send({suggest: true, text, again: again.draft_id});
  };
  // The questions' own starts, which reconsider the same draft.
  const carrying = {
    ...start,
    mutate: (how: How) => redraw({...how, again: again.draft_id} as How),
  } as Start;
  const changeIdea = () => {
    if (!ask) return;
    start.reset();
    flushSync(() => change({open: true, changing: ask.draft_id}));
    document.getElementById(textId)?.focus();
  };
  const close = () => {
    change({open: false});
    document.getElementById(linkId)?.focus();
  };

  return (
    <div data-testid="try-another" className="min-w-0 space-y-3 break-words text-[13px]">
      <Button
        id={linkId}
        type="button"
        variant="link"
        size="sm"
        // The link lines up with the field's own edge.
        className="-ml-2.5 [@media(pointer:coarse)]:-ml-3.5"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={busy}
        onClick={() => change({open: !open})}
      >
        {t('protocolAgain', 'link')}
      </Button>
      {open && (
        <div id={panelId} className="space-y-3">
          {waiting ? (
            <Waiting takeFocus={suggested} />
          ) : questions && data ? (
            <AskedQuestions
              projectId={projectId}
              asked={{ask: questions, idea: again.idea, draft: failed ?? undefined}}
              state={data}
              start={carrying}
              onChangeIdea={changeIdea}
              title={t('protocolAgain', 'title')}
              lead={t('protocolAgain', 'titleLead')}
            />
          ) : (
            data && (
              <IdeaForm
                projectId={projectId}
                state={data}
                again={again}
                start={start}
                failed={failed}
                refused={refused}
                onSuggest={suggest}
                onOwnWords={ownWords}
                onType={() => {
                  change({open: true});
                  if (!start.isPending) start.reset();
                }}
                textId={textId}
              />
            )
          )}
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={close}>
            {t('protocolAgain', 'close')}
          </Button>
        </div>
      )}
    </div>
  );
}
