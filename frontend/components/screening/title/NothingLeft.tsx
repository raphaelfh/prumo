/**
 * What the home says when nothing is left to answer. It only words the numbers; the home draws
 * the one button under it. The colleague is named only when two members can screen.
 */
import {useProjectMembers} from '@/hooks/hitl/useProjectMembers';
import {t} from '@/lib/copy';
import type {HomeCounts} from '@/lib/screening/home';
import type {ScreeningPhase} from '@/services/screeningService';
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

/** The records kept out of my queue as possible duplicates, and who compares them; nothing at zero. */
export function HeldCopies({count, canManage}: {count: number; canManage: boolean}) {
  if (count === 0) return null;
  return (
    <>
      <p>
        {count === 1 ? t('screeningHome', 'heldOne') : t('screeningHome', 'heldMany').replace('{{n}}', COUNT.format(count))}
      </p>
      {!canManage && <p>{t('screeningHome', 'managerCompares')}</p>}
    </>
  );
}

interface NothingLeftProps {
  projectId: string;
  userId: string;
  numbers: HomeCounts;
  phase: ScreeningPhase;
  toResolve: number;
  /** Waiting for me in the other phase. */
  otherLeft: number;
  /** Nothing at all waits for this person, as far as is read: only then does it say so. */
  done: boolean;
  canManage: boolean;
}

export function NothingLeft({projectId, userId, numbers, phase, toResolve, otherLeft, done, canManage}: NothingLeftProps) {
  const {answered, waiting} = numbers;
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
  const headline = waits
    ? `${done ? `${t('screeningHome', 'youAreDone')} ` : ''}${waits}`
    : t('screeningHome', 'screened').replace('{{n}}', COUNT.format(answered));

  return (
    <div className="flex flex-col gap-1">
      <h1 className="text-2xl font-semibold text-foreground">{headline}</h1>
      <div className="flex flex-col text-sm text-muted-foreground">
        {toResolve > 0 && <p>{t('screeningHome', 'toResolve').replace('{{n}}', COUNT.format(toResolve))}</p>}
        {otherLeft > 0 && (
          <p>
            {t('screeningHome', phase === 'full_text' ? 'forTitle' : 'forFullText').replace('{{n}}', COUNT.format(otherLeft))}
          </p>
        )}
        <HeldCopies count={numbers.held.length} canManage={canManage} />
      </div>
      <div className="mt-1 empty:hidden">
        <OpenIncludedReportsLink projectId={projectId} />
      </div>
    </div>
  );
}
