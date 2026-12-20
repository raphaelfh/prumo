/**
 * The one reference-import menu: PubMed IDs, RIS file, Zotero. The toolbar
 * and the empty project both render it, so the three methods can never drift
 * apart. A viewer sees every item disabled with the reason; an unknown role
 * (still loading, or the role read failed) leaves them enabled because the
 * server decides. Not-configured Zotero is the caller's routing decision.
 */
import {FileText, Import, Search} from 'lucide-react';
import type {ReactNode} from 'react';

import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu';
import {useProjectMemberRole} from '@/hooks/useProjectMemberRole';
import {t} from '@/lib/copy';

export type ImportMethod = 'pubmed' | 'ris' | 'zotero';

interface ImportMenuProps {
  projectId: string;
  onSelect: (method: ImportMethod) => void;
  /** The trigger: one element that accepts a ref and `onClick` (a Button or an IconButton). */
  children: ReactNode;
}

const ITEMS = [
  {method: 'pubmed', label: 'importPubmed', icon: Search},
  {method: 'ris', label: 'importRis', icon: FileText},
  {method: 'zotero', label: 'importZotero', icon: Import},
] as const;

export function ImportMenu({projectId, onSelect, children}: ImportMenuProps) {
  const {role} = useProjectMemberRole(projectId);
  const blocked = role === 'viewer';
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="min-w-[200px]">
        {ITEMS.map(({method, label, icon: Icon}) => (
          <DropdownMenuItem key={method} disabled={blocked} onSelect={() => onSelect(method)} className="text-xs">
            <Icon className="mr-2 h-3.5 w-3.5" aria-hidden="true"/>
            <span className="flex flex-col">
              {t('articles', label)}
              {blocked && <span className="text-[11px] text-muted-foreground">{t('articles', 'importViewerReason')}</span>}
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
