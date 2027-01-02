/**
 * The search strategy of each database: the PubMed text first, then one tab per database of the list
 * and per stored query. Without another database it is the field alone. It draws two fields of the
 * protocol, `search_strategy` and `database_queries`, and the element the ids of both lead to.
 */
import {Circle} from 'lucide-react';
import {useEffect, useRef, useState, type FocusEvent, type ReactNode} from 'react';
import {toast} from 'sonner';

import {ConvertRow, DatabaseQueryPanel, type ConvertOff} from '@/components/protocol/DatabaseQueryPanel';
import {AiMark} from '@/components/protocol/FieldNotes';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogBody,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {Label} from '@/components/ui/label';
import {Tabs, TabsContent, TabsList, TabsTrigger} from '@/components/ui/tabs';
import {REVEAL_FIELD} from '@/hooks/protocol/useGoToField';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolField} from '@/hooks/protocol/useProtocolField';
import {useWriteWait} from '@/hooks/protocol/useWriteWait';
import {writeFields} from '@/hooks/protocol/writeFields';
import {t} from '@/lib/copy';
import {converted, entryOf, kept, queriesIn, tabsOf, typed, withCleared, type DatabaseQueries, type DatabaseQuery, type QueryTab} from '@/lib/protocol/databaseQueries';
import {DATABASE_QUERIES, fieldId, fieldLabel, readValue, sameValue, type FieldValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {queryError, queryTabToOpen} from '@/lib/protocol/queryTabToOpen';
import {fingerprint} from '@/lib/search/convert/convert';

const PUBMED = 'pubmed';
const STRATEGY_ID = fieldId('search_strategy');
const QUERIES_ID = fieldId(DATABASE_QUERIES);
/** A name may be long: the pill goes on to a second line, and is never wider than the page. */
const TAB =
  'h-auto min-h-7 max-w-full shrink whitespace-normal py-1 text-left wrap-anywhere [@media(pointer:coarse)]:h-auto [@media(pointer:coarse)]:min-h-9';

/** Without tabs the panel is no panel: nothing names it, and it is no tab stop. */
const NO_PANEL = {role: undefined, 'aria-labelledby': undefined, tabIndex: undefined, className: 'mt-0'};

/** What is said of a tab beside its name. */
const Mark = ({text}: {text: string}) => <span className="text-[11px] font-normal text-muted-foreground">{text}</span>;

/** A tab without a query: a hollow dot, and the words for who does not see it. */
const NoQuery = () => (
  <>
    <Circle aria-hidden="true" className="inline-block size-2 shrink-0 align-middle text-muted-foreground" />
    <span className="sr-only">{t('protocolSearch', 'noQuery')}</span>
  </>
);

/** What a conversion did, by database. */
function tellConverted({filled, left, notesLeft}: {filled: string[]; left: string[]; notesLeft: boolean}) {
  const more = [
    left.length > 0 ? fillCopy(t('protocolSearch', 'convertLeft'), {names: left.join(', ')}) : '',
    notesLeft ? t('protocolSearch', 'convertNotes') : '',
  ]
    .filter(Boolean)
    .join(' ');
  const options = more ? {description: more} : undefined;
  if (filled.length === 0) toast.info(t('protocolSearch', 'convertedNone'), options);
  else toast.success(fillCopy(t('protocolSearch', 'convertedFor'), {names: filled.join(', ')}), options);
}

interface Question {
  kind: 'replace' | 'remove';
  tab: QueryTab;
  /** The query the person was asked about. */
  entry: DatabaseQuery | undefined;
}

/** Whether the query is the one asked about, and for a removal still of no database of the list. */
function stillAsked({kind, tab, entry}: Question, tabs: QueryTab[], queries: DatabaseQueries): boolean {
  const now = tabs.find(({id}) => id === tab.id);
  const held = now && now.entryKey !== null && now.entryKey === tab.entryKey ? entryOf(queries, now.entryKey) : undefined;
  if (!held || !entry || (kind === 'remove' && now?.listed)) return false;
  return sameValue({[tab.name]: held}, {[tab.name]: entry}, DATABASE_QUERIES);
}

interface StrategyTabsProps {
  doc: ProtocolDocumentApi;
  /** The PubMed text's own field, without its label. */
  children: ReactNode;
}

export function StrategyTabs({doc, children}: StrategyTabsProps) {
  const {can_edit: canEdit, document: stored, labels} = doc.ledger.read;
  const {value: databases} = useProtocolField<string[]>(doc, 'protocol_metadata.databases');
  const strategy = useProtocolField<string>(doc, 'search_strategy');
  const field = useProtocolField<FieldValue>(doc, DATABASE_QUERIES);
  const pubmed = strategy.value;
  const queries = queriesIn(field.value);
  const {cleared, setCleared} = doc;

  const [asked, setAsked] = useState(PUBMED);
  const tabs = withCleared(tabsOf(databases, queries), cleared.get(asked));
  const tab = tabs.find(({id}) => id === asked);
  // A tab can go while it is open: its query was removed, or its database left the list. It is forgotten,
  // so that it does not open by itself when it comes back.
  if (!tab && asked !== PUBMED) setAsked(PUBMED);
  const open = tab?.id ?? PUBMED;
  // A query is in the tab again: the one cleared before it is past.
  useEffect(() => {
    const past = tabs.filter(({id, entryKey}) => entryKey !== null && cleared.has(id));
    if (past.length > 0) setCleared((now) => new Map([...now].filter(([id]) => !past.some((one) => one.id === id))));
  });
  const block = useRef<HTMLDivElement>(null);
  /** Never a text box: a key still held down would write in the PubMed text. */
  const focusTab = (how?: FocusOptions) =>
    (block.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]') ?? block.current)?.focus(how);
  // What holds the focus here. An element taken off the page tells nobody that it lost it.
  const held = useRef<HTMLElement | null>(null);
  const hold = (event: FocusEvent<HTMLElement>) => {
    held.current = event.target;
  };
  const release = (event: FocusEvent<HTMLElement>) => {
    // It is still the active element when only the window lost the focus.
    if (document.activeElement !== event.target) held.current = null;
  };
  useEffect(() => {
    if (!held.current || held.current.isConnected) return;
    held.current = null;
    // Nobody asked for it: the page stays where it was scrolled to.
    if (document.activeElement === document.body) focusTab({preventScroll: true});
  });

  // "Go to field": the element of the field may be that of another tab.
  useEffect(() => {
    const reveal = (event: Event) => {
      const key = (event as CustomEvent<ProtocolFieldKey>).detail;
      const wanted =
        key === 'search_strategy'
          ? PUBMED
          : key === DATABASE_QUERIES
            ? queryTabToOpen(tabs, queries, queriesIn(readValue(stored, DATABASE_QUERIES)))
            : null;
      if (wanted === null || wanted === open) return;
      event.preventDefault();
      setAsked(wanted);
    };
    window.addEventListener(REVEAL_FIELD, reveal);
    return () => window.removeEventListener(REVEAL_FIELD, reveal);
  });

  const wait = useWriteWait(doc);
  const off: ConvertOff | null = wait ?? (pubmed.trim() ? null : 'empty');

  const write = (next: DatabaseQueries) => writeFields(doc, [[DATABASE_QUERIES, next]]);

  // It stands for the text that could not be read, in the tab where it was pressed.
  const [unread, setUnread] = useState<{reason: string; pubmed: string; at: string} | null>(null);
  const problem = unread?.pubmed === pubmed && unread.at === open ? unread.reason : null;
  const fail = (reason: string) => {
    if (fingerprint(pubmed) === null) setUnread({reason, pubmed, at: open});
    else toast.error(reason);
  };
  const convert = (into: QueryTab[], how: 'fill' | 'replace') => {
    const result = converted(queries, into, pubmed, how);
    if (!result.ok) return fail(result.reason);
    write(result.queries);
    tellConverted(result);
  };

  // What is asked stays while the dialog closes.
  const [question, setQuestion] = useState<Question | null>(null);
  const [asking, setAsking] = useState(false);
  const pressed = useRef<HTMLElement | null>(null);
  const ask = (kind: 'replace' | 'remove', about: QueryTab, button: HTMLElement) => {
    pressed.current = button;
    setQuestion({kind, tab: about, entry});
    setAsking(true);
  };
  const confirm = () => {
    if (!question) return;
    // The page can have read a colleague's text, or a draft can have begun, under the dialog.
    if (!stillAsked(question, tabs, queries)) {
      toast.info(fillCopy(t('protocolSearch', 'askedChanged'), {name: question.tab.name}));
      return;
    }
    if (wait) return;
    if (question.kind === 'replace') convert([question.tab], 'replace');
    else write(typed(queries, question.tab, ''));
  };

  const entry = tab && tab.entryKey !== null ? entryOf(queries, tab.entryKey) : undefined;
  const convertOne = (one: QueryTab, button: HTMLElement) => {
    if (!entry || entry.state === 'converted') return convert([one], 'replace');
    // A text that cannot be read is said before anything is asked.
    const result = converted(queries, [one], pubmed, 'replace');
    if (result.ok) ask('replace', one, button);
    else fail(result.reason);
  };
  const type = (one: QueryTab, text: string) => {
    const next = typed(queries, one, text, cleared.get(one.id));
    write(next);
    if (!text.trim() && entry) setCleared((now) => new Map(now).set(one.id, {tab: one, entry}));
    // A second spelling of the database comes into the box just cleared: the cursor leaves it.
    const still = tabsOf(databases, next).find(({id}) => id === one.id);
    if (!text.trim() && still && still.entryKey !== null) focusTab();
  };

  // A limit of all the queries together is told in each tab; one of a single query in its own.
  const ofOne = tabs.some((one) => queryError(one, queries) !== undefined);
  const own = tab && queryError(tab, queries);
  const error = field.error && (ofOne ? own : field.error);

  const alone = tabs.length === 0;
  const currentId = tab ? QUERIES_ID : STRATEGY_ID;
  const named = {name: question?.tab.name ?? ''};

  return (
    // Without a database tab, both ids lead here. The tree is the same with and without tabs: the PubMed box
    // stays as it is when they appear or go.
    <div
      ref={block}
      id={alone ? QUERIES_ID : undefined}
      tabIndex={-1}
      className="space-y-1.5 rounded-lg outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
    >
      <div className="flex flex-wrap items-baseline gap-2">
        <Label htmlFor={currentId}>{fieldLabel('search_strategy', labels)}</Label>
        {(tab ? field : strategy).aiDraft && <AiMark id={currentId} />}
      </div>
      <Tabs value={open} onValueChange={setAsked} onFocus={hold} onBlur={release}>
        {!alone && (
          <TabsList aria-label={t('protocolSearch', 'tabsLabel')} className="flex flex-wrap justify-start [@media(pointer:coarse)]:gap-2">
            <TabsTrigger value={PUBMED} className={TAB}>
              <span>{t('protocolSearch', 'pubmedTab')}</span> <Mark text={t('protocolSearch', 'baseStrategy')} />{' '}
              {!pubmed.trim() && <NoQuery />}
            </TabsTrigger>
            {tabs.map(({id, name, entryKey, listed}) => (
              <TabsTrigger key={id} value={id} className={TAB}>
                <span>
                  {/* The space does not break: the dot stays by the last word of a name on two lines. */}
                  {entryKey === null ? `${name}\u00a0` : name}
                  {entryKey === null && <NoQuery />}
                </span>{' '}
                {!listed && <Mark text={t('protocolSearch', 'notListed')} />}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        {/* One panel, new for each tab: the box of one database never becomes that of another. */}
        <TabsContent key={open} value={open} {...(alone && NO_PANEL)}>
          {tab ? (
            <DatabaseQueryPanel
              tab={tab}
              entry={entry}
              pubmed={pubmed}
              canEdit={canEdit}
              aiDraft={field.aiDraft}
              error={error}
              off={off}
              problem={problem}
              onType={(text) => type(tab, text)}
              onBlur={field.onBlur}
              onConvert={(button) => convertOne(tab, button)}
              onKeep={(base) => write(kept(queries, tab, base))}
              onRemove={(button) => ask('remove', tab, button)}
            />
          ) : (
            <div className="space-y-1.5">
              {children}
              {canEdit && tabs.some(({target}) => target) && (
                <ConvertRow
                  id={STRATEGY_ID}
                  label={t('protocolSearch', 'convertAll')}
                  off={off}
                  problem={problem}
                  onConvert={() => convert(tabs, 'fill')}
                />
              )}
            </div>
          )}
        </TabsContent>
      </Tabs>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (pressed.current?.isConnected) pressed.current.focus();
            else focusTab();
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="wrap-anywhere">
              {fillCopy(t('protocolSearch', question?.kind === 'remove' ? 'removeTitle' : 'replaceTitle'), named)}
            </AlertDialogTitle>
          </AlertDialogHeader>
          <AlertDialogBody>
            <AlertDialogDescription>
              {t('protocolSearch', question?.kind === 'remove' ? 'removeBody' : 'replaceBody')}
            </AlertDialogDescription>
          </AlertDialogBody>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('protocolSearch', 'keepAsIs')}</AlertDialogCancel>
            <AlertDialogAction onClick={confirm} variant={question?.kind === 'remove' ? 'destructive' : 'default'}>
              {question?.kind === 'remove' ? t('common', 'remove') : t('protocolSearch', 'replace')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
