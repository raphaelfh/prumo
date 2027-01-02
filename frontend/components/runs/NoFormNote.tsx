import { noFormText, type NoForm } from '@/lib/runs/openFailure';

/** Says why an article shows no form, and what to expect instead. */
export function NoFormNote({ reason }: { reason: NoForm }) {
  const { title, desc } = noFormText(reason);
  return (
    <div className="mx-auto max-w-md space-y-1 p-4 py-8 text-center" data-testid={reason}>
      <h2 className="text-base font-medium">{title}</h2>
      <p className="text-sm text-muted-foreground">{desc}</p>
    </div>
  );
}
