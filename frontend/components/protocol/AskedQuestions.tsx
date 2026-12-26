import {ChevronRight} from 'lucide-react';
import {useId, useLayoutEffect, useRef, useState} from 'react';

import {endedSentence, isEngineCode, OUTCOME_CLASS, refusalSentence} from '@/components/protocol/draftCopy';
import {ReviewLinkList} from '@/components/protocol/ExistingReviews';
import {NoEngine} from '@/components/protocol/NoEngine';
import {Button} from '@/components/ui/button';
import {Collapsible, CollapsibleContent, CollapsibleTrigger} from '@/components/ui/collapsible';
import {COARSE_HIT} from '@/components/ui/touch';
import type {AskedQuestions as Asked} from '@/hooks/protocol/useAskedQuestions';
import {DraftRefused, OUTCOME, refusalState, type useStartDraft} from '@/hooks/protocol/useProtocolDraft';
import {t} from '@/lib/copy';
import {reviewLinks, searchTerms} from '@/lib/protocol/existingReviews';
import type {ProtocolDraft, ProtocolDraftCandidate, ProtocolDraftState} from '@/services/protocolDraftService';
import {useUnsettled} from '@/stores/protocolStartText';
import {REVIEW_TYPES} from '@/types/project';

/** The idea as it was sent: three lines of it, and the rest on demand where that cuts it. */
function Idea({text}: {text: string}) {
  const id = useId();
  const paragraph = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);
  // Measured while clamped, and again when the width changes: an open text is not cut, and says nothing.
  useLayoutEffect(() => {
    const node = paragraph.current;
    if (!node || open) return;
    const measure = () => setCut(node.scrollHeight > node.clientHeight);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [text, open]);
  return (
    <div className="min-w-0 rounded-lg bg-muted/50 px-3 py-2">
      <p className="text-muted-foreground">{t('protocolAsk', 'yourIdea')}</p>
      <p ref={paragraph} id={id} className={`whitespace-pre-wrap break-words text-foreground ${open ? '' : 'line-clamp-3'}`}>
        {text}
      </p>
      {cut && (
        <Button type="button" variant="ghost" size="xs" className="mt-0.5" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
          {t('protocol', open ? 'showLess' : 'showMore')}
        </Button>
      )}
    </div>
  );
}

interface CandidateProps {
  candidate: ProtocolDraftCandidate;
  heading: 'h3' | 'h4';
  /** Absent where no draft can start: the question stays readable. */
  onDraft?: () => void;
  disabled: boolean;
}

