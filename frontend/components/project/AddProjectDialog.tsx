/**
 * New project: it asks what you want to find out, and offers a draft, the empty document, or (for
 * people who already have records) a name alone. The idea is held in the start-text store under
 * `NEW_PROJECT`, so closing the dialog by any way keeps it.
 *
 * The content mounts with each opening, so it always starts at the idea.
 */
import {zodResolver} from '@hookform/resolvers/zod';
import {useEffect, useRef, useState, type RefObject} from 'react';
import {useForm, useWatch} from 'react-hook-form';
import {z} from 'zod';

import {DRAFT_LIMIT} from '@/components/protocol/draftCopy';
import {overLimit, startQuestionSchema, type StartQuestion} from '@/components/protocol/startQuestion';
import {Button} from '@/components/ui/button';
import {Dialog, DialogBody, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog';
import {Form, FormControl, FormField, FormItem, FormLabel, FormMessage} from '@/components/ui/form';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Textarea} from '@/components/ui/textarea';
import type {Creation, NewProject} from '@/hooks/useCreateProject';
import {t} from '@/lib/copy';
import {fillCopy} from '@/lib/protocol/fillCopy';
import {useLeaveGuardStore} from '@/stores/leaveGuard';
import {keepStartText, NEW_PROJECT, startTextOf, useStartText} from '@/stores/protocolStartText';

interface AddProjectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (request: NewProject) => Promise<Creation>;
  isCreating?: boolean;
  /** The button that gets the focus back: nothing here is a `DialogTrigger`. */
  opener: RefObject<HTMLButtonElement | null>;
}

export function AddProjectDialog({open, onOpenChange, onCreate, isCreating = false, opener}: AddProjectDialogProps) {
  // The Protocol page is opening and takes the focus itself. Still set when the answer arrives
  // after the dialog was closed, so it is reset on opening.
  const pageTakesFocus = useRef(false);
  const create = async (request: NewProject): Promise<Creation> => {
    const creation = await onCreate(request);
    pageTakesFocus.current = creation === 'protocolOpened';
    return creation;
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        onOpenAutoFocus={() => {
          pageTakesFocus.current = false;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // The question about unsaved edits keeps the focus; "Keep editing" then gives it to the opener.
          if (useLeaveGuardStore.getState().waiting) useLeaveGuardStore.setState({asker: opener.current});
          else if (!pageTakesFocus.current) opener.current?.focus();
        }}
      >
        <Steps create={create} isCreating={isCreating} />
      </DialogContent>
    </Dialog>
  );
}

interface StepProps {
  create: (request: NewProject) => Promise<Creation>;
  isCreating: boolean;
}

function Steps(props: StepProps) {
  const [step, setStep] = useState<'idea' | 'records'>('idea');
  // On opening, the dialog focuses its first field itself; a step reached from the other one asks.
  const [cameBack, setCameBack] = useState(false);
  if (step === 'records') {
    return (
      <RecordsStep
        {...props}
        onBack={() => {
          setCameBack(true);
          setStep('idea');
        }}
      />
    );
  }
  return <IdeaStep {...props} takeFocus={cameBack} onRecords={() => setStep('records')} />;
}

/** Said while the project is made. Always mounted, so that its words are announced. */
function CreatingLine({isCreating}: {isCreating: boolean}) {
  return (
    <p role="status" className="mt-2 text-[13px] text-muted-foreground empty:mt-0">
      {isCreating ? t('newProject', 'creating') : ''}
    </p>
  );
}

