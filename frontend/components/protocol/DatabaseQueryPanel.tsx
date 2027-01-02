/** One database's tab: its query, where it came from, what is left to check, and its buttons. */
import {useRef, type ReactNode, type Ref} from 'react';

import {describedBy, FieldError} from '@/components/protocol/FieldNotes';
import {Button} from '@/components/ui/button';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';
import type {ProtocolSearchCopyKey} from '@/lib/copy/protocolSearch';
import {noticesOf, type DatabaseQuery, type QueryTab} from '@/lib/protocol/databaseQueries';
import {DATABASE_QUERIES, fieldId} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {fingerprint} from '@/lib/search/convert/convert';

/** Why the page converts nothing now. */
export type ConvertOff = 'saving' | 'clash' | 'draft' | 'empty';

const WHY_OFF: Record<ConvertOff, ProtocolSearchCopyKey | null> = {
  // It lasts a moment: a sentence would only flash.
  saving: null,
  clash: 'offClash',
  draft: 'offDraft',
  empty: 'convertEmpty',
};

interface ConvertRowProps {
  id: string;
  label: string;
  off: ConvertOff | null;
  /** Why the last press converted nothing. */
  problem: string | null;
  onConvert: (button: HTMLElement) => void;
  buttonRef?: Ref<HTMLButtonElement>;
  children?: ReactNode;
}

/** The button that converts, the others of its row, and under them why it is off or what it could not read. */
export function ConvertRow({id, label, off, problem, onConvert, buttonRef, children}: ConvertRowProps) {
  const why = off && WHY_OFF[off];
  const noteId = `${id}-convert`;
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {/* aria-disabled, not disabled: a disabled button would drop the focus it holds. */}
        <Button
          ref={buttonRef}
          type="button"
          variant="outline"
          aria-disabled={off !== null}
          aria-describedby={why || problem ? noteId : undefined}
          onClick={(event) => off === null && onConvert(event.currentTarget)}
        >
          {label}
        </Button>
        {children}
      </div>
      <div id={noteId} className="text-[13px]">
        {why && <p className="text-muted-foreground">{t('protocolSearch', why)}</p>}
        <p role="alert" className="wrap-anywhere text-destructive">
          {!why && problem}
        </p>
      </div>
    </div>
  );
}

const counted = (n: number, one: ProtocolSearchCopyKey, more: ProtocolSearchCopyKey): string =>
  fillCopy(t('protocolSearch', n === 1 ? one : more), {n});

interface DatabaseQueryPanelProps {
  tab: QueryTab;
  entry: DatabaseQuery | undefined;
  /** The PubMed text as it is on screen. */
  pubmed: string;
  canEdit: boolean;
  aiDraft: boolean;
  error?: string;
  off: ConvertOff | null;
  problem: string | null;
  onType: (text: string) => void;
  onBlur: () => void;
  onConvert: (button: HTMLElement) => void;
  onKeep: (base: string) => void;
  onRemove: (button: HTMLElement) => void;
}

export function DatabaseQueryPanel({
  tab,
  entry,
  pubmed,
  canEdit,
  aiDraft,
  error,
  off,
  problem,
  onType,
  onBlur,
  onConvert,
  onKeep,
  onRemove,
}: DatabaseQueryPanelProps) {
  const id = fieldId(DATABASE_QUERIES);
  const {name, target, listed} = tab;
  const base = fingerprint(pubmed);
  const notices = entry && noticesOf(entry, target, base, pubmed);
  const lines: string[] = [];
  if (!entry && canEdit) lines.push(fillCopy(t('protocolSearch', target ? 'emptyConvertible' : 'emptyByHand'), {name}));
  if (entry && entry.state !== 'written') {
    lines.push(t('protocolSearch', entry.state === 'converted' ? 'fromPubmed' : 'fromPubmedEdited'));
  }
  if (notices?.headings) {
    lines.push(
      target === 'lilacs'
        ? counted(notices.headings, 'headingsNarrowOne', 'headingsNarrow')
        : counted(notices.headings, 'headingsOne', 'headings'),
    );
  }
  if (notices?.words) lines.push(t('protocolSearch', 'headingsWords'));
  if (notices?.marks) lines.push(counted(notices.marks, 'marksOne', 'marks'));
  if (notices?.changed) lines.push(t('protocolSearch', 'pubmedChanged'));
  const linesId = `${id}-lines`;
  // Any writer but the person's own typing waits for the same things; an empty PubMed text stops only the conversion.
  const waits = off !== null && off !== 'empty';

  const box = useRef<HTMLTextAreaElement>(null);
  const convertButton = useRef<HTMLButtonElement>(null);
  const keep = (todays: string) => {
    onKeep(todays);
    // The button pressed goes: the one beside it has the focus.
    (convertButton.current ?? box.current)?.focus();
  };

  const others = (
    <>
      {notices?.changed && base !== null && (
        <Button type="button" variant="ghost" aria-disabled={waits} onClick={() => !waits && keep(base)}>
          {t('protocolSearch', 'keepText')}
        </Button>
      )}
      {!listed && (
        <Button type="button" variant="ghost" aria-disabled={waits} onClick={(event) => !waits && onRemove(event.currentTarget)}>
          {t('common', 'remove')}
        </Button>
      )}
    </>
  );

  return (
    <div className="space-y-1.5">
      <Textarea
        ref={box}
        id={id}
        grip={false}
        size="sm"
        aria-label={fillCopy(t('protocolSearch', 'queryFor'), {name})}
        placeholder={canEdit ? t('protocolFields', 'searchStrategyAsk') : t('protocol', 'notSpecified')}
        readOnly={!canEdit}
        aria-invalid={error ? 'true' : undefined}
        aria-describedby={[describedBy(id, aiDraft, error), lines.length > 0 ? linesId : ''].filter(Boolean).join(' ') || undefined}
        value={entry?.query ?? ''}
        className="read-only:bg-muted"
        onChange={(event) => onType(event.target.value)}
        onBlur={onBlur}
      />
      <FieldError id={id} message={error} />
      {lines.length > 0 && (
        <div id={linesId} className="space-y-1 text-[13px] text-muted-foreground">
          {lines.map((line) => (
            <p key={line} className="wrap-anywhere">
              {line}
            </p>
          ))}
        </div>
      )}
      {canEdit &&
        (target ? (
          <ConvertRow
            buttonRef={convertButton}
            id={id}
            label={t('protocolSearch', notices?.changed ? 'convertAgain' : 'convert')}
            off={off}
            problem={problem}
            onConvert={onConvert}
          >
            {others}
          </ConvertRow>
        ) : (
          <div className="flex flex-wrap items-center gap-2">{others}</div>
        ))}
    </div>
  );
}
