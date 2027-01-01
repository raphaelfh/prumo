/**
 * The one reference-import menu: PubMed, a RIS file, Zotero. The toolbar
 * and the empty project both render it, so the three methods can never drift
 * apart. A viewer sees every item disabled with the reason; an unknown role
 * (still loading, or the role read failed) leaves them enabled because the
 * server decides. Not-configured Zotero is the caller's routing decision.
 */
import {FileText, Import, Search} from 'lucide-react';
import {useId, type ReactNode} from 'react';

import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';

export type ImportMethod = 'pubmed' | 'ris' | 'zotero';

interface ImportMenuProps {
  projectId: string;
  onSelect: (method: ImportMethod) => void;
  /** The trigger: one element that accepts a ref and `onClick` (a Button or an IconButton). */
  children: ReactNode;
}

const ITEMS = [
  {method: 'pubmed', label: 'importPubmed', hint: 'importPubmedHint', icon: Search},
  {method: 'ris', label: 'importRis', hint: 'importRisHint', icon: FileText},
  {method: 'zotero', label: 'importZotero', hint: 'importZoteroHint', icon: Import},
] as const;

export function ImportMenu({projectId, onSelect, children}: ImportMenuProps) {
  const {role} = useProjectMemberRole(projectId);
  const blocked = role === 'viewer';
  const id = useId();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="min-w-[200px]">
        {ITEMS.map(({method, label, hint, icon: Icon}) => (
          <DropdownMenuItem
            key={method}
            aria-labelledby={`${id}-${method}`}
            aria-describedby={`${id}-${method}-hint`}
            disabled={blocked}
            onSelect={() => onSelect(method)}
            // The item is not dimmed as a whole, so the reason stays readable.
            className="text-xs data-[disabled]:opacity-100"
          >
            <Icon className={cn('mr-2 h-3.5 w-3.5', blocked && 'opacity-50')} aria-hidden="true"/>
            <span className="flex flex-col">
              <span id={`${id}-${method}`} className={cn(blocked && 'opacity-50')}>{t('articles', label)}</span>
              <span id={`${id}-${method}-hint`} className="text-[11px] text-muted-foreground">
                {t('articles', blocked ? 'importViewerReason' : hint)}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
