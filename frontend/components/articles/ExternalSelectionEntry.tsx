/**
 * ExternalSelectionEntry: the Articles toolbar's way into the external
 * selection. It owns the read: a skeleton while loading (no layout shift), a
 * retry when the read fails, and nothing when no report was selected outside
 * prumo. Otherwise a button with the count opens the sheet.
 */

import {RefreshCw} from 'lucide-react';
import {useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {Skeleton} from '@/components/ui/skeleton';
import {useExternalSelectionList} from '@/hooks/screening/useExternalSelection';
import {t} from '@/lib/copy';

import {ExternalSelectionSheet} from './ExternalSelectionSheet';

interface ExternalSelectionEntryProps {
  projectId: string;
  isManager: boolean;
}

export function ExternalSelectionEntry({projectId, isManager}: ExternalSelectionEntryProps) {
  const list = useExternalSelectionList(projectId);
  const [open, setOpen] = useState(false);

  if (list.isPending) return <Skeleton data-testid="external-selection-skeleton" className="h-6 w-28" />;
  if (!list.data) {
    return (
      <IconButton
        label={t('external', 'entryRetry')}
        side="bottom"
        onClick={() => void list.refetch()}
        icon={<RefreshCw className="h-4 w-4" strokeWidth={1.5} />}
      />
    );
  }
  // Removing the last selection empties the sheet in place; it closes with the user's own action.
  if (list.data.count === 0 && !open) return null;

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {t('external', 'entryLabel').replace('{{n}}', String(list.data.count))}
      </Button>
      <ExternalSelectionSheet
        projectId={projectId}
        isManager={isManager}
        data={list.data}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}
