/**
 * How far the articles of a scope are, for Extraction and for Quality: how
 * many are counted, published, in consensus and left, then the statuses
 * of the worklist. It counts the same rows by the same rule
 * (`useArticleStatuses`), and the first tile names the set it counts.
 */
import {ErrorState} from '@/components/patterns/ErrorState';
import {Card, CardContent, CardHeader, CardTitle} from '@/components/ui/card';
import {useArticleStatuses} from '@/hooks/hitl/useArticleStatuses';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import type {ReviewKind} from '@/lib/comparison/permissions';
import {t} from '@/lib/copy';
import {countStatuses, type ArticleStatus} from '@/lib/hitl/articleStatus';
import type {ListScope} from '@/lib/scope';
import {ArticleStatusLegend, statusLabel} from './ArticleStatusMark';
import {ListSkeleton} from './ListSkeleton';
import {NoArticles} from './NoArticles';

const COUNTED = {
  included: 'dashboardIncluded',
  all: 'dashboardAll',
  external: 'dashboardExternal',
} as const satisfies Record<ListScope, string>;

const BAR: Record<ArticleStatus, string> = {
  open: 'bg-muted-foreground/25',
  todo: 'bg-muted-foreground/25',
  in_progress: 'bg-info/45',
  finished: 'bg-info',
  ready: 'bg-warning/45',
  consensus: 'bg-warning',
  published: 'bg-success',
};

interface Props {
  kind: ReviewKind;
  projectId: string;
  templateId: string;
  templateSchema?: Record<string, unknown> | null;
  scope: ListScope;
}

function Tile({figure, label, detail}: {figure: number; label: string; detail?: string}) {
  return (
    <div className="bg-card px-4 py-3">
      <dt className="text-[12px] text-muted-foreground">{label}</dt>
      <dd>
        <span className="text-xl font-semibold tabular-nums">{figure}</span>
        {detail && <span className="block text-[12px] text-muted-foreground">{detail}</span>}
      </dd>
    </div>
  );
}

export function ArticleProgressDashboard({kind, projectId, templateId, templateSchema, scope}: Props) {
  const {role, loading} = useProjectMemberRole(projectId);
  const canAnswer = role !== 'viewer';
  const read = useArticleStatuses({kind, projectId, templateId, templateSchema, scope, canAnswer});
  if (loading || read.state === 'loading') return <ListSkeleton testId="dashboard-skeleton" />;
  if (read.state === 'signedOut') return <ErrorState message={t('extraction', 'progressUnavailable')} />;
  if (read.state === 'error') {
    return (
      <ErrorState
        message={t('hitl', read.failed === 'articles' ? 'articlesError' : 'progressError')}
        onRetry={read.retry}
      />
    );
  }
  const total = read.articles.length;
  if (total === 0) return <NoArticles projectId={projectId} />;

  const counts = countStatuses(read.articles.map((article) => read.standingOf(article.id).status));
  const share = Math.round((counts.published / total) * 100);
  return (
    <div className="space-y-4 pt-1">
      <Card className="overflow-hidden border-border/40 shadow-elev-popover">
        <CardContent className="p-0">
          {/* Hairlines are the container showing through 1px gaps: divide-* would
              paint a stray edge where the grid wraps to 2x2. */}
          <dl className="grid grid-cols-2 gap-px bg-border/40 sm:grid-cols-4">
            <Tile figure={total} label={t('hitl', COUNTED[scope])} />
            <Tile
              figure={counts.published}
              label={statusLabel('published')}
              detail={t('hitl', 'dashboardShare').replace('{{n}}', String(share))}
            />
            <Tile figure={counts.consensus} label={statusLabel('consensus')} />
            <Tile
              figure={total - counts.published - counts.consensus}
              label={canAnswer ? t('hitl', 'dashboardLeft') : statusLabel('open')}
              detail={t('hitl', 'dashboardLeftHint')}
            />
          </dl>
        </CardContent>
      </Card>

      <Card className="border-border/40 shadow-elev-popover">
        <CardHeader className="flex flex-row items-center gap-1 space-y-0 px-4 pb-2 pt-3">
          <CardTitle className="text-[13px] font-medium">{t('hitl', 'dashboardWhere')}</CardTitle>
          <ArticleStatusLegend statuses={read.statuses} />
        </CardHeader>
        <CardContent className="space-y-2.5 px-4 pb-4">
          {/* The list below says the same in words. */}
          <div className="flex h-2.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
            {read.statuses.map((status) => counts[status] > 0 && (
              <div key={status} className={BAR[status]} style={{width: `${(counts[status] / total) * 100}%`}} />
            ))}
          </div>
          <ul className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {read.statuses.map((status) => (
              <li key={status} className="flex items-center gap-1.5 text-[12px] text-muted-foreground">
                <span className={`size-2 rounded-full ${BAR[status]}`} aria-hidden="true" />
                <span>{statusLabel(status)}</span>
                <span className="font-medium tabular-nums text-foreground">{counts[status]}</span>
              </li>
            ))}
          </ul>
          {canAnswer && (
            <p className="text-[12px] text-muted-foreground">
              {t('hitl', read.statuses.includes('ready') ? 'dashboardReadyNote' : 'dashboardOwnNote')}
            </p>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
