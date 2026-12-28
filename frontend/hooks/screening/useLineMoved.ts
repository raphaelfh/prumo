/**
 * That the suggested line moved since this browser last showed it: said by the first place that shows the
 * line, and there only until the place closes. Nothing for a line set by hand, or on a first visit.
 */
import {useEffect, useState} from 'react';

import {useAuth} from '@/contexts/AuthContext';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {lastSuggestedLine, rememberSuggestedLine} from '@/lib/screening/aiLine';
import type {ScreeningAiLineRead} from '@/services/screeningAiService';

/** `line`: undefined until it is read, null where there is none to speak of. */
export function useLineMoved(
  projectId: string,
  line: ScreeningAiLineRead | null | undefined,
  isShown: boolean,
): string | null {
  const userId = useAuth().user?.id ?? '';
  const isKnown = isShown && Boolean(line);
  const suggested = line?.suggested ?? null;
  /** The line as this browser had it when the place opened. */
  const [before, setBefore] = useState<{line: number | null} | null>(null);
  if (isKnown && before === null) setBefore({line: lastSuggestedLine(userId, projectId)});
  if (!isShown && before !== null) setBefore(null);
  useEffect(() => {
    if (isKnown) rememberSuggestedLine(userId, projectId, suggested);
  }, [isKnown, userId, projectId, suggested]);

  const from = before?.line ?? null;
  if (!isKnown || line?.by_hand || from === null || suggested === null || from === suggested) return null;
  return fill(t('screeningAi', 'lineMoved'), {from, to: suggested});
}
