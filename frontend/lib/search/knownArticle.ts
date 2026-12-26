/** A PMID or a DOI as a person writes or pastes it, in the form the server stores. */
import type {components} from '@/types/api/schema';

export type KnownArticle = components['schemas']['KnownArticle'];

const PMID = /^[1-9][0-9]{0,8}$/;
/** The server's rule; `\p{C}` and `\p{Z}` cover the spaces and control characters it refuses. */
const DOI = /^10\.[0-9]{4,9}\/[^\p{C}\p{Z}"[\]]{1,200}$/u;
const DOI_URL = /^https?:\/\/(?:dx\.)?doi\.org\/([^?#]+)/i;
const PUBMED_URL = /^https?:\/\/pubmed\.ncbi\.nlm\.nih\.gov\/([0-9]+)\/?(?:[?#].*)?$/i;

/** `null`: an address whose escapes cannot be read. */
function unescaped(path: string): string | null {
  try {
    return decodeURIComponent(path);
  } catch {
    return null;
  }
}

export function parseKnownArticle(text: string): KnownArticle | null {
  const written = text.trim();
  const id = PUBMED_URL.exec(written)?.[1] ?? written;
  if (PMID.test(id)) return {kind: 'pmid', value: id};
  const path = DOI_URL.exec(written)?.[1];
  // Tested as it is stored: lower case can be longer.
  const doi = (path === undefined ? written : unescaped(path))?.toLowerCase();
  return doi !== undefined && DOI.test(doi) ? {kind: 'doi', value: doi} : null;
}
