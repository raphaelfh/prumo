/**
 * Extraction before the project has a form, on every tab, for a manager: make
 * one, or start from one that is ready. For a review of prediction models the
 * ready one leads, because CHARMS is made for it; for any other review making one
 * leads, and a line says that the ready ones are not made for it.
 */

import type {ReactNode} from 'react';
import {Import, PlusCircle} from 'lucide-react';

import {ListSkeleton} from '@/components/hitl/ListSkeleton';
import {Button} from '@/components/ui/button';
import {useReviewType} from '@/hooks/protocol/useReviewType';
import {t} from '@/lib/copy';

interface ConfigureTemplateCardsProps {
  projectId: string;
  onCreateTemplate: () => void;
  onImportTemplate: () => void;
}

export function ConfigureTemplateCards({projectId, onCreateTemplate, onImportTemplate}: ConfigureTemplateCardsProps) {
  const reviewType = useReviewType(projectId);
  if (reviewType === undefined) return <ListSkeleton />;
  const prediction = reviewType === 'predictive_model';

  const create = (
    <Choice
      key="create"
      icon={<PlusCircle aria-hidden="true" />}
      title={t('extraction', 'formCreateTitle')}
      description={t('extraction', 'formCreateBody')}
      actionLabel={t('extraction', 'formCreateAction')}
      first={!prediction}
      testId="extraction-open-create"
      onAction={onCreateTemplate}
    />
  );
  const ready = (
    <Choice
      key="ready"
      icon={<Import aria-hidden="true" />}
      title={t('extraction', 'formReadyTitle')}
      description={t('extraction', prediction ? 'formReadyBodyPrediction' : 'formReadyBody')}
      actionLabel={t('extraction', 'formReadyAction')}
      first={prediction}
      testId="extraction-open-import"
      onAction={onImportTemplate}
    />
  );
  return (
    <section className="mx-auto w-full max-w-2xl space-y-4 py-6">
      <div className="space-y-1">
        <h2 className="text-base font-medium">{t('extraction', 'formSetupTitle')}</h2>
        <p className="text-[13px] text-muted-foreground">{t('extraction', 'formSetupBody')}</p>
        {reviewType !== null && !prediction && <p className="text-[13px] text-foreground">{t('extraction', 'formNoneFits')}</p>}
      </div>
      <ul className="divide-y divide-border/40 rounded-md border border-border/40">
        {prediction ? [ready, create] : [create, ready]}
      </ul>
    </section>
  );
}

function Choice({icon, title, description, actionLabel, first, testId, onAction}: {
  icon: ReactNode;
  title: string;
  description: string;
  actionLabel: string;
  first: boolean;
  testId: string;
  onAction: () => void;
}) {
  return (
    <li className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:justify-between">
      <div className="min-w-0 space-y-1">
        <h3 className="text-[13px] font-medium">{title}</h3>
        <p className="text-[13px] text-muted-foreground">{description}</p>
      </div>
      <Button
        variant={first ? 'default' : 'outline'}
        className="w-full shrink-0 sm:w-auto"
        data-testid={testId}
        onClick={onAction}
      >
        {icon}
        {actionLabel}
      </Button>
    </li>
  );
}
