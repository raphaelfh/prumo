import { KbdBadge } from '@/components/ui/kbd-badge';
import { Dialog, DialogBody, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useIsCoarsePointer } from '@/hooks/use-mobile';
import { t } from '@/lib/copy';
import { RUN_SHORTCUTS } from '@/lib/runs/shortcuts';
import { useRunHeader } from './RunHeaderContext';

const GLOSSARY: ('glossaryExtract' | 'glossaryAssessment' | 'glossaryConsensus' | 'glossaryFinalize' | 'glossaryBlind' | 'glossaryDiffer')[] = [
  'glossaryExtract',
  'glossaryConsensus',
  'glossaryFinalize',
  'glossaryBlind',
  'glossaryDiffer',
];

/**
 * The help body = keyboard shortcuts, left out on touch, + workflow glossary.
 */
function HelpContent() {
  // Kind-aware glossary: QA runs call the extract stage "Assessment" (the
  // chip does the same), so the Help text never contradicts the header.
  const { kind } = useRunHeader();
  const touch = useIsCoarsePointer();
  const glossaryKeys = GLOSSARY.map((k) =>
    k === 'glossaryExtract' && kind === 'qa' ? ('glossaryAssessment' as const) : k,
  );
  return (
    <>
      {!touch && (
        <>
          <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t('runs', 'shortcutsHeading')}</p>
          <ul className="mb-3 space-y-1">
            {RUN_SHORTCUTS.map((s) => (
              <li key={s.id} className="flex items-center justify-between gap-3">
                <span className="text-muted-foreground">{t('runs', s.copyKey)}</span>
                <KbdBadge keys={[s.combo]} />
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="mb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{t('runs', 'glossaryHeading')}</p>
      <ul className="space-y-1 text-muted-foreground">
        {glossaryKeys.map((g) => (
          <li key={g}>{t('runs', g)}</li>
        ))}
      </ul>
    </>
  );
}

/**
 * Help and shortcuts, opened from "More options". A controlled Dialog: a
 * Popover cannot anchor to a menu item, which unmounts with its menu.
 */
export function HelpDialog({
  open,
  onOpenChange,
  onCloseAutoFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus: (event: Event) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>{t('runs', 'helpTitle')}</DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-2 text-[13px]">
          <HelpContent />
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
