/**
 * One click for the end of a section: record "Not reported" for every question
 * still empty. It asks first and lists them. Each one is saved as its own
 * answer, by the same writer as the chip.
 */
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import {Button} from '@/components/ui/button';
import {usePublishedBefore} from '@/components/runs/PublishedBefore';
import {useRunEditability} from '@/components/runs/RunEditabilityContext';
import {t} from '@/lib/copy';
import {NOT_REPORTED, notReportedTargets, type SectionQuestion} from '@/lib/extraction/notReported';
import {coordKey} from '@/lib/runs/coord';
import type {AISuggestion} from '@/types/ai-extraction';

interface MarkNotReportedProps {
  sectionLabel: string;
  questions: SectionQuestion[];
  suggestions?: Record<string, AISuggestion>;
  onMark: (instanceId: string, fieldId: string, value: typeof NOT_REPORTED) => void;
  disabled?: boolean;
}

export function MarkNotReported({sectionLabel, questions, suggestions, onMark, disabled}: MarkNotReportedProps) {
  const {readOnly} = useRunEditability();
  const {targets, withAnswer, withPublished} = notReportedTargets(questions, suggestions, usePublishedBefore());
  // One empty question has its own chip.
  if (readOnly || targets.length < 2) return null;
  const count = String(targets.length);

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" size="sm" variant="ghost" disabled={disabled}>
          {t('extraction', 'markNotReported').replace('{{n}}', count)}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('extraction', 'markNotReportedTitle').replace('{{n}}', count)}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('extraction', 'markNotReportedDesc').replace('{{section}}', sectionLabel)}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogBody className="space-y-2 text-[13px]">
          <ul className="list-disc space-y-1 pl-4">
            {targets.map(({instanceId, fieldId, field}) => (
              <li key={coordKey(instanceId, fieldId)}>{field.label}</li>
            ))}
          </ul>
          {withAnswer > 0 && (
            <p className="text-muted-foreground">
              {t('extraction', 'markNotReportedLeftOut').replace('{{n}}', String(withAnswer))}
            </p>
          )}
          {withPublished > 0 && (
            <p className="text-muted-foreground">
              {t('extraction', 'markNotReportedPublished').replace('{{n}}', String(withPublished))}
            </p>
          )}
        </AlertDialogBody>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('common', 'cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={() => targets.forEach((q) => onMark(q.instanceId, q.fieldId, NOT_REPORTED))}>
            {t('extraction', 'markNotReportedConfirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
