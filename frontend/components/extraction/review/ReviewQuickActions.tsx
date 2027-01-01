import {Focus, Minimize, ChevronLeft, ChevronRight, RotateCcw, Undo2, Redo2, ListTree} from 'lucide-react';
import {IconButton} from '@/components/patterns/IconButton';
import {Button} from '@/components/ui/button';
import {useKeyboardShortcuts} from '@/hooks/useKeyboardShortcuts';
import {sameReviewCoordinate, type ReviewQuestion} from '@/hooks/extraction/useReviewNavigation';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {AISuggestion} from '@/types/ai-extraction';
import type {ReviewWorkspace} from './ExtractionReviewTable';
import {AIFoundNothingStep} from '../ai/AIFoundNothingStep';
import {coordKey} from '@/lib/runs/coord';

const needsLook = (row: ReviewQuestion) => row.needsLook;

export function ReviewQuickActions({review, rows, suggestions, guideOpen, onToggleGuide}: {review: ReviewWorkspace; rows: ReviewQuestion[]; suggestions: Record<string, AISuggestion>; guideOpen: boolean; onToggleGuide: () => void}) {
  const {navigation: nav, decisions} = review;
  const current = nav.current;
  const active = current && sameReviewCoordinate(review.activeProposal, current) && sameReviewCoordinate(nav.open, current) ? review.activeProposal?.proposal : undefined;
  const proposal = active ?? (current ? suggestions[coordKey(current.instanceId, current.fieldId)] : undefined);
  const blocked = decisions.saving || decisions.conflicted;
  const undo = () => {if (decisions.canUndo && !blocked) void decisions.undoLatestLocalDecision();};
  const redo = () => {if (decisions.canRedo && !blocked) void decisions.redoLatestLocalDecision();};
  const accept = () => {if (current && proposal && !blocked) void decisions.acceptProposal({...current, id: proposal.id, value: proposal.value, allowsNoInformation: current.allowsNoInformation});};
  useKeyboardShortcuts({enabled: true, bindings: [
    {type: 'chord', key: 'a', handler: accept},
    {type: 'chord', key: 'f', handler: nav.toggleFocus},
    {type: 'chord', key: 'ArrowLeft', shift: true, handler: nav.previous},
    {type: 'chord', key: 'ArrowRight', shift: true, handler: () => nav.next()},
    // Off inside a field, where ⌘Z must stay the editor's own text undo.
    {type: 'chord', key: 'z', mod: true, allowInInputs: false, handler: undo},
    {type: 'chord', key: 'z', mod: true, shift: true, allowInInputs: false, handler: redo},
  ]});
  const hintFor = (entry: {instanceId: string; fieldId: string} | null, targetKey: 'reviewUndoTarget' | 'reviewRedoTarget', emptyKey: 'reviewNoUndoDecision' | 'reviewNoRedoDecision') => {
    if (decisions.saving) return t('extraction', 'reviewSavingDecision');
    if (!entry) return t('extraction', emptyKey);
    const target = rows.find(row => sameReviewCoordinate(row, entry));
    return t('extraction', targetKey).replace('{{question}}', target?.label ?? `${entry.instanceId} / ${entry.fieldId}`);
  };
  return <div className="@container/review sticky top-0 z-20 bg-background pb-1">
    <div role="toolbar" aria-label={t('extraction', 'reviewTitle')} className="flex min-w-0 flex-wrap items-center gap-0.5 [@media(pointer:coarse)]:gap-2 py-1">
      <IconButton label={t('runs', guideOpen ? 'sectionNavHide' : 'sectionNavShow')} icon={<ListTree strokeWidth={1.5}/>} onClick={onToggleGuide} aria-expanded={guideOpen} className={cn(guideOpen && 'text-foreground')}/>
      <span className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground">{current?.label ?? t('extraction', 'reviewQuestionCount').replace('{{count}}', String(rows.length))}</span>
      <AIFoundNothingStep count={rows.filter(needsLook).length} onStep={() => nav.next(needsLook)}/>
      <IconButton label={t('extraction', nav.focused ? 'reviewLeaveFocus' : 'reviewFocusQuestion')} icon={nav.focused ? <Minimize/> : <Focus/>} shortcut={['F']} onClick={nav.toggleFocus} disabled={!current} aria-pressed={nav.focused} className={cn(nav.focused && 'text-foreground')}/>
      <IconButton label={t('extraction', 'reviewPreviousQuestion')} hint={!nav.canPrevious ? t('extraction', 'reviewNoPreviousQuestion') : undefined} icon={<ChevronLeft/>} shortcut={['shift', '←']} onClick={nav.previous} disabled={!nav.canPrevious}/>
      <IconButton label={t('extraction', 'reviewNextPendingQuestion')} hint={!nav.canNext ? t('extraction', 'reviewNoPendingQuestion') : undefined} icon={<ChevronRight/>} shortcut={['shift', '→']} onClick={() => nav.next()} disabled={!nav.canNext}/>
      <IconButton label={t('extraction', 'reviewResetWidths')} icon={<RotateCcw/>} onClick={review.columns.resetWidths} className="hidden @[600px]/review:inline-flex"/>
      <IconButton label={t('extraction', 'reviewUndoDecision')} hint={hintFor(decisions.undoTarget, 'reviewUndoTarget', 'reviewNoUndoDecision')} icon={<Undo2/>} shortcut={['mod', 'Z']} onClick={undo} disabled={!decisions.canUndo || blocked}/>
      <IconButton label={t('extraction', 'reviewRedoDecision')} hint={hintFor(decisions.redoTarget, 'reviewRedoTarget', 'reviewNoRedoDecision')} icon={<Redo2/>} shortcut={['mod', 'shift', 'Z']} onClick={redo} disabled={!decisions.canRedo || blocked}/>
    </div>
    {decisions.error && <p role="alert" className="px-2 text-xs text-destructive">{decisions.error}</p>}
    {decisions.conflicted && <div className="px-2 text-xs text-muted-foreground"><p>{t('extraction', 'reviewConflictContext')}</p><Button size="xs" variant="ghost" disabled={decisions.saving} onClick={() => void decisions.resumeDraftAfterConflict()}>{t('extraction', 'reviewResumeDraft')}</Button></div>}
  </div>;
}
