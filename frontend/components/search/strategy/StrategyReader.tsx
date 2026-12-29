/** No strategy yet, for who only reads: what the protocol says of it. */
import type {ReactNode} from 'react';

import {PartRow, ProtocolText, StartBlock, StartSkeleton, type QuestionPart} from '@/components/search/strategy/StartParts';
import {t} from '@/lib/copy';
import {assignHues, NO_HUES} from '@/lib/search/conceptHues';

interface StrategyReaderProps {
  protocolText: string;
  /** It is still being read. */
  reading: boolean;
  parts: QuestionPart[];
  notice: ReactNode;
}

export function StrategyReader({protocolText, reading, parts, notice}: StrategyReaderProps) {
  const hues = assignHues(NO_HUES, 0, parts.map(({element}) => ({id: element, element})));
  return (
    <div className="grid gap-5">
      <div>
        <h2 className="text-lg font-semibold text-foreground">{t('strategy', 'readerTitle')}</h2>
        <p className="text-muted-foreground">{t('strategy', 'readerBody')}</p>
        {notice}
      </div>
      {reading && <StartSkeleton />}
      {protocolText.trim() !== '' && (
        <StartBlock title={t('strategy', 'readerText')}>
          <ProtocolText text={protocolText} />
        </StartBlock>
      )}
      {parts.length > 0 && (
        <StartBlock title={t('strategy', 'readerParts')}>
          <div>
            {parts.map((part, index) => (
              <PartRow key={part.element} part={part} number={index + 1} hue={hues.of.get(part.element) ?? null} />
            ))}
          </div>
        </StartBlock>
      )}
    </div>
  );
}
