/**
 * The end of the page of a result, for a manager: what the AI would decide alone, and the button that lets it. The
 * price is said before it and ticked: the button alone does nothing, and other figures take the tick away.
 */
import {useId, useRef, useState, type ReactNode} from 'react';

import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {useAcceptAiCheck} from '@/hooks/screening/useAiDecisions';
import {t} from '@/lib/copy';
import {acceptanceLines, earlierLines} from '@/lib/screening/aiDecides';
import {checkErrorMessage, whyNotText} from '@/lib/screening/aiOnly';
import {whoDecides} from '@/lib/screening/home';
import type {ScreeningAiAcceptance, ScreeningAiCheckRead} from '@/services/screeningAiService';
import type {ScreeningConfigRead} from '@/services/screeningService';

interface AcceptAiOnlyProps {
  projectId: string;
  config: ScreeningConfigRead;
  check: ScreeningAiCheckRead;
  checkId: string;
  acceptance: ScreeningAiAcceptance;
  /** It is sent. */
  onAccept: () => void;
}

export function AcceptAiOnly({projectId, config, check, checkId, acceptance, onAccept}: AcceptAiOnlyProps) {
  const sureId = useId();
  const sureRef = useRef<HTMLButtonElement>(null);
  const accept = useAcceptAiCheck(projectId);
  const expected = {
    dropped: check.result?.dropped ?? 0,
    exclude: acceptance.exclude ?? 0,
    include: acceptance.include ?? 0,
    person: acceptance.person ?? 0,
    affected: acceptance.affected ?? 0,
  };
  const figures = JSON.stringify(expected);
  /** The figures under which the person ticked it. */
  const [sureOf, setSureOf] = useState<string | null>(null);
  const isSure = sureOf === figures;

  if (!acceptance.can_accept) {
    return (
      <Block>
        <p>{acceptance.why_not && whyNotText(acceptance.why_not)}</p>
      </Block>
    );
  }
  const earlier = earlierLines(check);
  const press = () => {
    if (!isSure) {
      sureRef.current?.focus();
      return;
    }
    onAccept();
    accept.mutate({checkId, expected});
  };
  return (
    <>
      {earlier.length > 0 && (
        <section aria-label={t('screeningAiOnly', 'earlier')} className="flex flex-col gap-2 border-t border-border/40 pt-3 text-[13px]">
          <h3 className="font-semibold">{t('screeningAiOnly', 'earlier')}</h3>
          <ul className="flex flex-col gap-2 text-muted-foreground">
            {earlier.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </section>
      )}
      <Block>
        {acceptanceLines(acceptance, whoDecides(config).title_abstract).map((line, at) => (
          <p key={line} className={at === 0 ? 'text-sm font-medium' : undefined}>
            {line}
          </p>
        ))}
        <p className="text-muted-foreground">{t('screeningAiOnly', 'toMethods')}</p>
        <div className="flex items-start gap-2 [@media(pointer:coarse)]:min-h-11">
          <Checkbox
            ref={sureRef}
            id={sureId}
            checked={isSure}
            onCheckedChange={(next) => setSureOf(next === true ? figures : null)}
            className="mt-0.5"
          />
          <label htmlFor={sureId} className="min-w-0">
            {t('screeningAiOnly', 'sure')}
          </label>
        </div>
        <Button type="button" size="sm" aria-disabled={!isSure || accept.isBusy} onClick={press}>
          {t('screeningAiOnly', 'accept')}
        </Button>
        {accept.isError && (
          <p role="alert" className="text-destructive">
            {checkErrorMessage(accept.error)}
          </p>
        )}
      </Block>
    </>
  );
}

function Block({children}: {children: ReactNode}) {
  return (
    <section
      aria-label={t('screeningAiOnly', 'title')}
      className="flex flex-col items-start gap-3 border-t border-border/40 pt-3 text-[13px]"
    >
      <h3 className="font-semibold">{t('screeningAiOnly', 'title')}</h3>
      {children}
    </section>
  );
}