function IdeaStep({create, isCreating, takeFocus, onRecords}: StepProps & {takeFocus: boolean; onRecords: () => void}) {
  const form = useForm<StartQuestion>({
    resolver: zodResolver(startQuestionSchema),
    defaultValues: {question: startTextOf(NEW_PROJECT)},
  });
  const question = useWatch({control: form.control, name: 'question'});
  // The box shows the held text: it empties when another account takes over the tab.
  const held = useStartText(NEW_PROJECT);
  useEffect(() => {
    const shown = form.getValues('question');
    if (held !== shown && (held || shown.trim())) form.setValue('question', held, {shouldValidate: held !== ''});
  }, [held]);
  const length = question.trim().length;
  const error = length > DRAFT_LIMIT ? overLimit('draftLimit', question.length) : form.formState.errors.question?.message;

  const run = async (how: 'draft' | 'hand') => {
    if ((await create({how})) === 'failed') form.setFocus('question');
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('protocolStart', 'title')}</DialogTitle>
        <DialogDescription>{t('newProject', 'hint')}</DialogDescription>
      </DialogHeader>
      <form
        className="contents"
        onSubmit={(event) => {
          event.preventDefault();
          void form.handleSubmit(() => run('draft'))();
        }}
      >
        <DialogBody>
          <Label htmlFor="new-project-idea" className="sr-only">
            {t('protocolStart', 'label')}
          </Label>
          <Textarea
            grip={false}
            id="new-project-idea"
            autoFocus={takeFocus}
            readOnly={isCreating}
            placeholder={t('protocolStart', 'placeholder')}
            // Lower on a short screen, so the sentence under the box stays in view.
            className="min-h-28 max-h-[min(24rem,35dvh)]"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'new-project-idea-error' : undefined}
            {...form.register('question', {
              onChange: (event: {target: {value: string}}) => keepStartText(NEW_PROJECT, event.target.value),
            })}
          />
          {error && (
            <p id="new-project-idea-error" role="alert" className="mt-2 text-[13px] text-destructive">
              {error}
            </p>
          )}
          <p className="mt-2 text-xs text-muted-foreground">{t('protocolStart', 'textGoes')}</p>
          <CreatingLine isCreating={isCreating} />
        </DialogBody>
        <DialogFooter className="sm:justify-between">
          <Button type="button" size="sm" variant="ghost" disabled={isCreating} onClick={onRecords}>
            {t('newProject', 'records')}
          </Button>
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button type="button" size="sm" variant="outline" disabled={isCreating} onClick={() => void run('hand')}>
              {t('protocolStart', 'fillMyself')}
            </Button>
            <Button type="submit" size="sm" disabled={isCreating || length > DRAFT_LIMIT}>
              {t('protocolStart', 'draft')}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  );
}

const nameSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, {error: () => t('newProject', 'nameTooShort')})
    .max(100, {error: (issue) => fillCopy(t('newProject', 'nameTooLong'), {n: String(issue.input).length})}),
});
type NameForm = z.infer<typeof nameSchema>;

function RecordsStep({create, isCreating, onBack}: StepProps & {onBack: () => void}) {
  const form = useForm<NameForm>({resolver: zodResolver(nameSchema), defaultValues: {name: ''}});
  const submit = async ({name}: NameForm) => {
    if ((await create({how: 'records', name})) === 'failed') form.setFocus('name');
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t('newProject', 'recordsTitle')}</DialogTitle>
        <DialogDescription>{t('newProject', 'recordsHint')}</DialogDescription>
      </DialogHeader>
      <Form {...form}>
        <form
          className="contents"
          onSubmit={(event) => {
            event.preventDefault();
            // Enter still submits while the button is off.
            if (!isCreating) void form.handleSubmit(submit)();
          }}
        >
          <DialogBody>
            <FormField
              control={form.control}
              name="name"
              render={({field}) => (
                <FormItem>
                  <FormLabel>{t('newProject', 'nameLabel')}</FormLabel>
                  <FormControl>
                    <Input {...field} autoFocus readOnly={isCreating} placeholder={t('newProject', 'namePlaceholder')} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
            <CreatingLine isCreating={isCreating} />
          </DialogBody>
          <DialogFooter>
            <Button type="button" size="sm" variant="outline" disabled={isCreating} onClick={onBack}>
              {t('common', 'back')}
            </Button>
            <Button type="submit" size="sm" disabled={isCreating}>
              {t('newProject', 'create')}
            </Button>
          </DialogFooter>
        </form>
      </Form>
    </>
  );
}
