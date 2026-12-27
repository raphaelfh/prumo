/** The limits of a strategy, each with its reason. None is on until a person adds it. */
import {X} from 'lucide-react';
import {useId, useRef, useState} from 'react';

import {IconButton} from '@/components/patterns/IconButton';
import {LIMIT_COPY, LimitDialog, type LimitKind, type LimitValues} from '@/components/search/strategy/LimitDialog';
import {ViewMenu} from '@/components/search/strategy/ViewMenu';
import {Button} from '@/components/ui/button';
import {DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {SECTION_HEADING} from '@/components/ui/typography';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {focusableUntilBlur, returnFocus} from '@/lib/dialogOpener';
import {fill} from '@/lib/reporting/fill';
import {overOf, writtenFrom, type Limits} from '@/lib/search/limitOver';
import type {BlocksStrategy} from '@/lib/search/strategyDocument';
import type {StrategyRead} from '@/services/strategyService';

const KINDS: (keyof Limits)[] = ['dates', 'languages', 'types', 'humans'];
/** What is written here. Dates and languages are in the panel "Where and when to search": who can open it finds them only there. */
const OFFERED: LimitKind[] = ['types', 'humans'];
const NOTHING_WRITTEN: LimitValues = {chosen: [], reason: ''};

interface LimitsSectionProps {
  document: BlocksStrategy;
  /** The version of the strategy the document stands on. */
  saved: StrategyRead | null;
  /** Grows when the document is replaced from outside its editors. */
  revision: number;
  canReview: boolean;
  locked: boolean;
  /** The view is on screen: its dialog waits while it is not, its menu closes. */
  visible: boolean;
  onEdit: StrategyDraft['edit'];
  onUnfinished: OnUnfinished;
}

/** What an applied limit keeps, in words; humans has nothing to add to its name. */
function detailOf(kind: keyof Limits, limits: Limits): string {
  if (kind === 'languages') return (limits.languages?.languages ?? []).map((name) => t('strategy', name)).join(', ');
  if (kind === 'types') return (limits.types?.types ?? []).join(', ');
  const {from_date: from, to_date: to} = (kind === 'dates' && limits.dates) || {};
  return [from && `${t('strategy', 'from')} ${from}`, to && `${t('strategy', 'to')} ${to}`].filter(Boolean).join(' ');
}

export function LimitsSection(props: LimitsSectionProps) {
  const {document, saved, revision, canReview, locked, visible, onEdit, onUnfinished} = props;
  const titleId = useId();
  const section = useRef<HTMLElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  /** The kind picked in the menu: its dialog opens once the menu has closed. */
  const picked = useRef<LimitKind | null>(null);
  const [dialog, setDialog] = useState<{kind: LimitKind; open: boolean}>({kind: 'types', open: false});
  /** What the dialog was opened over. */
  const [over, setOver] = useState(() => overOf(null, saved));
  // Held here, not by the dialog: hidden with the view, it comes back as it was written.
  const [values, setValues] = useState(NOTHING_WRITTEN);
  const {chosen, reason} = values;
  useUnfinished(dialog.open && [...chosen, reason].some((value) => value.trim() !== ''), onUnfinished);
  const limits = document.limits ?? {};
  // The person has taken another version: what is written goes over that one now.
  const [takenAt, setTakenAt] = useState(revision);
  if (takenAt !== revision) {
    setTakenAt(revision);
    setOver(overOf(limits[dialog.kind], saved));
  }
  const applied = (canReview ? OFFERED : KINDS).filter((kind) => limits[kind]);
  const unset = OFFERED.filter((kind) => !limits[kind]);
  const close = () => {
    setDialog((shown) => ({...shown, open: false}));
    setValues(NOTHING_WRITTEN);
  };
  const fallback = () => addButton.current ?? focusableUntilBlur(section.current);

  return (
    <section ref={section} aria-labelledby={titleId} className="grid max-w-[36em] gap-2">
      <h2 id={titleId} className={SECTION_HEADING}>
        {t('strategy', canReview ? 'moreLimits' : 'limits')}
      </h2>
      {applied.length === 0 ? (
        <p className="text-muted-foreground">{t('strategy', 'noLimits')}</p>
      ) : (
        <ul className="grid gap-1">
          {applied.map((kind) => {
            const detail = detailOf(kind, limits);
            const name = t('strategy', LIMIT_COPY[kind]);
            return (
              <li key={kind} className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="text-foreground">{name}</p>
                  {detail && <p className="text-muted-foreground">{detail}</p>}
                  <p className="text-muted-foreground">{limits[kind]?.reason}</p>
                </div>
                {canReview && (
                  <IconButton
                    size="icon-xs"
                    label={fill(t('strategy', 'removeTerm'), {term: name})}
                    icon={<X />}
                    disabled={locked}
                    onClick={() => {
                      // Before the edit: the button that stays takes the focus of the one that goes.
                      fallback()?.focus();
                      onEdit({...document, limits: {...limits, [kind]: null}});
                    }}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canReview && unset.length > 0 && (
        <div>
          <ViewMenu visible={visible}>
            <DropdownMenuTrigger asChild>
              <Button ref={addButton} variant="outline" size="sm" disabled={locked}>
                {t('strategy', 'addLimit')}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              onCloseAutoFocus={(event) => {
                const kind = picked.current;
                if (!kind) return;
                picked.current = null;
                event.preventDefault();
                setOver(overOf(limits[kind], saved));
                setDialog({kind, open: true});
              }}
            >
              {unset.map((kind) => (
                <DropdownMenuItem key={kind} onSelect={() => (picked.current = kind)}>
                  {t('strategy', LIMIT_COPY[kind])}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </ViewMenu>
        </div>
      )}
      {canReview && (
        <LimitDialog
          kind={dialog.kind}
          // A conflict is answered first: what is written waits.
          open={visible && dialog.open && !locked}
          values={values}
          onChange={(change) => setValues((now) => ({...now, ...change}))}
          locked={locked}
          onClose={close}
          onAdd={(limit) => {
            if (onEdit({...document, limits: {...limits, ...limit}}, writtenFrom(over, limits[dialog.kind]))) close();
          }}
          onCloseAutoFocus={(event) => returnFocus(event, addButton.current, fallback)}
        />
      )}
    </section>
  );
}
