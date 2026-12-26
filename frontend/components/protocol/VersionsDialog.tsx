import {Check, ChevronRight} from 'lucide-react';
import {useEffect, useRef, useState, type RefObject} from 'react';
import {toast} from 'sonner';

import {ChangeList} from '@/components/protocol/ChangeList';
import {MarkLines} from '@/components/protocol/final/MarkLines';
import {Button} from '@/components/ui/button';
import {Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Skeleton} from '@/components/ui/skeleton';
import {ApiError} from '@/integrations/api/client';
import {useProtocolVersion, useProtocolVersions} from '@/hooks/protocol/useProtocolVersions';
import {isDirty, useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {focusVersionsControl} from '@/hooks/protocol/headerFocus';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {formatTimestamp} from '@/lib/format-date';
import {diffDocuments, removesExclusion, type FieldChange} from '@/lib/protocol/changes';
import {fieldLabel, isFieldKey, PROTOCOL_FIELDS, PROTOCOL_KEYS, readValue, type ProtocolFieldKey, type ProtocolVersionRead} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {personName} from '@/lib/protocol/personName';
import {versionEntries} from '@/lib/protocol/versionGroups';
import {cn} from '@/lib/utils';
import type {ProtocolVersionDetail} from '@/services/protocolService';
import {REVIEW_TYPES, type ReviewType} from '@/types/project';

/** Fields named in a row before "and n more". */
const FIELDS_SHOWN = 3;

const ROW =
  'flex w-full items-start gap-2 rounded-lg px-3 py-2 text-left text-[13px] outline-hidden hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring';
/** The app's neutral selection (frontend-ux 4.6): a tint, plus a check mark so it is not only a shade. Green means "added text" here. */
const CHOSEN = 'bg-muted';

const versionNumber = (number: number): string => fillCopy(t('protocol', 'versionNumber'), {n: String(number)});

function originOf(version: ProtocolVersionRead): string {
  switch (version.origin) {
    case 'edit':
      return t('protocol', 'originEdit');
    case 'ai_draft':
      return t('protocol', 'originAiDraft');
    case 'agent':
      return t('protocol', 'originAgent');
    case 'restore':
      return version.restored_from === null
        ? t('protocol', 'originRestoreUnknown')
        : fillCopy(t('protocol', 'originRestore'), {n: String(version.restored_from)});
    case 'baseline':
      return t('protocol', 'originBaseline');
    case 'external':
      return t('protocol', 'originExternal');
  }
}

/** Who made it. The starting point and an outside change have nobody to name. */
function whoOf(version: ProtocolVersionRead): string | null {
  switch (version.origin) {
    case 'baseline':
    case 'external':
      return null;
    case 'agent': {
      // What an agent calls itself is untrusted text: shown as text, never as markup.
      const person = version.author_name ? personName(version) : null;
      if (version.agent_name && person) return fillCopy(t('protocol', 'agentFor'), {agent: version.agent_name, author: person});
      return version.agent_name ?? person;
    }
    default:
      return personName(version);
  }
}

/**
 * What changed, in the page's words. What decides who is included, the eligibility section, is named
 * first and is never folded into "and n more"; the other fields follow in page order, and only they fold.
 */
function fieldsOf(versions: ProtocolVersionRead[], labels: Record<string, string>): string | null {
  const keys = new Set(versions.flatMap((version) => version.changed_fields).filter(isFieldKey));
  const changed = PROTOCOL_KEYS.filter((key) => keys.has(key));
  const eligibility = changed.filter((key) => PROTOCOL_FIELDS[key].section === 'eligibility');
  const rest = changed.filter((key) => PROTOCOL_FIELDS[key].section !== 'eligibility');
  const named = (list: ProtocolFieldKey[]) => [...new Set(list.map((key) => fieldLabel(key, labels)))];
  const first = named(eligibility);
  const others = named(rest);
  if (first.length + others.length === 0) return null;
  const room = Math.max(0, FIELDS_SHOWN - first.length);
  const shown = [...first, ...others.slice(0, room)].join(', ');
  const hidden = others.length - room;
  const fields = hidden > 0 ? fillCopy(t('protocol', 'versionChangedMore'), {fields: shown, n: String(hidden)}) : shown;
  return fillCopy(t('protocol', 'versionChanged'), {fields});
}

const whoAndWhen = (version: ProtocolVersionRead): string =>
  [whoOf(version), formatTimestamp(version.created_at)].filter(Boolean).join(' · ');

interface RowProps {
  version: ProtocolVersionRead;
  labels: Record<string, string>;
  chosen: boolean;
  onChoose: (number: number) => void;
}

function VersionRow({version, labels, chosen, onChoose}: RowProps) {
  const fields = fieldsOf([version], labels);
  return (
    <button type="button" aria-current={chosen ? 'true' : undefined} onClick={() => onChoose(version.number)} className={cn(ROW, chosen && CHOSEN)}>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block">
          <span className="tabular-nums text-muted-foreground">{versionNumber(version.number)}</span>{' '}
          <span className="font-medium text-foreground">{originOf(version)}</span>
        </span>
        <span className="block break-words text-muted-foreground">{whoAndWhen(version)}</span>
        {version.note && <span className="block whitespace-pre-wrap break-words text-foreground">{version.note}</span>}
        {fields && <span className="block break-words text-muted-foreground">{fields}</span>}
      </span>
      {chosen && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" strokeWidth={1.5} aria-hidden="true" />}
    </button>
  );
}

interface GroupProps extends Omit<RowProps, 'version' | 'chosen'> {
  versions: ProtocolVersionRead[];
  chosenNumber: number | null;
  expanded: boolean;
  onToggle: () => void;
}

/** Writes of one agent that followed each other: one entry, opened to its single writes. */
function GroupRow({versions, labels, chosenNumber, onChoose, expanded, onToggle}: GroupProps) {
  const [newest] = versions;
  const oldest = versions[versions.length - 1];
  const fields = fieldsOf(versions, labels);
  const holdsChosen = !expanded && versions.some((version) => version.number === chosenNumber);
  return (
    <li>
      <button type="button" aria-expanded={expanded} onClick={onToggle} className={cn(ROW, holdsChosen && CHOSEN)}>
        <ChevronRight
          className={cn('mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground', expanded && 'rotate-90')}
          strokeWidth={1.5}
          aria-hidden="true"
        />
        <span className="min-w-0 flex-1 space-y-0.5">
          <span className="block">
            <span className="font-medium text-foreground">{originOf(newest)}</span>{' '}
            <span className="text-muted-foreground">{fillCopy(t('protocol', 'groupWrites'), {n: String(versions.length)})}</span>
          </span>
          <span className="block break-words text-muted-foreground">
            {[whoOf(newest), fillCopy(t('protocol', 'timeRange'), {from: formatTimestamp(oldest.created_at), to: formatTimestamp(newest.created_at)})].filter(Boolean).join(' \u00b7 ')}
          </span>
          {fields && <span className="block break-words text-muted-foreground">{fields}</span>}
        </span>
        {holdsChosen && <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-foreground" strokeWidth={1.5} aria-hidden="true" />}
      </button>
      {expanded && (
        <ul aria-label={t('protocol', 'groupLabel')} className="ml-4 mt-0.5 space-y-0.5">
          {versions.map((version) => (
            <li key={version.number}>
              <VersionRow version={version} labels={labels} chosen={version.number === chosenNumber} onChoose={onChoose} />
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

const Retry = ({onRetry, children}: {onRetry: () => void; children: string}) => (
  <div className="space-y-2">
    <p role="alert" className="text-[13px] text-destructive">
      {children}
    </p>
    <Button type="button" variant="outline" size="sm" onClick={onRetry}>
      {t('protocol', 'versionsRetry')}
    </Button>
  </div>
);

const isNotFound = (error: Error | null): boolean => error instanceof ApiError && error.status === 404;

/** A confirmed type leaves the text as it was, and is its version's only changed field. */
function noTextOf(detail: ProtocolVersionDetail): string {
  const changed = detail.version.changed_fields;
  if (changed.length !== 1 || changed[0] !== 'review_type') return t('protocol', 'versionNoText');
  const type = String(readValue(detail.document, 'review_type') ?? '');
  return fillCopy(t('protocolFrames', 'versionTypeConfirmed'), {type: REVIEW_TYPES[type as ReviewType]?.label ?? type});
}

/** What the chosen version changed; for the first one, the protocol as it was stored. */
function Changes({detail, labels}: {detail: ProtocolVersionDetail; labels: Record<string, string>}) {
  if (detail.version.number === 1) return <p className="text-[13px] text-muted-foreground">{t('protocol', 'versionFirst')}</p>;
  const changes = detail.changes.filter((change) => isFieldKey(change.key)) as FieldChange[];
  if (changes.length === 0) {
    return <p className="text-[13px] text-muted-foreground">{noTextOf(detail)}</p>;
  }
  return <ChangeList changes={changes} labels={labels} label={t('protocol', 'versionChangesLabel')} />;
}

interface PaneProps {
  doc: ProtocolDocumentApi;
  detail: ReturnType<typeof useProtocolVersion>;
  /** The row of the list for this version, when the list has it: who made it is read from there. */
  listed: ProtocolVersionRead | undefined;
  restoreRef: RefObject<HTMLButtonElement | null>;
  onRestore: () => void;
}

/** What restoring would do to the protocol the page shows now. */
function restoreDiff(doc: ProtocolDocumentApi, detail: ProtocolVersionDetail) {
  const current = doc.ledger.read.document;
  const changes = diffDocuments(current, detail.document);
  const switchWas = readValue(current, 'picots_enabled');
  const switchWill = readValue(detail.document, 'picots_enabled');
  return {
    changes,
    ai: switchWas === switchWill ? null : switchWill === true,
    exclusion: doc.ledger.read.screening_began_at !== null && removesExclusion(current, detail.document),
  };
}

function Pane({doc, detail, listed, restoreRef, onRestore}: PaneProps) {
  const dirty = useProtocolFact(doc, isDirty);
  const {labels, can_edit: canEdit} = doc.ledger.read;
  const notFound = isNotFound(detail.error);
  if (detail.isPending && detail.fetchStatus !== 'idle') {
    return (
      <div role="status" className="space-y-2">
        <span className="sr-only">{t('protocol', 'versionLoading')}</span>
        <Skeleton className="h-4 w-1/3" />
        <Skeleton className="h-3 w-2/3" />
        <Skeleton className="h-16 w-full" />
      </div>
    );
  }
  if (detail.isError) {
    return notFound ? (
      <p role="alert" className="text-[13px] text-muted-foreground">
        {t('protocol', 'versionNotFound')}
      </p>
    ) : (
      <Retry onRetry={() => void detail.refetch()}>{t('protocol', 'versionFailed')}</Retry>
    );
  }
  if (!detail.data) return null;
  // Names and membership change after a version is cut; the text and its changes never do.
  const version = listed ?? detail.data.version;
  const note = version.note;
  const {changes} = restoreDiff(doc, detail.data);
  const reasonId = 'protocol-restore-reason';
  const label = fillCopy(t('protocol', 'restoreOpen'), {n: String(version.number)});
  const reason = !canEdit ? t('protocol', 'restoreManagersOnly') : changes.length === 0 ? t('protocol', 'restoreCurrent') : dirty ? t('protocol', 'restoreEdits') : null;
  return (
    <div className="space-y-3">
      <div className="space-y-0.5 text-[13px]">
        <p>
          <span className="tabular-nums text-muted-foreground">{versionNumber(version.number)}</span>{' '}
          <span className="font-medium text-foreground">{originOf(version)}</span>
        </p>
        <p className="break-words text-muted-foreground">{whoAndWhen(version)}</p>
        {note && <p className="whitespace-pre-wrap break-words text-foreground">{note}</p>}
      </div>
      <Changes detail={detail.data} labels={labels} />
      <div className="space-y-1.5 pt-1">
        {/* Managers only, and never what is already current. With unsaved edits it waits, and says why. */}
        {canEdit && changes.length > 0 && (
          <Button ref={restoreRef} type="button" variant="outline" size="sm" disabled={dirty} aria-describedby={dirty ? reasonId : undefined} onClick={onRestore}>
            {label}
          </Button>
        )}
        {reason && (
          <p id={reasonId} className="text-[13px] text-muted-foreground">
            {reason}
          </p>
        )}
      </div>
    </div>
  );
}

interface SummaryProps {
  doc: ProtocolDocumentApi;
  detail: ProtocolVersionDetail;
  onBack: () => void;
  onStale: () => void;
  onClose: () => void;
}

/** The second view: what restoring would change, then the restore itself. */
function RestoreSummary({doc, detail, onBack, onStale, onClose}: SummaryProps) {
  const number = detail.version.number;
  // The summary follows the page until the restore starts, then stays as it was: a restore moves the
  // page to the version, and the list of changes must not empty while the dialog closes.
  const [frozen, freeze] = useState<ReturnType<typeof restoreDiff> | null>(null);
  const {changes, ai, exclusion} = frozen ?? restoreDiff(doc, detail);
  const [openedAt] = useState(doc.ledger.read.base_version);
  const shownBase = doc.ledger.read.base_version;
  const heading = useRef<HTMLHeadingElement>(null);
  const confirm = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => heading.current?.focus(), []);
  // A disabled button loses focus while the restore runs: it gets it back when the restore failed.
  useEffect(() => {
    if (!doc.saving && refocus.current) {
      refocus.current = false;
      confirm.current?.focus();
    }
  }, [doc.saving]);
  const restore = async () => {
    refocus.current = true;
    freeze({changes, ai, exclusion});
    // The base of the summary on screen: a read the page took meanwhile makes the server answer stale.
    const outcome = await doc.restore(number, shownBase);
    if (outcome !== 'restored') freeze(null);
    if (outcome === 'restored') {
      toast.success(fillCopy(t('protocol', 'restored'), {n: String(number)}));
      onClose();
    }
    // The reason is shown by the hook for a failure; a refusal sends the person back to the list.
    if (outcome === 'stale') {
      refocus.current = false;
      onStale();
    }
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle ref={heading} tabIndex={-1} className="outline-hidden">
          {fillCopy(t('protocol', 'restoreTitle'), {n: String(number)})}
        </DialogTitle>
        <DialogDescription>{fillCopy(t('protocol', 'restoreDescription'), {n: String(number)})}</DialogDescription>
      </DialogHeader>
      <DialogBody className="space-y-4">
        {shownBase !== openedAt && frozen === null && (
          <p role="status" className="text-[13px] text-foreground">
            {t('protocol', 'restoreChanged')}
          </p>
        )}
        {ai !== null && <p className="text-[13px] text-muted-foreground">{t('protocol', ai ? 'restoreAiOn' : 'restoreAiOff')}</p>}
        {exclusion && <p className="text-[13px] text-muted-foreground">{t('protocol', 'exclusionNotice')}</p>}
        {changes.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">{t('protocol', 'restoreCurrent')}</p>
        ) : (
          <ChangeList changes={changes} labels={doc.ledger.read.labels} label={t('protocol', 'restoreChangesLabel')} />
        )}
      </DialogBody>
      <DialogFooter>
        <Button type="button" variant="outline" size="sm" onClick={onBack}>
          {t('common', 'cancel')}
        </Button>
        {changes.length > 0 && (
          <Button ref={confirm} type="button" size="sm" disabled={doc.saving} onClick={() => void restore()}>
            {fillCopy(t('protocol', 'restoreOpen'), {n: String(number)})}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}

interface BodyProps {
  doc: ProtocolDocumentApi;
  onOpenChange: (open: boolean) => void;
}

function VersionsBody({doc, onOpenChange}: BodyProps) {
  const versions = useProtocolVersions(doc.projectId, true);
  const {labels} = doc.ledger.read;
  const pages = versions.data?.pages ?? [];
  const items = pages.flatMap((page) => page.items);
  // The previous API sends none. A version's marks come with its page.
  const marks = pages.flatMap((page) => page.marks ?? []);
  const entries = versionEntries(items, pages[0]?.screening_began_at ?? null, !versions.hasNextPage, marks.map((mark) => mark.version));
  const [picked, setPicked] = useState<number | null>(null);
  const [opened, setOpened] = useState<number[]>([]);
  const [summary, setSummary] = useState(false);
  const [stale, setStale] = useState(false);
  // The newest version is chosen on open and then stays: a version that arrives later only adds a
  // row, so what is on screen, and what a restore would bring back, never changes under the reader.
  if (picked === null && items.length > 0) setPicked(items[0].number);
  const chosen = picked ?? items[0]?.number ?? null;
  const detail = useProtocolVersion(doc.projectId, chosen);
  const missing = isNotFound(detail.error);
  const {refetch} = versions;
  const pane = useRef<HTMLElement>(null);
  const restoreButton = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  // Where focus goes when the list comes back from the restore view.
  const returnTo = useRef<'restore' | 'message' | null>(null);
  const listed = items.find((item) => item.number === chosen);

  useEffect(() => {
    if (summary || returnTo.current === null) return;
    (returnTo.current === 'message' ? message : restoreButton).current?.focus();
    returnTo.current = null;
  }, [summary]);

  // A version the list names but the server does not know: the list is out of date.
  useEffect(() => {
    if (missing) void refetch();
  }, [missing, chosen, refetch]);

  if (summary && detail.data) {
    return (
      <RestoreSummary
        doc={doc}
        detail={detail.data}
        onBack={() => {
          returnTo.current = 'restore';
          setSummary(false);
        }}
        onStale={() => {
          returnTo.current = 'message';
          setSummary(false);
          setStale(true);
          void refetch();
        }}
        onClose={() => onOpenChange(false)}
      />
    );
  }

  const choose = (number: number) => {
    setPicked(number);
    setStale(false);
    // Stacked on a phone, the comparison is below the list: bring it into view.
    pane.current?.scrollIntoView?.({block: 'nearest'});
  };
  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('protocol', 'versionsTitle')}</DialogTitle>
        <DialogDescription>{t('protocol', 'versionsDescription')}</DialogDescription>
      </DialogHeader>
      <DialogBody className="min-h-[50dvh] @container">
        {listed && (
          <p role="status" className="sr-only">
            {fillCopy(t('protocol', 'versionShowing'), {n: versionNumber(listed.number), origin: originOf(listed)})}
          </p>
        )}
        {stale && (
          <p ref={message} tabIndex={-1} role="alert" className="mb-3 text-[13px] text-destructive outline-hidden">
            {t('protocol', 'restoreStale')}
          </p>
        )}
        <div className="grid gap-5 @[40rem]:grid-cols-[15rem_minmax(0,1fr)]">
          <div className="min-w-0 space-y-2">
            {versions.isPending && (
              <div role="status" className="space-y-2">
                <span className="sr-only">{t('protocol', 'versionsLoading')}</span>
                {[0, 1, 2].map((at) => (
                  <Skeleton key={at} className="h-12 w-full" />
                ))}
              </div>
            )}
            {versions.isError && items.length === 0 && <Retry onRetry={() => void versions.refetch()}>{t('protocol', 'versionsFailed')}</Retry>}
            {versions.isSuccess && items.length === 0 && (
              <p className="text-[13px] text-muted-foreground">{t('protocol', 'versionsNone')}</p>
            )}
            {items.length > 0 && (
              <ul aria-label={t('protocol', 'versionsTitle')} className="space-y-0.5">
                {entries.map((entry) => {
                  if (entry.kind === 'screening-began') {
                    return (
                      <li key="screening" className="flex items-center gap-2 px-3 py-1 text-xs text-muted-foreground">
                        <span aria-hidden="true" className="h-px flex-1 bg-border" />
                        {fillCopy(t('protocol', 'screeningBegan'), {date: formatTimestamp(entry.at)})}
                        <span aria-hidden="true" className="h-px flex-1 bg-border" />
                      </li>
                    );
                  }
                  if (entry.kind === 'agent-group') {
                    const key = entry.versions[0].number;
                    return (
                      <GroupRow
                        key={key}
                        versions={entry.versions}
                        labels={labels}
                        chosenNumber={chosen}
                        onChoose={choose}
                        expanded={opened.includes(key)}
                        onToggle={() => setOpened(opened.includes(key) ? opened.filter((open) => open !== key) : [...opened, key])}
                      />
                    );
                  }
                  return (
                    <li key={entry.version.number}>
                      <VersionRow version={entry.version} labels={labels} chosen={entry.version.number === chosen} onChoose={choose} />
                      <MarkLines marks={marks.filter((mark) => mark.version === entry.version.number)} labels={labels} />
                    </li>
                  );
                })}
              </ul>
            )}
            {versions.hasNextPage && (
              <div className="space-y-2 px-3">
                {versions.isFetchNextPageError && <p role="alert" className="text-[13px] text-destructive">{t('protocol', 'versionsOlderFailed')}</p>}
                <Button type="button" variant="outline" size="sm" disabled={versions.isFetchingNextPage} onClick={() => void versions.fetchNextPage()}>
                  {versions.isFetchNextPageError ? t('protocol', 'versionsRetry') : t('protocol', 'versionsOlder')}
                </Button>
              </div>
            )}
          </div>
          <section
            ref={pane}
            aria-label={t('protocol', 'versionPane')}
            className="min-w-0 @[40rem]:sticky @[40rem]:top-0 @[40rem]:max-h-[60dvh] @[40rem]:self-start @[40rem]:overflow-y-auto"
          >
            {chosen !== null && <Pane doc={doc} detail={detail} listed={listed} restoreRef={restoreButton} onRestore={() => setSummary(true)} />}
          </section>
        </div>
      </DialogBody>
    </>
  );
}

interface VersionsDialogProps {
  doc: ProtocolDocumentApi;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** The history of the protocol: who changed what and when, a comparison, and the way back. */
export function VersionsDialog({doc, open, onOpenChange}: VersionsDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="lg"
        onCloseAutoFocus={(event) => {
          // Opened from the bar or from the menu: focus goes back to whichever of the two is drawn.
          event.preventDefault();
          focusVersionsControl();
        }}
      >
        {open && <VersionsBody doc={doc} onOpenChange={onOpenChange} />}
      </DialogContent>
    </Dialog>
  );
}
