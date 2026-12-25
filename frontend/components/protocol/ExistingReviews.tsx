import {ExternalLink} from 'lucide-react';
import {useId, useState} from 'react';
import {flushSync} from 'react-dom';

import {Button} from '@/components/ui/button';
import {COARSE_HIT} from '@/components/ui/touch';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {useProtocolFact} from '@/hooks/protocol/useProtocolFacts';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {t} from '@/lib/copy';
import type {protocolFrames} from '@/lib/copy/protocolFrames';
import {reviewLinks, searchTerms, withTodaysCheck, type ReviewLink, type SearchSubject} from '@/lib/protocol/existingReviews';
import {fieldId, readValue, type ProtocolFieldKey} from '@/lib/protocol/fields';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {announcesFrames} from '@/lib/protocol/frames';
import {CHECK_SIMILAR_LIMIT} from '@/lib/protocol/rules';

const SIMILAR: ProtocolFieldKey = 'protocol_metadata.check_similar';

const NAMES: Record<ReviewLink['id'], keyof typeof protocolFrames> = {
  pubmed: 'linkPubmed',
  edReviews: 'linkEdReviews',
  osf: 'linkOsf',
  prospero: 'linkProspero',
  cochrane: 'linkCochrane',
};

/** The links of `reviewLinks`, each naming what it searches for; `terms` is what a `copied` one needs pasted. */
export function ReviewLinkList({links, terms}: {links: ReviewLink[]; terms: string}) {
  const {copy} = useCopyToClipboard();
  // Items apart enough that two touch targets never overlap. The role is said again: Safari drops it
  // from a list drawn without bullets.
  return (
    <ul role="list" className="flex flex-col items-start gap-1 [@media(pointer:coarse)]:gap-6">
      {links.map((link) => (
        <li key={link.id} className="max-w-full">
          <a
            href={link.href}
            target="_blank"
            rel="noreferrer"
            // Copied in the same click, which still opens the page.
            onClick={link.terms === 'copied' ? () => void copy(terms) : undefined}
            className={`relative inline-block max-w-full break-words rounded-sm text-foreground underline underline-offset-4 decoration-border hover:decoration-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring ${COARSE_HIT}`}
          >
            {fillCopy(t('protocolFrames', NAMES[link.id]), {terms: link.only ?? terms})}
            <ExternalLink className="ml-1 inline h-3 w-3 align-baseline text-muted-foreground" strokeWidth={1.5} aria-hidden="true" />
            <span className="sr-only">, {t('protocolFrames', 'opensNewTab')}</span>
          </a>
        </li>
      ))}
    </ul>
  );
}

/**
 * Has it been reviewed already? Links that search with the protocol's own terms, under "Similar
 * reviews". Nothing is asked of any site before a click.
 */
export function ExistingReviews({doc}: {doc: ProtocolDocumentApi}) {
  return announcesFrames(doc.ledger.read) ? <Search doc={doc} /> : null;
}

function Search({doc}: {doc: ProtocolDocumentApi}) {
  const {read} = doc.ledger;
  const titleId = useId();
  const reasonId = useId();
  // One string, so that a keystroke that changes neither renders nothing.
  const subject = JSON.parse(
    useProtocolFact(doc, (edits, ledger) => {
      const now = (key: ProtocolFieldKey) => (key in edits ? edits[key] : readValue(ledger.read.document, key));
      return JSON.stringify({condition: now('condition_studied'), keywords: now('review_keywords')});
    }),
  ) as SearchSubject;
  const terms = searchTerms(subject);
  // The saved type: one chosen and not saved is not the review's yet.
  const links = reviewLinks(subject, {scoping: read.document.review_type === 'scoping'});
  // The text there was no room to add to; the reason stands while the field still holds it.
  const [full, setFull] = useState<string | null>(null);
  const stillFull = useProtocolFact(doc, () => full !== null && doc.form.getValues(SIMILAR) === full);

  const addCheck = () => {
    const before = String(doc.form.getValues(SIMILAR) ?? '');
    const {text, cursor} = withTodaysCheck(before, terms, new Date());
    if (text.length > CHECK_SIMILAR_LIMIT) {
      setFull(before);
      return;
    }
    // The field holds the text before the cursor is put in it.
    flushSync(() => doc.form.setValue(SIMILAR, text, {shouldValidate: true, shouldTouch: true}));
    const field = document.getElementById(fieldId(SIMILAR)) as HTMLTextAreaElement | null;
    field?.focus();
    field?.setSelectionRange(cursor, cursor);
  };

  return (
    <div role="group" aria-labelledby={titleId} className="min-w-0 space-y-2 text-[13px]">
      <h3 id={titleId} className="font-medium text-foreground">
        {t('protocolFrames', 'existingTitle')}
      </h3>
      {!terms ? (
        <p className="text-muted-foreground">{t('protocolFrames', 'existingNoTerms')}</p>
      ) : (
        <>
          <dl>
            <dt className="text-muted-foreground">{t('protocolFrames', 'existingTerms')}</dt>
            <dd className="break-words text-foreground">{terms}</dd>
          </dl>
          <ReviewLinkList links={links} terms={terms} />
          {read.can_edit && (
            <div className="flex flex-wrap items-center gap-2 pt-1 [@media(pointer:coarse)]:pt-3">
              <Button type="button" variant="outline" size="sm" aria-describedby={stillFull ? reasonId : undefined} onClick={addCheck}>
                {t('protocolFrames', 'addCheck')}
              </Button>
              <p id={reasonId} role="status" className="text-foreground empty:hidden">
                {stillFull ? t('protocolFrames', 'addCheckTooLong') : ''}
              </p>
            </div>
          )}
        </>
      )}
    </div>
  );
}
