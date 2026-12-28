/**
 * The Articles page: the articles, and the sources they came from, as two views. A view is mounted when
 * it is first seen and kept from then on, hidden while the other shows, each with its own scroll.
 */
import {useState, type ReactNode} from 'react';

import {ViewActive} from '@/contexts/ViewActiveContext';
import type {ArticlesView} from '@/lib/protocol/view';

interface ArticlesPageProps {
  view: ArticlesView;
  articles: ReactNode;
  sources: ReactNode;
}

export function ArticlesPage({view, articles, sources}: ArticlesPageProps) {
  const [seen, setSeen] = useState<readonly ArticlesView[]>([view]);
  if (!seen.includes(view)) setSeen([...seen, view]);

  const box = (name: ArticlesView, content: ReactNode) =>
    seen.includes(name) && (
      <ViewActive value={view === name}>
        <div hidden={view !== name} className="h-full overflow-y-auto print:overflow-visible">
          {content}
        </div>
      </ViewActive>
    );

  return (
    <>
      {box('articles', articles)}
      {box('sources', sources)}
    </>
  );
}
