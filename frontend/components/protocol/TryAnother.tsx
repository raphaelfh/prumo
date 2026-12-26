/** "Try another question": under the review question, its author may have it drawn again. */
import {useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode} from 'react';
import {flushSync} from 'react-dom';
import {toast} from 'sonner';

import {AskedQuestions} from '@/components/protocol/AskedQuestions';
import {endedSentence, isEngineCode, OUTCOME_CLASS, QUIET_LINK, refusalSentence, suggestionFailure} from '@/components/protocol/draftCopy';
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
import {fieldId} from '@/lib/protocol/fields';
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
  type AgainPanel,
} from '@/stores/protocolStartText';
import {cn} from '@/lib/utils';

/** Only for focus that fell to the page: the running line takes it, else the review question. */
function landFocus(): void {
  if (document.activeElement && document.activeElement !== document.body) return;
  (document.getElementById(RUNNING_LINE_ID) ?? document.getElementById(fieldId('protocol_metadata.review_question')))?.focus();
}

/** A button without a border, alone on its line: its text starts where the field does. */
const FIELD_EDGE = '-ml-2.5 [@media(pointer:coarse)]:-ml-3.5';

/** The panel. It says when it goes from under the focus. */
function Panel({id, onGone, children}: {id: string; onGone: () => void; children: ReactNode}) {
  const panel = useRef<HTMLDivElement>(null);
  const gone = useRef(onGone);
  useLayoutEffect(() => {
    gone.current = onGone;
  });
  useLayoutEffect(() => {
    const node = panel.current;
    return () => {
      const held = document.activeElement;
      if (!node || !(held instanceof HTMLElement) || !node.contains(held)) return;
      // Before the waiting line inside hands it on by its own rule.
      held.blur();
      gone.current();
    };
  }, []);
  return (
    <div ref={panel} id={id} className="space-y-3">
      {children}
    </div>
  );
}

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
  onType: (emptied: boolean) => void;
  /** Absent with no questions to go back to. */
  onBack?: () => void;
  /** The person emptied the box: it does not fill again. */
  emptied: boolean;
  textId: string;
}

/** The idea, and what can be asked of it. */
function IdeaForm({projectId, state, again, start, failed, refused, onSuggest, onOwnWords, onType, onBack, emptied, textId}: FormProps) {
  const typed = useStartText(againKey(projectId));
  // A box the person emptied stays empty; otherwise it holds the idea until something is typed.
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
            keepStartText(againKey(projectId), text);
            onType(text.trim() === '');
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
      {onBack && (
        <Button type="button" variant="ghost" size="sm" className={FIELD_EDGE} disabled={busy} onClick={onBack}>
          {t('protocolAsk', 'back')}
        </Button>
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
  // The panel went from under the focus, or a redraw pressed in it is about to take it away.
  const handOff = useRef(false);
  useEffect(() => {
    // While a start is on its way, its refusal may still have the focus to take.
    if (!handOff.current || start.isPending || document.getElementById(panelId)) return;
    // After the notices above have drawn their line.
    const later = setTimeout(() => {
      handOff.current = false;
      landFocus();
    });
    return () => clearTimeout(later);
  });
  // No running draft only suspends the offer: it has ended, and a typed text must not wait unseen.
  const over = data?.again === null && data.draft?.status !== 'running';
  // It runs again when the box empties: other text of the person's was in the way.
  const inBox = useStartText(projectId);
  useEffect(() => {
    if (over && typed !== '') handBackAgainText(projectId);
  }, [over, typed, inBox, projectId]);

  if (!offered || !again) {
    // A refusal ended the offer: the link is gone, and the reason is still owed.
    return refused && !again ? (
      <div className="text-[13px]">
        <Said text={refused} refused />
      </div>
    ) : null;
  }

  const waiting = data?.draft?.mine === true && data.draft.kind === 'suggest' && data.draft.status === 'running';
  const failed = waiting ? null : failedAgain(data);
  const ask = again.ask;
  const held = panel?.draftId === again.draft_id ? panel : undefined;
  // A failure that came while the panel was closed opens it.
  const unseen = failed !== null && failed.id !== held?.seen;
  const open = unseen || (held?.open ?? (!!ask || waiting || failed !== null || refused !== null));
  const change = (patch: Omit<AgainPanel, 'draftId'>) => setAgainPanel(projectId, again.draft_id, patch);
  const changing = held ? held.changing : undefined;
  const ledTo = held ? held.back : undefined;
  const ledPast = failed?.kind === 'suggest' && ledTo !== failed.id;
  const hidden = ledPast || (ask ? changing === ask.draft_id : false);
  const questions = ask && !hidden ? ask : null;
  const busy = start.isPending;

  const send = (how: How) =>
    start.mutate(how, {
      // Answered already over, with the offer still here: the panel stayed, so nothing is owed.
      onSuccess: (answer) => {
        if (answer?.draft?.status !== 'running' && answer?.again?.draft_id === again.draft_id) handOff.current = false;
      },
      // A refusal is said where it is, and takes the focus itself.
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
  const back = () => {
    // What a start from this form was refused does not follow onto the questions.
    start.reset();
    flushSync(() => change({changing: undefined, back: failed?.id}));
    document.getElementById(panelId)?.querySelector('h2')?.focus();
  };
  const close = () => {
    change({open: false, seen: failed?.id});
    document.getElementById(linkId)?.focus();
  };

  return (
    <div data-testid="try-another" className="min-w-0 space-y-3 break-words text-[13px]">
      <Button
        id={linkId}
        type="button"
        variant="link"
        size="sm"
        className={cn(QUIET_LINK, FIELD_EDGE)}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        disabled={busy}
        onClick={() => change({open: !open, seen: failed?.id})}
      >
        {t('protocolAgain', 'link')}
      </Button>
      {open && (
        <Panel id={panelId} onGone={() => (handOff.current = true)}>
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
              inPanel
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
                onType={(emptied) => {
                  change({open: true, emptied});
                  if (!start.isPending) start.reset();
                }}
                onBack={ask ? back : undefined}
                emptied={!!held?.emptied}
                textId={textId}
              />
            )
          )}
          <Button type="button" variant="ghost" size="sm" className={FIELD_EDGE} disabled={busy} onClick={close}>
            {t('protocolAgain', 'close')}
          </Button>
        </Panel>
      )}
    </div>
  );
}
