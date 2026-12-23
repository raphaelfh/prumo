import {zodResolver} from '@hookform/resolvers/zod';
import {Lightbulb} from 'lucide-react';
import {useForm} from 'react-hook-form';
import {z} from 'zod';

import {Button} from '@/components/ui/button';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import type {ProtocolDocumentApi} from '@/hooks/protocol/useProtocolDocument';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {clearStartText, keepStartText, startTextOf} from '@/stores/protocolStartText';

/** The review question's own limit: the box names it when it is passed, and never cuts a paste. */
const LIMIT = 4000;

const schema = z.object({
  question: z.string().superRefine((value, ctx) => {
    if (value.length > LIMIT) ctx.addIssue({code: 'custom', message: fillCopy(t('protocolStart', 'limit'), {n: value.length.toLocaleString('en-US')})});
  }),
});
type StartForm = z.infer<typeof schema>;

const EXAMPLES = ['exampleHeartFailure', 'exampleMammography'] as const;

/**
 * What a manager sees while nothing is written: one question, then the document. What is typed is
 * kept in the store (an unsaved edit that outlives the box), so a read that fills the protocol
 * meanwhile, or leaving the page, never loses it.
 */
export function ProtocolStartBox({doc}: {doc: ProtocolDocumentApi}) {
  const {projectId} = doc;
  const keep = (text: string) => keepStartText(projectId, text);
  const form = useForm<StartForm>({
    resolver: zodResolver(schema),
    defaultValues: {question: startTextOf(projectId)},
    mode: 'onChange',
  });
  const error = form.formState.errors.question?.message;
  const submit = form.handleSubmit(({question}) => {
    clearStartText(projectId);
    doc.start(question);
  });

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex max-w-2xl flex-col gap-5 px-4 py-16">
        <div className="space-y-1.5">
          <h2 className="text-xl font-semibold text-foreground">{t('protocolStart', 'title')}</h2>
          <p className="text-[13px] text-muted-foreground">{t('protocolStart', 'hint')}</p>
        </div>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="protocol-start-question" className="sr-only">
              {t('protocolStart', 'label')}
            </Label>
            <Textarea
              grip={false}
              id="protocol-start-question"
              className="min-h-32"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? 'protocol-start-error' : undefined}
              {...form.register('question', {onChange: (event: {target: {value: string}}) => keep(event.target.value)})}
            />
            {error && (
              <p id="protocol-start-error" role="alert" className="text-[13px] text-destructive">
                {error}
              </p>
            )}
          </div>
          <div className="space-y-1.5">
            <p className="text-[13px] text-muted-foreground">{t('protocolStart', 'examplesLabel')}</p>
            <div className="flex flex-col items-start gap-1">
              {EXAMPLES.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="flex items-start gap-2 rounded px-2 py-1.5 text-left text-[13px] text-foreground hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring"
                  onClick={() => {
                    keep(t('protocolStart', example));
                    form.setValue('question', t('protocolStart', example), {shouldValidate: true});
                  }}
                >
                  <Lightbulb className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" strokeWidth={1.5} />
                  {t('protocolStart', example)}
                </button>
              ))}
            </div>
          </div>
          <Button type="submit" size="sm" disabled={error !== undefined}>
            {t('protocolStart', 'fillMyself')}
          </Button>
        </form>
      </div>
    </div>
  );
}
