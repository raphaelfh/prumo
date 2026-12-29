/**
 * The articles a person already knows, and which of them the saved query finds.
 * A PMID or DOI being typed stays in its box until it is one and is added.
 */
import {X} from 'lucide-react';
import {Fragment, useId, useRef, useState, type ReactNode} from 'react';

import {FieldHint} from '@/components/patterns/FieldHint';
import {IconButton} from '@/components/patterns/IconButton';
import {ConceptChip} from '@/components/search/strategy/ConceptChip';
import {BLOCK} from '@/components/search/strategy/block';
import {Button} from '@/components/ui/button';
import {Input} from '@/components/ui/input';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useCheckKnownArticles} from '@/hooks/search/useKnownArticles';
import type {StrategyDraft} from '@/hooks/search/useStrategyDraft';
import {useUnfinished, type OnUnfinished} from '@/hooks/search/useUnfinished';
import {t} from '@/lib/copy';
import {fill} from '@/lib/reporting/fill';
import type {ConceptSign} from '@/lib/search/conceptSigns';
import {parseKnownArticle, type KnownArticle} from '@/lib/search/knownArticle';
import {changeErrorMessage, checkFailureMessage, isStrategyChanged} from '@/lib/search/searchErrors';
import {oneLine} from '@/lib/search/strategyDocument';
import {cn} from '@/lib/utils';
import type {KnownArticlesRead} from '@/services/strategyService';

/** The bound of `known_articles` on the server. */
const MAX_KNOWN = 20;

interface KnownArticlesProps {
  projectId: string;
  draft: StrategyDraft;
  /** Of the draft; none in text mode. */
  signs: ConceptSign[];
  canReview: boolean;
  onUnfinished: OnUnfinished;
}

type Read = KnownArticlesRead['articles'][number];

const keyOf = (article: {kind: string; value: string}) => `${article.kind}:${article.value}`;

/** What the answer of a check depends on. */
const aboutOf = (queryText: string, articles: KnownArticle[]) => JSON.stringify([queryText, articles.map(keyOf)]);

/** *Missed by* and the concepts, each with its number. */
function MissedBy({signs}: {signs: ConceptSign[]}) {
  const [before, after] = t('strategy', 'missedBy').split('{{concepts}}');
  return (
    <>
      {before}
      {signs.map((sign, index) => (
        <Fragment key={sign.id}>
          {index > 0 && ', '}
          <ConceptChip sign={sign} on="page" />
          <span className="ml-1">{sign.name}</span>
        </Fragment>
      ))}
      {after}
    </>
  );
}

function statusOf(read: Read, signs: ConceptSign[]): ReactNode {
  if (read.status === 'found') return t('strategy', 'found');
  if (read.status === 'not_in_pubmed') return t('strategy', 'notInPubmed');
  if (read.status === 'not_tested') return t('strategy', 'knownNone');
  const missedBy = signs.filter(({id}) => read.missed_by.includes(id));
  if (missedBy.length > 0) return <MissedBy signs={missedBy} />;
  return t('strategy', read.missed_by_limits ? 'missedByLimits' : 'missed');
}

function summaryText(result: KnownArticlesRead): string {
  const {articles} = result;
  // Nothing was asked: "0 found" would say the query misses them.
  if (articles.every((article) => article.status === 'not_tested')) return t('strategy', 'knownNone');
  const found = articles.filter((article) => article.status === 'found').length;
  return fill(t('strategy', 'knownResult'), {found, total: articles.length});
}

