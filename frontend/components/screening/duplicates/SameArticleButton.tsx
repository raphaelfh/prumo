/**
 * "These are the same article", over a list whose rows are selected: it opens the comparison of those articles, with
 * the way back to the list. Nothing is stored before the answer there. Of too few or too many it says how many it takes.
 */
import {CopyCheck} from 'lucide-react';
import {toast} from 'sonner';

import {GuardedLink} from '@/components/layout/GuardedLink';
import {Button} from '@/components/ui/button';
import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip';
import {useReturnState} from '@/hooks/useWayBack';
import {t} from '@/lib/copy';
import {compareSearch} from '@/lib/screening/place';

/** What the server compares at once. */
const FEWEST = 2;
const MOST = 5;

export function SameArticleButton({articleIds, size}: {articleIds: string[]; size: 'sm' | 'xs'}) {
  const state = useReturnState();
  const content = (
    <>
      <CopyCheck strokeWidth={1.5} aria-hidden="true" />
      {t('duplicates', 'sameArticleSelected')}
    </>
  );
  if (articleIds.length >= FEWEST && articleIds.length <= MOST) {
    return (
      <Button asChild variant="ghost" size={size}>
        <GuardedLink to={{search: compareSearch(articleIds)}} state={state}>
          {content}
        </GuardedLink>
      </Button>
    );
  }
  const why = t('duplicates', 'selectTwoToFive');
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {/* No hover on a touch screen: a press says it too. */}
        <Button type="button" variant="ghost" size={size} aria-disabled onClick={() => toast.info(why)}>
          {content}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{why}</TooltipContent>
    </Tooltip>
  );
}