/** One question the idea could mean. Its texts are the model's: plain text, and no link but the search's. */
function Candidate({candidate, heading: Heading, onDraft, disabled}: CandidateProps) {
  const questionId = useId();
  const linksId = useId();
  const terms = searchTerms(candidate);
  const links = reviewLinks(candidate, {scoping: candidate.review_type === 'scoping'});
  const type = REVIEW_TYPES[candidate.review_type];
  return (
    <li className="min-w-0 space-y-2 rounded-lg bg-muted/50 p-3">
      <Heading id={questionId} className="text-sm font-semibold text-foreground">
        {candidate.question}
      </Heading>
      <p className="text-muted-foreground">
        <span className="font-medium text-foreground">{type.label}</span>
        <span className="sr-only">: </span> {t('reviewTypes', type.line)}
      </p>
      {/* Each label close to its own text, the two groups apart. */}
      <dl className="space-y-2">
        <div className="space-y-0.5">
          <dt className="text-muted-foreground">{t('protocolAsk', 'chooseIf')}</dt>
          <dd className="text-foreground">{candidate.choose_if}</dd>
        </div>
        <div className="space-y-0.5">
          <dt className="text-muted-foreground">{t('protocolAsk', 'assumes')}</dt>
          <dd className="text-foreground">{candidate.assumes}</dd>
        </div>
      </dl>
      {onDraft && (
        <div className="pt-1 [@media(pointer:coarse)]:pt-3">
          <Button type="button" variant="outline" size="sm" aria-describedby={questionId} disabled={disabled} onClick={onDraft}>
            {t('protocolAsk', 'draftFrom')}
          </Button>
        </div>
      )}
      {/* Closed at first, so that the questions can be compared. Never off: looking starts nothing. */}
      {links.length > 0 && (
        <Collapsible className="[@media(pointer:coarse)]:pt-3">
          <CollapsibleTrigger
            id={linksId}
            aria-describedby={questionId}
            className={`group relative flex items-center gap-1 rounded-sm font-medium text-muted-foreground hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}
          >
            <ChevronRight className="h-4 w-4 transition-transform group-data-[state=open]:rotate-90" strokeWidth={1.5} aria-hidden="true" />
            {t('protocolAsk', 'lookFor')}
          </CollapsibleTrigger>
          <CollapsibleContent role="group" aria-labelledby={linksId} className="space-y-1 pt-2 [@media(pointer:coarse)]:space-y-4 [@media(pointer:coarse)]:pt-4">
            <dl>
              <dt className="text-muted-foreground">{t('protocolFrames', 'existingTerms')}</dt>
              <dd className="text-foreground">{terms}</dd>
            </dl>
            <ReviewLinkList links={links} terms={terms} />
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  );
}

interface AskedQuestionsProps {
  projectId: string;
  /** `draft` is absent for suggestions with no draft of theirs to speak of. */
  asked: Omit<Asked, 'draft'> & {draft?: ProtocolDraft};
  state: ProtocolDraftState;
  start: ReturnType<typeof useStartDraft>;
  /** Another start on this screen is on its way. */
  busy?: boolean;
  /** Absent while there are unsaved edits in the document: the box would hide them. */
  onChangeIdea?: () => void;
  /** Start box only. */
  onByHand?: () => void;
  /** In place of the start box's heading and the line under it. */
  title?: string;
  lead?: string;
  /** Under the review question, where the protocol holds text already. */
  inPanel?: boolean;
}

/** The questions an idea could mean, to draft from one, or to go on without them. */
export function AskedQuestions({projectId, asked, state, start, busy: elsewhere = false, onChangeIdea, onByHand, title: heading, lead, inPanel}: AskedQuestionsProps) {
  const {ask, idea, draft} = asked;
  const titleId = useId();
  const titleLine = useRef<HTMLHeadingElement>(null);
  // Under the start box's own heading, or above the document's sections.
  const Title = onByHand ? 'h3' : 'h2';
  const engine = state.engine_problem;
  const unsettled = useUnsettled(projectId, start.error instanceof DraftRefused ? start.error.requestId : undefined);
  const named = refusalState(start.error) !== null;
  const refused = unsettled && !named ? refusalSentence(start.error) : null;
  // A draft from one of these that gave nothing back. An engine that cannot be used says itself below.
  const failed =
    draft && (draft.status === 'failed' || draft.status === 'nothing') && !(engine && isEngineCode(draft.error_code)) ? draft : null;
  const busy = start.isPending || elsewhere;

  return (
    <div className="min-w-0 space-y-4 break-words text-[13px]">
      {failed && (
        <p role="status" {...OUTCOME} className={`${OUTCOME_CLASS} text-foreground`}>
          {endedSentence(failed, !engine, inPanel)}
        </p>
      )}
      <div className="space-y-1">
        <Title ref={titleLine} id={titleId} {...(failed ? {tabIndex: -1} : OUTCOME)} className={`${OUTCOME_CLASS} text-sm font-semibold text-foreground`}>
          {heading ?? t('protocolAsk', 'title')}
        </Title>
        <p className="text-muted-foreground">{lead ?? t('protocolAsk', 'lead')}</p>
      </div>
      <Idea text={idea} />
      {refused && (
        <p role="alert" className="text-foreground">
          {refused}
        </p>
      )}
      {/* Said again: Safari drops the list's role from a list drawn without bullets. */}
      <ul role="list" aria-labelledby={titleId} className="space-y-3">
        {ask.candidates.map((candidate, index) => (
          <Candidate
            key={`${ask.draft_id}-${index}`}
            candidate={candidate}
            heading={onByHand ? 'h4' : 'h3'}
            disabled={busy}
            onDraft={engine ? undefined : () => start.mutate({choice: {draft_id: ask.draft_id, index}, text: idea})}
          />
        ))}
      </ul>
      {engine && <NoEngine projectId={projectId} state={state} problem={engine} refused={named} onRepaired={() => titleLine.current?.focus()} />}
      <div className="flex flex-wrap items-center gap-2 [@media(pointer:coarse)]:gap-3">
        {!engine && (
          <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => start.mutate({own: true, text: idea})}>
            {t('protocolAsk', 'ownWords')}
          </Button>
        )}
        {onChangeIdea && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onChangeIdea}>
            {t('protocolAsk', 'change')}
          </Button>
        )}
        {onByHand && (
          <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onByHand}>
            {t('protocolStart', 'fillMyself')}
          </Button>
        )}
      </div>
    </div>
  );
}
