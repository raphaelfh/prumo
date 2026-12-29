/** The ways into a strategy when there is none, the protocol's own first: the only controls that start a document. */
import {useEffect, useId, useRef, useState, type ReactNode} from 'react';

import {QUIET_LINK} from '@/components/protocol/draftCopy';
import {UseProtocolStrategyDialog} from '@/components/protocol/search/UseProtocolStrategyDialog';
import {CheckQuery} from '@/components/search/strategy/CheckQuery';
import {PartRow, ProtocolText, StartBlock, StartSkeleton, type QuestionPart} from '@/components/search/strategy/StartParts';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import {returnFocus} from '@/lib/dialogOpener';
import {formatLocalDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {assignHues, NO_HUES} from '@/lib/search/conceptHues';
import type {StrategyDocument} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';
import type {ProtocolQueryRead} from '@/services/strategyService';

/** What the protocol page has of the question: `unsaved` is typed there and not saved. */
export type QuestionState = 'none' | 'unsaved' | 'saved';

/** Without parts there is nothing to tick: what is missing, and the way to write it. */
const MISSING = {
  none: {title: 'noQuestionTitle', body: 'noQuestionBody', write: 'noQuestionWrite'},
  unsaved: {title: 'questionUnsavedTitle', body: 'questionUnsavedBody', write: 'questionUnsavedWrite'},
  saved: {title: 'noPartsTitle', body: 'noPartsBody', write: 'noPartsWrite'},
} as const;

/** A link among buttons: its words start where theirs would. */
const LINK = cn(QUIET_LINK, '-ml-2.5 [@media(pointer:coarse)]:-ml-3.5');

interface StrategyStartProps {
  parts: QuestionPart[];
  /** What the protocol holds; `undefined` when it could not be read. */
  protocol: ProtocolQueryRead | undefined;
  /** It is still being read: which way comes first is not known. */
  reading: boolean;
  question: QuestionState;
  /** The protocol's search text has edits that are not saved: here is the saved one. */
  textUnsaved: boolean;
  /** A saved strategy was put aside by *Start over*, and is kept until another one is saved. */
  startedOver: boolean;
  /** A conflict waits for its answer: nothing can be started before it. */
  disabled: boolean;
  /** What says why. */
  disabledBy: string;
  visible: boolean;
  /** The view, made able to take the focus when this screen is gone. */
  region: () => HTMLElement | null;
  /** Said under the title. */
  notice: ReactNode;
  onBuild: (parts: QuestionPart[]) => void;
  onUseText: (query: string) => void;
  onUseProtocol: (document: StrategyDocument) => void;
  onHold: (typed: boolean) => void;
  /** Opens the protocol's field for the strategy. Absent, like the next, for who cannot edit the protocol. */
  onWrite?: () => void;
  onWriteQuestion?: () => void;
}

export function StrategyStart(props: StrategyStartProps) {
  const {parts, protocol, reading, question, textUnsaved, startedOver, disabled, disabledBy, visible, region, notice} = props;
  const {onBuild, onUseText, onUseProtocol, onHold, onWrite, onWriteQuestion} = props;
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  /** What the person ticked or not, over what is suggested. */
  const [ticks, setTicks] = useState<Partial<Record<QuestionPart['element'], boolean>>>({});
  const [checking, setChecking] = useState<{seed: string; from: 'typed' | 'paste'} | null>(null);
  const [offered, setOffered] = useState<StrategyDocument | null>(null);
  const useButton = useRef<HTMLButtonElement>(null);

  // *Back* returns to the button that opened the box.
  const cameFrom = useRef<string | null>(null);
  useEffect(() => {
    if (checking || !cameFrom.current) return;
    root.current?.querySelector<HTMLElement>(`[data-opens="${cameFrom.current}"]`)?.focus();
    cameFrom.current = null;
  }, [checking]);

  const off = {disabled, 'aria-describedby': disabled ? disabledBy : undefined};
  if (checking) {
    return (
      <div ref={root} className="grid gap-5">
        <CheckQuery
          seed={checking.seed}
          disabled={disabled}
          disabledBy={disabledBy}
          visible={visible}
          onHold={onHold}
          onUse={onUseText}
          onBack={() => {
            cameFrom.current = checking.from;
            onHold(false);
            setChecking(null);
          }}
        />
      </div>
    );
  }

  const frozen = protocol?.origin === 'saved' ? protocol.document : null;
  const text = protocol ? (frozen ? (protocol.query_text ?? protocol.protocol_text) : protocol.protocol_text) : '';
  const holdsText = text.trim() !== '';
  const ticked = parts.filter(({element, suggested}) => ticks[element] ?? suggested);
  const hues = assignHues(NO_HUES, 0, ticked.map(({element}) => ({id: element, element})));
  const missing = MISSING[question];

  return (
    <div ref={root} className="grid gap-5">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t('strategy', 'startTitle')}</h2>
        <p className="text-muted-foreground">{t('strategy', holdsText ? 'startFromProtocol' : 'startBody')}</p>
        {startedOver && <p className="text-muted-foreground">{t('strategy', 'startKept')}</p>}
        {textUnsaved && <p className="text-muted-foreground">{t('strategy', 'textUnsaved')}</p>}
        {notice}
      </div>

      {reading ? (
        <StartSkeleton />
      ) : (
        <>
          {holdsText && (
            <StartBlock
              tinted
              title={t('strategy', frozen ? 'savedTitle' : 'typedTitle')}
              lead={
                frozen ? (
                  <>
                    {protocol?.saved_at && (
                      <p>
                        {fill(t('strategy', protocol.saved_by_name ? 'savedOnBy' : 'savedOn'), {
                          date: formatLocalDate(protocol.saved_at),
                          name: protocol.saved_by_name ?? '',
                        })}
                      </p>
                    )}
                    {protocol?.question_changed && <p>{t('protocolSearch', 'questionChanged')}</p>}
                  </>
                ) : (
                  t('strategy', 'typedBody')
                )
              }
            >
              <ProtocolText text={text} />
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                {frozen ? (
                  <Button
                    ref={useButton}
                    size="sm"
                    data-start-build
                    {...off}
                    // Only what *Start over* put aside can be replaced.
                    onClick={() => (startedOver ? setOffered(frozen) : onUseProtocol(frozen))}
                  >
                    {t('protocolSearch', 'useTheirs')}
                  </Button>
                ) : (
                  <Button size="sm" data-start-build data-opens="typed" {...off} onClick={() => setChecking({seed: text, from: 'typed'})}>
                    {t('search', 'checkTyped')}
                  </Button>
                )}
                {onWrite && (
                  <Button variant="link" size="sm" className={LINK} onClick={onWrite}>
                    {t('strategy', 'editInProtocol')}
                  </Button>
                )}
              </div>
            </StartBlock>
          )}

          {parts.length > 0 ? (
            <StartBlock title={t('strategy', holdsText ? 'fromQuestionAgain' : 'fromQuestion')} lead={t('strategy', 'fromQuestionBody')}>
              <div>
                {parts.map((part) => {
                  const at = ticked.indexOf(part);
                  return (
                    <PartRow
                      key={part.element}
                      part={part}
                      number={at < 0 ? null : at + 1}
                      hue={hues.of.get(part.element) ?? null}
                      tick={{
                        disabled,
                        describedBy: off['aria-describedby'],
                        onChange: (on) => setTicks((now) => ({...now, [part.element]: on})),
                      }}
                    />
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <Button
                  variant={holdsText ? 'outline' : 'default'}
                  size="sm"
                  data-start-build={holdsText ? undefined : true}
                  disabled={disabled || ticked.length === 0}
                  aria-describedby={ticked.length === 0 ? `${id}-tick` : off['aria-describedby']}
                  onClick={() => onBuild(ticked)}
                >
                  {ticked.length === 0
                    ? t('strategy', 'buildNone')
                    : ticked.length === 1
                      ? t('strategy', 'buildOne')
                      : fill(t('strategy', 'buildMany'), {n: ticked.length})}
                </Button>
                {/* Always there, so that its words are spoken as they come. */}
                <p id={`${id}-tick`} role="status" className="text-muted-foreground">
                  {ticked.length === 0 && t('strategy', 'tickOne')}
                </p>
              </div>
            </StartBlock>
          ) : (
            <StartBlock
              title={t('strategy', missing.title)}
              lead={t('strategy', onWriteQuestion ? missing.body : 'nameYourself')}
            >
              <div className="flex flex-wrap gap-2">
                {onWriteQuestion && (
                  <Button variant={holdsText ? 'outline' : 'default'} size="sm" onClick={onWriteQuestion}>
                    {t('strategy', missing.write)}
                  </Button>
                )}
                <Button
                  variant={onWriteQuestion || holdsText ? 'outline' : 'default'}
                  size="sm"
                  data-start-build={holdsText ? undefined : true}
                  {...off}
                  onClick={() => onBuild([])}
                >
                  {t('strategy', 'buildEmpty')}
                </Button>
              </div>
            </StartBlock>
          )}
        </>
      )}

      <div className="grid gap-x-6 gap-y-3 border-t pt-4 @[36rem]/strategy:grid-cols-2">
        <div>
          <Button variant="link" size="sm" className={LINK} data-opens="paste" {...off} onClick={() => setChecking({seed: '', from: 'paste'})}>
            {t('search', 'pasteOpen')}
          </Button>
          <p className="text-muted-foreground">{t('strategy', 'pasteBody')}</p>
        </div>
        {onWrite && !reading && !holdsText && (
          <div>
            <Button variant="link" size="sm" className={LINK} onClick={onWrite}>
              {t('protocolSearch', 'write')}
            </Button>
            <p className="text-muted-foreground">{t('strategy', 'writeBody')}</p>
          </div>
        )}
      </div>

      <UseProtocolStrategyDialog
        // A dialog is not hidden with the view: it waits.
        open={visible && offered !== null}
        onClose={() => setOffered(null)}
        onConfirm={() => {
          if (offered) onUseProtocol(offered);
          setOffered(null);
        }}
        onCloseAutoFocus={(event) => returnFocus(event, useButton.current, region)}
      />
    </div>
  );
}
