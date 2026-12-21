/**
 * The suspected overlaps of a report: another report that may share a dataset with it, why,
 * and where the decision stands. Every member reads; a manager flags and decides. A flag
 * merges nothing and changes no count.
 */
import {useState} from 'react';

import {FlagOverlapDialog} from '@/components/articles/FlagOverlapDialog';
import {Badge} from '@/components/ui/badge';
import {Button} from '@/components/ui/button';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {useSetFlagStatus} from '@/hooks/screening/useStudies';
import {t} from '@/lib/copy';
import {flagsOfArticle} from '@/lib/studies';
import type {OverlapFlagRead} from '@/services/studiesService';

type Status = OverlapFlagRead['status'];

const STATUSES: ReadonlyArray<{value: Status; key: 'statusOpen' | 'statusDismissed' | 'statusConfirmed'}> = [
  {value: 'open', key: 'statusOpen'},
  {value: 'dismissed', key: 'statusDismissed'},
  {value: 'confirmed', key: 'statusConfirmed'},
];

const statusKey = (status: Status) => STATUSES.find((entry) => entry.value === status)!.key;

interface Props {
  projectId: string;
  articleId: string;
  flags: OverlapFlagRead[];
  isManager: boolean;
}

export function OverlapFlagsSection({projectId, articleId, flags, isManager}: Props) {
  const setStatus = useSetFlagStatus(projectId);
  const [flagging, setFlagging] = useState(false);
  const mine = flagsOfArticle(flags, articleId);
  const flaggedIds = new Set(mine.map((flag) => (flag.article_a === articleId ? flag.article_b : flag.article_a)));

  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-xs font-medium text-muted-foreground">{t('studies', 'flagsHeading')}</h3>
      <p className="text-xs text-muted-foreground">{t('studies', 'flagsNote')}</p>
      {mine.length === 0 ? (
        <p className="text-[13px] text-muted-foreground">{t('studies', 'flagsEmpty')}</p>
      ) : (
        <ul aria-label={t('studies', 'flagsHeading')} className="flex flex-col gap-2">
          {mine.map((flag) => {
            const other = flag.article_a === articleId ? flag.title_b : flag.title_a;
            const title = other || t('studies', 'untitled');
            return (
              <li key={flag.id} className="flex flex-col gap-1 rounded-md border border-border/50 p-3">
                <div className="flex items-start justify-between gap-2">
                  <span className="text-[13px] font-medium text-foreground">{title}</span>
                  {isManager ? (
                    <Select
                      value={flag.status}
                      disabled={setStatus.isPending}
                      onValueChange={(next) => setStatus.mutate({flagId: flag.id, status: next as Status})}
                    >
                      <SelectTrigger
                        className="w-32 shrink-0"
                        aria-label={t('studies', 'flagStatusLabel').replace('{{title}}', title)}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {STATUSES.map((entry) => (
                          <SelectItem key={entry.value} value={entry.value}>
                            {t('studies', entry.key)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <Badge variant={flag.status === 'confirmed' ? 'default' : 'secondary'}>
                      {t('studies', statusKey(flag.status))}
                    </Badge>
                  )}
                </div>
                <p className="text-[13px] text-foreground">{flag.reason}</p>
              </li>
            );
          })}
        </ul>
      )}
      {setStatus.isError && (
        <p role="alert" className="text-[13px] text-destructive">
          {t('studies', 'errorFlagStatus')}
        </p>
      )}
      {isManager && (
        <Button type="button" variant="outline" className="self-start" onClick={() => setFlagging(true)}>
          {t('studies', 'flagAction')}
        </Button>
      )}
      {flagging && (
        <FlagOverlapDialog
          projectId={projectId}
          articleId={articleId}
          flaggedIds={flaggedIds}
          onOpenChange={setFlagging}
        />
      )}
    </section>
  );
}
