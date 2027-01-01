/**
 * Why a run of the AI did not start, with the way on. Mounted once, above every route: the
 * full-screen run pages have no AppShell.
 */
import {useEffect, useState} from 'react';
import {useLocation} from 'react-router';

import {EngineProblem} from '@/components/ai/EngineProblem';
import {AppDialog} from '@/components/patterns/AppDialog';
import {Button} from '@/components/ui/button';
import {useLlmEngine} from '@/hooks/extraction/useLlmEngine';
import {engineProblemOf} from '@/lib/ai/engineProblem';
import {t} from '@/lib/copy';
import {closeEngineProblem, useEngineProblemStore} from '@/stores/engineProblem';

export function EngineProblemDialog() {
  const asked = useEngineProblemStore((state) => state.asked);
  // The last words stay while the dialog closes.
  const [shown, setShown] = useState(asked);
  if (asked !== null && asked !== shown) setShown(asked);
  const engine = useLlmEngine(asked?.projectId);
  const problem = engineProblemOf(engine.data, shown?.problem);
  // Whoever goes to add a key has left the question behind.
  const {pathname, search} = useLocation();
  useEffect(() => closeEngineProblem, [pathname, search]);

  return (
    <AppDialog
      open={asked !== null}
      onOpenChange={(open) => !open && closeEngineProblem()}
      title={t('aiKey', 'dialogTitle')}
      showFooter={false}
    >
      {shown && problem && (
        <EngineProblem problem={problem} projectId={shown.projectId} variant="default" onChanged={closeEngineProblem}>
          <Button variant="ghost" size="sm" onClick={closeEngineProblem}>
            {t('aiKey', 'goOn')}
          </Button>
        </EngineProblem>
      )}
    </AppDialog>
  );
}
