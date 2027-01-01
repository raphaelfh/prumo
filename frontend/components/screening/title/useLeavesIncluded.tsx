/**
 * Asks once before an included article that has answers in data extraction or quality assessment stops being included:
 * by Undo, or by another answer. Those answers stay, but nothing counts them any more. Without such answers, and for
 * an answer that keeps it included, `ask` does what was asked at once and is true.
 */
import {useState, type ReactNode} from 'react';

import {ConfirmAction} from '@/components/patterns/ConfirmAction';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {recordName} from '@/lib/screening/recordMeta';
import type {ScreeningRecordRow} from '@/services/screeningService';

import {decisionLabel} from '../ScreeningParts';
import type {Answer} from './AnswerMark';

interface Asked {
  name: string;
  label: string;
  run: () => void;
}

export function useLeavesIncluded(): {
  ask: (row: ScreeningRecordRow | undefined, by: Answer | 'undo', run: () => void) => boolean;
  question: ReactNode;
} {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [isOpen, setOpen] = useState(false);
  return {
    ask: (row, by, run) => {
      if (!row?.form_answers || by === 'include') {
        run();
        return true;
      }
      setAsked({
        name: recordName(row.first_author, row.publication_year, row.title),
        label: by === 'undo' ? t('screeningRead', 'undo') : decisionLabel(by),
        run,
      });
      setOpen(true);
      return false;
    },
    // Kept as it closes, so that its words do not change meanwhile.
    question: asked && (
      <ConfirmAction
        open={isOpen}
        onOpenChange={setOpen}
        title={fill(t('screeningRead', 'leavesTitle'), {record: asked.name})}
        about={t('screeningRead', 'leavesAbout')}
        confirmLabel={asked.label}
        confirmVariant="default"
        onConfirm={asked.run}
      />
    ),
  };
}
