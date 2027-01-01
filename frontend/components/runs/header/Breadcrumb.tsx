import { ArrowLeft } from 'lucide-react';
import { IconButton } from '@/components/patterns/IconButton';
import { t } from '@/lib/copy';
import { TruncatedText } from './TruncatedText';

interface BreadcrumbProps {
  onBack: () => void;
  title: string;
}

/**
 * Single-title identity slot (spec 2026-07-02): the article/template title is
 * the only identity text — the project crumb is gone (the sidebar and the
 * back arrow carry project context). The title is the flex cushion of the
 * Left track: pure flex-shrink, truncates last, never drops.
 */
export function Breadcrumb({ onBack, title }: BreadcrumbProps) {
  return (
    <nav className="flex min-w-0 shrink items-center gap-1" aria-label="breadcrumb">
      <IconButton
        label={t('common', 'back')}
        onClick={onBack}
        // Folds only where one row is at its tightest (40-42rem); below that the
        // bar has two rows, and the way back to the list stands beside the title.
        className="@[40rem]/headerbar:@max-[42rem]/headerbar:hidden"
        icon={<ArrowLeft strokeWidth={1.5} aria-hidden="true" />}
      />
      <TruncatedText text={title} className="min-w-0 text-sm font-medium text-foreground" />
    </nav>
  );
}
