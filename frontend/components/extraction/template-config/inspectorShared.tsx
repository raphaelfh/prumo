import {Button} from '@/components/ui/button';
import {t} from '@/lib/copy';
import type {FieldSave} from '@/stores/templateSaves';

/**
 * Primitives shared by the inspector's field and section panes (B-8 T6
 * extraction — the section pane moved to its own file when
 * TemplateInspector outgrew the file-size ceiling).
 */
export function Label({
  children,
  htmlFor,
}: {
  children: React.ReactNode;
  htmlFor?: string;
}) {
  const cls =
    'mb-[3px] mt-[9px] block text-[11px] uppercase tracking-[0.05em] text-muted-foreground';
  if (htmlFor) {
    return (
      <label htmlFor={htmlFor} className={cls}>
        {children}
      </label>
    );
  }
  return <div className={cls}>{children}</div>;
}

export function ReadOnlyValue({
  children,
  muted,
}: {
  children: React.ReactNode;
  muted?: boolean;
}) {
  return (
    <div
      className={`rounded-md border bg-background px-2 py-1 ${muted ? 'text-muted-foreground' : ''}`}
    >
      {children}
    </div>
  );
}

/** What the server refused, and the two ways out of it. */
export function RefusedSave({
  save,
  onRetry,
  onUndo,
}: {
  save: FieldSave;
  onRetry: () => void;
  onUndo: () => void;
}) {
  return (
    <div
      role="alert"
      // Stays in sight while the pane scrolls: an opaque base under the tint.
      className="sticky top-0 z-10 mt-2 rounded-md bg-card text-[12px]"
    >
      <div className="space-y-1.5 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1.5">
        <p>
          {t('templateConfig', 'changeNotSavedBody').replace('{{reason}}', save.reason ?? '')}
        </p>
        <div className="flex gap-1.5">
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            {t('templateConfig', 'changeTryAgain')}
          </Button>
          <Button type="button" variant="ghost" size="xs" onClick={onUndo}>
            {t('templateConfig', 'changeUndo')}
          </Button>
        </div>
      </div>
    </div>
  );
}
