/**
 * What the home says when nothing is left to answer. It only words the numbers; the home draws
 * the one button under it. The colleague is named only when two members can screen.
 */
import {useProjectMembers} from '@/hooks/hitl/useProjectMembers';
import {t} from '@/lib/copy';
import type {HomeNumbers} from '@/lib/screening/home';
import {OpenIncludedReportsLink} from '../ScreeningToolbarActions';

const COUNT = new Intl.NumberFormat('en-US');
const CAN_SCREEN: ReadonlySet<string> = new Set(['manager', 'reviewer', 'consensus']);

/** The one other member who can screen, when there is exactly one. */
function useColleague(projectId: string, userId: string, asked: boolean): string | null {
  const {data} = useProjectMembers(asked ? projectId : null);
  const screeners = data?.filter(({role}) => CAN_SCREEN.has(role)) ?? [];
  if (screeners.length !== 2 || !screeners.some((member) => member.user_id === userId)) return null;
  return screeners.find((member) => member.user_id !== userId)?.user_full_name || null;
}

interface NothingLeftProps {
  projectId: string;
  userId: string;
  numbers: HomeNumbers;
  toResolve: number;
  forFullText: number;
  canManage: boolean;
}

export function NothingLeft({projectId, userId, numbers, toResolve, forFullText, canManage}: NothingLeftProps) {
  const {answered, waiting} = numbers;
  const held = numbers.held.length;
  const name = useColleague(projectId, userId, waiting > 0);

  let waits: string | null = null;
  if (waiting > 0) {
    if (name) {
      waits = t('screeningHome', 'colleagueLeft')
        .replace('{{name}}', () => name)
        .replace('{{n}}', COUNT.format(waiting));
    } else {
      waits =
        waiting === 1
          ? t('screeningHome', 'waitingOne')
          : t('screeningHome', 'waitingMany').replace('{{n}}', COUNT.format(waiting));
    }
  }
  // Possible duplicates that wait are still mine to answer: nothing says done while there are any.
  const done = held === 0 ? `${t('screeningHome', 'youAreDone')} ` : '';
  const headline = waits
    ? `${done}${waits}`
    : t('screeningHome', 'screened').replace('{{n}}', COUNT.format(answered));

  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-2xl font-semibold text-foreground">{headline}</h1>
      <div className="flex flex-col text-sm text-muted-foreground">
        {toResolve > 0 && <p>{t('screeningHome', 'toResolve').replace('{{n}}', COUNT.format(toResolve))}</p>}
        {forFullText > 0 && <p>{t('screeningHome', 'forFullText').replace('{{n}}', COUNT.format(forFullText))}</p>}
        {held > 0 && (
          <p>
            {held === 1
              ? t('screeningHome', 'heldOne')
              : t('screeningHome', 'heldMany').replace('{{n}}', COUNT.format(held))}
          </p>
        )}
        {held > 0 && !canManage && <p>{t('screeningHome', 'managerCompares')}</p>}
      </div>
      <div className="mt-1 empty:hidden">
        <OpenIncludedReportsLink projectId={projectId} />
      </div>
    </div>
  );
}
