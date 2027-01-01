/**
 * What waits for somebody else: the answers of a second person, and the possible duplicates.
 *
 * A second answer counts only once it cannot be undone any more, and until then nothing may tell that it was given.
 * So nobody is said to have any left: what is said is true before that answer and after it.
 */
import {Button} from '@/components/ui/button';
import {useProjectMembers} from '@/hooks/hitl/useProjectMembers';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import {count} from '@/lib/screening/aiView';

const CAN_SCREEN: ReadonlySet<string> = new Set(['manager', 'reviewer', 'consensus']);

/** The one other member who can screen, when there is exactly one. */
function useColleague(projectId: string, userId: string, asked: boolean): string | null {
  const {data} = useProjectMembers(asked ? projectId : null);
  const screeners = data?.filter(({role}) => CAN_SCREEN.has(role)) ?? [];
  if (screeners.length !== 2 || !screeners.some((member) => member.user_id === userId)) return null;
  return screeners.find((member) => member.user_id !== userId)?.user_full_name || null;
}

interface SecondAnswersProps {
  projectId: string;
  userId: string;
  /** I answered them, and no second answer counts yet. */
  waiting: number;
}

export function SecondAnswers({projectId, userId, waiting}: SecondAnswersProps) {
  const colleague = useColleague(projectId, userId, waiting > 0);
  if (waiting === 0) return null;
  const name = colleague ?? t('screeningHome', 'waitingSecondPerson');
  return (
    <p>
      {fill(t('screeningHome', waiting === 1 ? 'waitingOne' : 'waitingMany'), {name, n: count(waiting)})}{' '}
      {t('screeningHome', 'waitingWhy')}
    </p>
  );
}

interface HeldCopiesProps {
  held: number;
  canManage: boolean;
  /** Left out where the main button goes there. */
  onCompare?: () => void;
}

/** The records kept out of my queue as possible duplicates, and who compares them; nothing at zero. */
export function HeldCopies({held, canManage, onCompare}: HeldCopiesProps) {
  if (held === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <p>
        {held === 1 ? t('screeningHome', 'heldOne') : fill(t('screeningHome', 'heldMany'), {n: count(held)})}
        {!canManage && ` ${t('screeningHome', 'managerCompares')}`}
      </p>
      {onCompare && (
        <Button type="button" variant="outline" size="xs" onClick={onCompare}>
          {t('screeningHome', 'openDuplicates')}
        </Button>
      )}
    </div>
  );
}
