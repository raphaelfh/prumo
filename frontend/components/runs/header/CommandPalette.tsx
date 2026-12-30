/**
 * RunHeader.CommandPalette — the ⌘K command palette, including the
 * searchable "go to article" list.
 *
 * TODO(plan-future): per-article status is not shown in the article list —
 * the `articles` prop carries only id + title, and a batch runs endpoint
 * would be needed to show it here.
 */

import { t } from '@/lib/copy';
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';

interface CommandAction {
  id: string;
  label: string;
  run: () => void;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  /** Empty for a palette that only chooses an article. */
  actions: CommandAction[];
  placeholder?: string;
  articles?: { id: string; title: string }[];
  onNavigate?: (id: string) => void;
  /** Radix sends the focus to a dialog's trigger; this one has none, so its opener takes it back here. */
  onCloseAutoFocus?: (event: Event) => void;
}

export function CommandPalette({
  open,
  onOpenChange,
  actions,
  placeholder = t('runs', 'commandPlaceholder'),
  articles,
  onNavigate,
  onCloseAutoFocus,
}: CommandPaletteProps) {
  const hasArticles = articles && articles.length > 0 && onNavigate != null;

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title={t('runs', 'commandTitle')}
      onCloseAutoFocus={onCloseAutoFocus}
    >
      <CommandInput placeholder={placeholder} />
      <CommandList>
        <CommandEmpty>{t('runs', 'commandEmpty')}</CommandEmpty>
        {actions.length > 0 && (
          <CommandGroup heading={t('runs', 'commandActions')}>
            {actions.map((action) => (
              <CommandItem
                key={action.id}
                onSelect={() => {
                  action.run();
                  onOpenChange(false);
                }}
              >
                {action.label}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
        {hasArticles && (
          <CommandGroup heading={t('runs', 'commandGoToArticle')}>
            {articles!.map((article) => (
              <CommandItem
                key={article.id}
                onSelect={() => {
                  onNavigate!(article.id);
                  onOpenChange(false);
                }}
              >
                {article.title}
              </CommandItem>
            ))}
          </CommandGroup>
        )}
      </CommandList>
    </CommandDialog>
  );
}
