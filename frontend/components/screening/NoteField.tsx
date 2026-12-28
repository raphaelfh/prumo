/** The reviewer's optional note on an answer (`rationale`). The caller owns the form and the button that opens the field. */
import {zodResolver} from '@hookform/resolvers/zod';
import {useForm, type UseFormReturn} from 'react-hook-form';
import {z} from 'zod';

import {Form, FormControl, FormField, FormItem, FormLabel, FormMessage} from '@/components/ui/form';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';

/** The backend's `rationale` cap (`ScreeningDecisionCreate`). */
const NOTE_MAX = 2000;
const noteSchema = z.object({note: z.string().max(NOTE_MAX)});
type NoteValues = z.infer<typeof noteSchema>;

type DecisionNoteForm = UseFormReturn<NoteValues>;

export function useDecisionNoteForm(note = ''): DecisionNoteForm {
  return useForm<NoteValues>({resolver: zodResolver(noteSchema), defaultValues: {note}});
}

export function NoteField({
  form,
  disabled,
  autoFocus,
  onNote,
  onTyping,
}: {
  form: DecisionNoteForm;
  disabled?: boolean;
  autoFocus: boolean;
  onNote?: (note: string) => void;
  /** Whether the field has the focus. */
  onTyping?: (typing: boolean) => void;
}) {
  return (
    <Form {...form}>
      <form onSubmit={(event) => event.preventDefault()}>
        <FormField
          control={form.control}
          name="note"
          render={({field}) => (
            <FormItem>
              <FormLabel>{t('screening', 'noteLabel')}</FormLabel>
              <FormControl>
                <Textarea
                  maxLength={NOTE_MAX}
                  // An iPhone zooms the page to a smaller box.
                  className="[@media(pointer:coarse)]:text-base"
                  autoFocus={autoFocus}
                  {...field}
                  onChange={(event) => {
                    field.onChange(event);
                    onNote?.(event.target.value);
                  }}
                  onFocus={() => onTyping?.(true)}
                  onBlur={() => {
                    field.onBlur();
                    onTyping?.(false);
                  }}
                  disabled={disabled}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
      </form>
    </Form>
  );
}
