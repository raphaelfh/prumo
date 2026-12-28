/** The one place to add a search to the project, in the header of Sources. */
import {Plus} from 'lucide-react';

import {ChoiceMenu} from '@/components/search/ChoiceMenu';
import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';

interface AddSearchMenuProps {
  onImport: (opener: HTMLElement) => void;
  onPaste: () => void;
  onLog: () => void;
  onRegister: () => void;
}

export function AddSearchMenu({onImport, onPaste, onLog, onRegister}: AddSearchMenuProps) {
  return (
    <ChoiceMenu
      choices={[
        {label: t('search', 'importFiles'), act: onImport},
        {label: t('search', 'pasteOpen'), act: onPaste},
        {label: t('search', 'logOpen'), act: onLog},
        {label: t('register', 'title'), act: onRegister},
      ]}
    >
      {/* Takes the focus when what opened the closed panel is gone. */}
      <Button variant="outline" size="sm" className="shrink-0" title={t('search', 'addMenu')} data-add-search>
        <Plus className="h-3.5 w-3.5 @[46.25rem]/headerbar:mr-1.5" strokeWidth={1.5} aria-hidden="true" />
        <span className="sr-only @[46.25rem]/headerbar:not-sr-only">{t('search', 'addMenu')}</span>
      </Button>
    </ChoiceMenu>
  );
}
