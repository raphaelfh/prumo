/**
 * The AI's suggestion for one record, shown only when the server returns one
 * (a manager switched suggestions on and this caller may see it). It is advice
 * only: nothing here is a control, records a decision or pre-fills the form
 * (the AI never decides). A criterion's quote that could not be matched in the
 * title or abstract is marked "Verify manually".
 */
import {useId} from 'react';

import {Badge} from '@/components/ui/badge';
import {t} from '@/lib/copy';
import type {screeningAi} from '@/lib/copy/screeningAi';
import {groupCriteria, type AiBucket} from '@/lib/screening/aiBuckets';
import type {ScreeningAiSuggestionRead} from '@/services/screeningService';

type AiCopyKey = keyof typeof screeningAi;

const BUCKET_KEY = {
  'inclusion:met': 'bucketInclusionMet',
  'inclusion:not_met': 'bucketInclusionNotMet',
  'inclusion:unclear': 'bucketInclusionUnclear',
  'exclusion:met': 'bucketExclusionMet',
  'exclusion:not_met': 'bucketExclusionNotMet',
  'exclusion:unclear': 'bucketExclusionUnclear',
} as const satisfies Record<`${AiBucket['kind']}:${AiBucket['verdict']}`, AiCopyKey>;

const SUGGESTION_KEY = {
  include: 'suggestsInclude',
  exclude: 'suggestsExclude',
  maybe: 'suggestsMaybe',
} as const satisfies Record<ScreeningAiSuggestionRead['suggestion'], AiCopyKey>;

function Bucket({bucket}: {bucket: AiBucket}) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1">
      <h4 id={headingId} className="text-xs font-medium text-muted-foreground">
        {t('screeningAi', BUCKET_KEY[`${bucket.kind}:${bucket.verdict}`])}
      </h4>
      {bucket.criteria.length === 0 ? (
        <p className="text-xs text-muted-foreground">{t('screeningAi', 'bucketNone')}</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {bucket.criteria.map((criterion) => (
            <li key={criterion.n} className="text-[13px] text-foreground">
              <span>{`${criterion.n}. `}</span>
              <span>{criterion.text}</span>
              {criterion.quote && (
                <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <blockquote className="border-l-2 border-border pl-2 text-xs text-muted-foreground">
                    {criterion.quote}
                  </blockquote>
                  {!criterion.quote_verified && (
                    <Badge variant="outline" className="font-normal">
                      {t('screeningAi', 'verifyManually')}
                    </Badge>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AiSuggestionPanel({suggestion}: {suggestion: ScreeningAiSuggestionRead}) {
  const headingId = useId();
  const pct = String(Math.round(suggestion.confidence * 100));
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col gap-2 rounded-md border border-border/60 bg-muted/30 p-3"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 id={headingId} className="text-xs font-medium text-muted-foreground">
          {t('screeningAi', 'panelTitle')}
        </h3>
        <Badge variant="outline">{t('screeningAi', SUGGESTION_KEY[suggestion.suggestion])}</Badge>
        <span className="text-xs text-muted-foreground">
          {t('screeningAi', 'confidence').replace('{{pct}}', pct)}
        </span>
      </div>
      <p className="text-[13px] text-foreground">{suggestion.reason}</p>
      <p className="text-xs text-muted-foreground">{t('screeningAi', 'panelNote')}</p>
      <div className="flex flex-col gap-3 border-t border-border/40 pt-2">
        {groupCriteria(suggestion.criteria).map((bucket) => (
          <Bucket key={`${bucket.kind}:${bucket.verdict}`} bucket={bucket} />
        ))}
      </div>
    </section>
  );
}
