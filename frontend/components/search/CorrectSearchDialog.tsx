/** Correct what was written about a search made elsewhere; only the changed fields are sent. */
import {zodResolver} from '@hookform/resolvers/zod';
import {useForm, useFormState, useWatch} from 'react-hook-form';

import {Button} from '@/components/ui/button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {Form, FormControl, FormField, FormItem, FormLabel, FormMessage} from '@/components/ui/form';
import {Input} from '@/components/ui/input';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Textarea} from '@/components/ui/textarea';
import {ApiError} from '@/integrations/api/client';
import {useCorrectSearch} from '@/hooks/search/useChangeSearch';
import {t} from '@/lib/copy';
import {
  CORRECT_FIELD_ORDER,
  correctSearchSchema,
  correctValuesOf,
  focusFirstError,
  MAX_LABEL_LENGTH,
  MAX_REASON_LENGTH,
  toSearchCorrection,
  type CorrectSearchForm,
} from '@/lib/search/searchForm';
import {changeErrorMessage} from '@/lib/search/searchErrors';
import {localToday, SEARCH_SOURCES, searchSourceLabel} from '@/lib/search/sources';
import type {SearchRow} from '@/services/searchService';

/** The field a refusal is said beside, when the server names one of these. */
function refusedField(error: unknown): 'source' | 'count' | null {
  if (!(error instanceof ApiError) || error.status !== 422) return null;
  if (error.details?.field === 'source') return 'source';
  return error.details?.field === 'reported_count' ? 'count' : null;
}

interface CorrectSearchDialogProps {
  projectId: string;
  row: SearchRow;
  open: boolean;
  onClose: () => void;
  onCloseAutoFocus: (event: Event) => void;
  onWithdraw: () => void;
}

export function CorrectSearchDialog(props: CorrectSearchDialogProps) {
  const {projectId, row, open, onClose, onCloseAutoFocus, onWithdraw} = props;
  const correct = useCorrectSearch(projectId);
  const kept = correctValuesOf(row);
  const form = useForm<CorrectSearchForm>({
    resolver: zodResolver(correctSearchSchema(kept)),
    defaultValues: kept,
    shouldFocusError: false,
  });
  const {errors} = useFormState({control: form.control});
  const values = useWatch({control: form.control}) as CorrectSearchForm;
  const unchanged = Object.keys(toSearchCorrection(values, kept)).length === 0;
  const error = correct.error && !refusedField(correct.error) ? changeErrorMessage(correct.error) : null;

  const submit = form.handleSubmit(
    (sent) => correct.mutate(
      {id: row.id, body: toSearchCorrection(sent, kept)},
      {
        onSuccess: onClose,
        onError: (refusal) => {
          const field = refusedField(refusal);
          // The only refusal of a source left after the form's own rules is PubMed's numbering.
          if (field === 'source') form.setError('source', {type: 'pubmed', message: t('search', 'correctPubmed')});
          if (field === 'count') form.setError('count', {type: 'server', message: refusal.message});
        },
      },
    ),
    focusFirstError(form, CORRECT_FIELD_ORDER),
  );

  return (
    // While the request runs the dialog stays, so a refusal is not lost.
    <Dialog open={open} onOpenChange={(next) => !next && !correct.isPending && onClose()}>
      <DialogContent size="md" onCloseAutoFocus={onCloseAutoFocus}>
        <Form {...form}>
          <form noValidate className="contents" onSubmit={(event) => void submit(event)}>
            <DialogHeader>
              <DialogTitle>{t('search', 'correctTitle')}</DialogTitle>
              <DialogDescription>{t('search', 'correctBody')}</DialogDescription>
            </DialogHeader>
            <DialogBody className="space-y-3 text-[13px]">
              <FormField
                control={form.control}
                name="source"
                render={({field}) => (
                  <FormItem>
                    <FormLabel>{t('search', 'importedFrom')}</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger ref={field.ref} size="sm">
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {SEARCH_SOURCES.map((option) => (
                          <SelectItem key={option} value={option}>
                            {searchSourceLabel(option)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {errors.source?.type === 'pubmed' && (
                <Button type="button" variant="outline" size="sm" onClick={onWithdraw}>
                  {t('search', 'withdraw')}
                </Button>
              )}
              {values.source === 'other' && (
                <div className="grid gap-3 sm:grid-cols-2">
                  <FormField
                    control={form.control}
                    name="name"
                    render={({field}) => (
                      <FormItem>
                        <FormLabel>{t('search', 'otherName')}</FormLabel>
                        <FormControl>
                          <Input
                            size="sm"
                            maxLength={MAX_LABEL_LENGTH}
                            placeholder={t('search', 'otherNamePlaceholder')}
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="kind"
                    render={({field}) => (
                      <FormItem>
                        <FormLabel>{t('search', 'kind')}</FormLabel>
                        <Select value={field.value} onValueChange={field.onChange}>
                          <FormControl>
                            <SelectTrigger ref={field.ref} size="sm">
                              <SelectValue />
                            </SelectTrigger>
                          </FormControl>
                          <SelectContent>
                            <SelectItem value="database">{t('search', 'kindDatabase')}</SelectItem>
                            <SelectItem value="register">{t('search', 'kindRegister')}</SelectItem>
                          </SelectContent>
                        </Select>
                      </FormItem>
                    )}
                  />
                </div>
              )}
              <FormField
                control={form.control}
                name="platform"
                render={({field}) => (
                  <FormItem>
                    <FormLabel>{t('search', 'platform')}</FormLabel>
                    <FormControl>
                      <Input
                        size="sm"
                        maxLength={MAX_LABEL_LENGTH}
                        placeholder={t('search', 'platformPlaceholder')}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="date"
                render={({field}) => (
                  <FormItem>
                    <FormLabel>{t('search', 'searchedOn')}</FormLabel>
                    <FormControl>
                      <Input type="date" size="sm" max={localToday()} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="query"
                render={({field}) => (
                  <FormItem>
                    <FormLabel>{t('search', 'query')}</FormLabel>
                    <FormControl>
                      <Textarea size="sm" className="min-h-24" placeholder={t('search', 'queryPlaceholder')} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="limits"
                render={({field}) => (
                  <FormItem>
                    <FormLabel>{t('search', 'limits')}</FormLabel>
                    <FormControl>
                      <Textarea
                        size="sm"
                        maxLength={MAX_REASON_LENGTH}
                        placeholder={t('search', 'limitsPlaceholder')}
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="count"
                render={({field}) => (
                  <FormItem>
                    <FormLabel>{t('search', 'logCount')}</FormLabel>
                    <FormControl>
                      {/* Text: a number input reports what it cannot read as empty, which would erase the count. */}
                      <Input inputMode="numeric" size="sm" placeholder={t('search', 'logCountPlaceholder')} {...field} />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              {error && (
                <p role="alert" className="break-words text-destructive">
                  {error}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              <Button type="button" variant="outline" size="sm" disabled={correct.isPending} onClick={onClose}>
                {t('common', 'cancel')}
              </Button>
              <Button type="submit" size="sm" disabled={unchanged || correct.isPending}>
                {t('search', 'save')}
              </Button>
            </DialogFooter>
          </form>
        </Form>
      </DialogContent>
    </Dialog>
  );
}
