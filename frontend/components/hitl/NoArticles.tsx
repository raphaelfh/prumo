import {FileText} from 'lucide-react';
import {useNavigate} from 'react-router';

import {EmptyListState} from '@/components/shared/list';
import {t} from '@/lib/copy';

/** The project holds no article in this scope; the way on is the Articles list. */
export function NoArticles({projectId}: {projectId: string}) {
  const navigate = useNavigate();
  return (
    <EmptyListState
      icon={FileText}
      title={t('hitl', 'noArticlesTitle')}
      description={t('hitl', 'noArticlesDesc')}
      actionLabel={t('hitl', 'noArticlesAction')}
      onAction={() => navigate(`/projects/${projectId}?tab=articles`)}
    />
  );
}