export function KnownArticles({projectId, draft, signs, canReview, onUnfinished}: KnownArticlesProps) {
  const id = useId();
  const box = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  const check = useCheckKnownArticles(projectId);
  const {document, saved, unsaved} = draft;
  useUnfinished(canReview && text.trim() !== '', onUnfinished);
  if (!document) return null;

  const articles = document.known_articles;
  const locked = draft.conflict !== null;
  const full = articles.length >= MAX_KNOWN;
  const result = check.data;
  const reads = new Map(result?.articles.map((read) => [keyOf(read), read]));
  const outdated =
    result !== undefined && (unsaved || check.variables?.about !== aboutOf(saved?.query_text ?? '', articles));

  const add = () => {
    if (locked || full) return;
    const article = parseKnownArticle(text);
    setBad(article === null);
    if (!article) return;
    setText('');
    box.current?.focus();
    if (articles.some((other) => keyOf(other) === keyOf(article))) return;
    draft.edit({...document, known_articles: [...articles, article]});
  };
  const remove = (article: KnownArticle) => {
    box.current?.focus();
    draft.edit({...document, known_articles: articles.filter((other) => other !== article)});
  };
  const send = () => {
    if (!saved) return;
    check.mutate(
      {version: saved.row_version, about: aboutOf(saved.query_text, articles)},
      {
        onError: (error) => {
          if (isStrategyChanged(error)) draft.reload();
        },
      },
    );
  };

  return (
    <section aria-labelledby={`${id}-title`} className={cn(BLOCK, 'space-y-2')}>
      <div className="flex items-center gap-1">
        <h3 id={`${id}-title`} className={SECTION_HEADING}>
          {t('strategy', 'known')}
        </h3>
        {canReview && <FieldHint label={t('strategy', 'known')} hint={t('strategy', 'knownHelp')} />}
      </div>
      {check.isBusy ? (
        <p role="status" className="text-muted-foreground">
          {t('search', 'checking')}
        </p>
      ) : (
        <p role="status" className="text-foreground">
          {result ? summaryText(result) : t('strategy', 'knownNone')}
        </p>
      )}
      {outdated && <p className="text-muted-foreground">{t('strategy', 'knownOutdated')}</p>}
      {articles.length > 0 && (
        <ul className="grid gap-1">
          {articles.map((article) => {
            const read = reads.get(keyOf(article));
            return (
              <li key={keyOf(article)} className="flex items-center gap-2">
                {/* The status goes under the identifier when the two do not fit the row. */}
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2">
                  <span className="min-w-0 grow text-foreground">{article.value}</span>
                  {read && <span className="text-xs text-muted-foreground">{statusOf(read, signs)}</span>}
                </div>
                {canReview && (
                  <IconButton
                    size="icon-xs"
                    label={fill(t('strategy', 'removeTerm'), {term: article.value})}
                    icon={<X />}
                    disabled={locked}
                    onClick={() => remove(article)}
                  />
                )}
              </li>
            );
          })}
        </ul>
      )}
      {canReview && (
        <>
          <form
            className="flex items-center gap-1"
            onSubmit={(event) => {
              event.preventDefault();
              add();
            }}
          >
            <Input
              ref={box}
              size="sm"
              aria-label={t('strategy', 'addKnown')}
              placeholder={t('strategy', 'addKnown')}
              aria-invalid={bad}
              aria-describedby={bad ? `${id}-bad` : full ? `${id}-full` : undefined}
              readOnly={locked || full}
              value={text}
              onChange={(event) => {
                setText(oneLine(event.target.value));
                setBad(false);
              }}
            />
            <Button type="submit" variant="outline" size="sm" disabled={locked || full}>
              {t('strategy', 'add')}
            </Button>
          </form>
          {bad && (
            <p id={`${id}-bad`} role="alert" className="text-destructive">
              {t('strategy', 'badKnown')}
            </p>
          )}
          {full && (
            <p id={`${id}-full`} className="text-xs text-muted-foreground">
              {fill(t('strategy', 'knownFull'), {n: MAX_KNOWN})}
            </p>
          )}
          {articles.length > 0 && (
            <div className="space-y-1">
              <Button
                variant="outline"
                size="sm"
                disabled={unsaved || !saved}
                // aria-disabled while busy: a disabled button would drop the focus it holds.
                aria-disabled={check.isBusy}
                aria-describedby={unsaved ? `${id}-wait` : undefined}
                onClick={send}
              >
                {t('strategy', 'checkKnown')}
              </Button>
              {unsaved && (
                <p id={`${id}-wait`} className="text-muted-foreground">
                  {t('strategy', 'runClosedUnsaved')}
                </p>
              )}
            </div>
          )}
          {check.error && (
            <p role="alert" className="text-destructive">
              {/* A refused query is said in the server's own words. */}
              {isStrategyChanged(check.error)
                ? t('strategy', 'changedBeforeCheck')
                : checkFailureMessage(check.error, changeErrorMessage)}
            </p>
          )}
        </>
      )}
    </section>
  );
}
