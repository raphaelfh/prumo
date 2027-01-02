/**
 * Log a search made elsewhere: what was searched, what came of it, and the guide
 * to bring its files. A search with files is made by the first file's import.
 */
import {useEffect, useId, useRef} from 'react';
import {useFormState, useWatch, type UseFormReturn} from 'react-hook-form';

import {SourceGuide} from '@/components/search/SourceGuide';
import {Button} from '@/components/ui/button';
import {Checkbox} from '@/components/ui/checkbox';
import {Form, FormControl, FormField, FormItem, FormLabel, FormMessage} from '@/components/ui/form';
import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {RadioGroup, RadioGroupItem} from '@/components/ui/radio-group';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Textarea} from '@/components/ui/textarea';
import {TOUCH_LABEL} from '@/components/ui/touch';
import {SECTION_HEADING} from '@/components/ui/typography';
import {useLogSearch} from '@/hooks/search/useSearches';
import {t} from '@/lib/copy';
import {formatCalendarDate} from '@/lib/format-date';
import {fill} from '@/lib/reporting/fill';
import {rowStatus} from '@/lib/search/rowStatus';
import {
  focusFirstError,
  LOG_FIELD_ORDER,
  MAX_LABEL_LENGTH,
  MAX_REASON_LENGTH,
  toFileSearch,
  toSearchLog,
  type LogSearchForm,
} from '@/lib/search/searchForm';
import {isAnswerLost, searchErrorMessage} from '@/lib/search/searchErrors';
import {localToday, SEARCH_SOURCES, searchSourceLabel, type ImportSearch, type SearchSource} from '@/lib/search/sources';
import {cn} from '@/lib/utils';
import type {SearchRow} from '@/services/searchService';

const OUTCOMES = [
  ['files', 'logHasFiles'],
  ['zero', 'logZero'],
  ['notImported', 'logNotImported'],
] as const;

interface LogSearchPanelProps {
  projectId: string;
  form: UseFormReturn<LogSearchForm>;
  /** The search the first file made. */
  saved: {id: string; source: SearchSource; name: string; searchedOn: string} | null;
  savedRow: SearchRow | undefined;
  /** A file's answer was lost: whether the list has been read since. */
  lost: 'reading' | 'read' | null;
  onLogged: (searchId: string) => void;
  onAddFile: (forSearch: {search: ImportSearch; name: string; searchedOn: string}, opener: HTMLElement | null) => void;
  onPaste: () => void;
  onSearchRegister: () => void;
  onClose: () => void;
}

export function LogSearchPanel(props: LogSearchPanelProps) {
  const {form, saved, onClose, onPaste, onSearchRegister} = props;
  const id = useId();
  const source = useWatch({control: form.control, name: 'source'});

  return (
    <section aria-labelledby={`${id}-title`} className="@container space-y-3 border-b border-border/40 pb-3">
      <div className="flex max-w-[36em] items-center justify-between gap-3">
        <h2
          id={`${id}-title`}
          // Takes the focus when the file dialog closes on a button that is no longer there.
          data-log-heading
          tabIndex={-1}
          className={cn(SECTION_HEADING, 'focus-visible:outline-2 focus-visible:outline-ring')}
        >
          {t('search', 'logOpen')}
        </h2>
        <Button variant="ghost" size="sm" onClick={onClose}>
          {t('common', 'close')}
        </Button>
      </div>
      <div className="grid items-start gap-4 @[42rem]:grid-cols-2">
        {saved ? <Saved {...props} saved={saved} /> : <Fields {...props} />}
        {source !== '' && <SourceGuide source={source} onPaste={onPaste} onSearchRegister={onSearchRegister} />}
      </div>
    </section>
  );
}

/** The search is made: what is in, and the next file while some are missing. */
function Saved({saved, savedRow, onAddFile}: LogSearchPanelProps & {saved: NonNullable<LogSearchPanelProps['saved']>}) {
  const complete = savedRow?.reported_count != null && savedRow.imported >= savedRow.reported_count;
  return (
    <div className="max-w-[36em] space-y-2">
      <p>{fill(t('search', 'forSearch'), {source: saved.name, date: formatCalendarDate(saved.searchedOn)})}</p>
      {savedRow && <p role="status">{rowStatus(savedRow).text}</p>}
      {!complete && (
        <Button
          size="sm"
          onClick={(event) =>
            onAddFile(
              {search: {id: saved.id, source: saved.source}, name: saved.name, searchedOn: saved.searchedOn},
              event.currentTarget,
            )
          }
        >
          {t('search', 'addAnotherFile')}
        </Button>
      )}
    </div>
  );
}

function Fields({projectId, form, lost, onLogged, onAddFile}: LogSearchPanelProps) {
  const id = useId();
  // Through the field's ref, which a refused submit uses too.
  useEffect(() => form.setFocus('source'), [form]);
  const save = useLogSearch(projectId);
  const [source, outcome, notKept] = useWatch({control: form.control, name: ['source', 'outcome', 'notKept']});
  const {isSubmitting} = useFormState({control: form.control});

  const submit = form.handleSubmit((values, event) => {
    if (values.outcome === 'files') {
      const search = toFileSearch(values);
      onAddFile(
        {
          search,
          name: searchSourceLabel(values.source as SearchSource, search.source_label),
          searchedOn: values.date,
        },
        (event?.nativeEvent as SubmitEvent | undefined)?.submitter ?? null,
      );
    } else {
      save.mutate(toSearchLog(values), {onSuccess: (search) => onLogged(search.id)});
    }
  }, focusFirstError(form, LOG_FIELD_ORDER));
  const busy = isSubmitting || save.isPending;
  // Once the list is read after a lost answer, it may show the search.
  const lostText = lost && t('search', lost === 'read' ? 'errLostCheck' : 'errLost');
  const error = save.error ? (isAnswerLost(save.error) ? t('search', 'errLostLog') : searchErrorMessage(save.error)) : lostText;

  // The browser takes the focus from what is off while the save runs.
  const sentFrom = useRef<Element | null>(null);
  useEffect(() => {
    if (save.isError && document.activeElement === document.body && sentFrom.current instanceof HTMLElement) {
      sentFrom.current.focus();
    }
  }, [save.isError]);

  const chooseSource = (next: LogSearchForm['source']) => {
    // ICTRP's export is one prumo does not read, so it starts there; leaving it takes that back.
    const current = form.getValues('outcome');
    if (next === 'ictrp' && current === '') form.setValue('outcome', 'notImported');
    else if (source === 'ictrp' && current === 'notImported' && !form.getValues('reason')) form.setValue('outcome', '');
  };

  return (
    <Form {...form}>
      <form noValidate className="max-w-[36em] space-y-3" onSubmit={(event) => {
        sentFrom.current = document.activeElement;
        void submit(event);
      }}>
        {/* The panel closes with the answer: what would be typed meanwhile would be lost. */}
        <fieldset disabled={save.isPending} className="min-w-0 space-y-3">
          <FormField
            control={form.control}
            name="source"
            render={({field}) => (
              <FormItem>
                <FormLabel>{t('search', 'importedFrom')}</FormLabel>
                <Select
                  value={field.value}
                  onValueChange={(next) => {
                    chooseSource(next as LogSearchForm['source']);
                    field.onChange(next);
                  }}
                >
                  <FormControl>
                    <SelectTrigger ref={field.ref} size="sm">
                      <SelectValue placeholder={t('search', 'logChooseSource')} />
                    </SelectTrigger>
                  </FormControl>
                  <SelectContent>
                    {SEARCH_SOURCES.map((option) => (
                      <SelectItem key={option} value={option} className="[@media(pointer:coarse)]:min-h-11">
                        {searchSourceLabel(option)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FormMessage />
              </FormItem>
            )}
          />
          {source === 'other' && (
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField
                control={form.control}
                name="name"
                render={({field}) => (
                  <FormItem>
                    <FormLabel>{t('search', 'otherName')}</FormLabel>
                    <FormControl>
                      <Input size="sm" maxLength={MAX_LABEL_LENGTH} placeholder={t('search', 'otherNamePlaceholder')} {...field} />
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
                        <SelectItem value="database" className="[@media(pointer:coarse)]:min-h-11">{t('search', 'kindDatabase')}</SelectItem>
                        <SelectItem value="register" className="[@media(pointer:coarse)]:min-h-11">{t('search', 'kindRegister')}</SelectItem>
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
            </div>
          )}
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
                <FormLabel>{t('search', 'logQueryKept')}</FormLabel>
                <FormControl>
                  <Textarea
                    size="sm"
                    className="min-h-24"
                    placeholder={t('search', 'queryPlaceholder')}
                    disabled={notKept}
                    {...field}
                  />
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="notKept"
            render={({field}) => (
              <FormItem className="flex items-center gap-2 space-y-0">
                <FormControl>
                  <Checkbox
                    checked={field.value}
                    onCheckedChange={(checked) => {
                      field.onChange(checked === true);
                      form.clearErrors('query');
                    }}
                  />
                </FormControl>
                <FormLabel className={TOUCH_LABEL}>{t('search', 'logNotKept')}</FormLabel>
              </FormItem>
            )}
          />
          <FormField
            control={form.control}
            name="outcome"
            render={({field}) => (
              <FormItem>
                <FormLabel id={`${id}-outcome`}>{t('search', 'logOutcome')}</FormLabel>
                <FormControl>
                  <RadioGroup
                    aria-labelledby={`${id}-outcome`}
                    className="[@media(pointer:coarse)]:gap-0"
                    value={field.value}
                    onValueChange={field.onChange}
                  >
                    {OUTCOMES.map(([value, label], index) => (
                      <div key={value} className="flex items-center gap-2">
                        {/* The first choice takes the focus of a refused submit. */}
                        <RadioGroupItem ref={index === 0 ? field.ref : undefined} id={`${id}-${value}`} value={value} />
                        <Label htmlFor={`${id}-${value}`} className={cn(TOUCH_LABEL, 'font-normal')}>
                          {t('search', label)}
                        </Label>
                      </div>
                    ))}
                  </RadioGroup>
                </FormControl>
                <FormMessage />
              </FormItem>
            )}
          />
          {outcome === 'notImported' && (
            <FormField
              control={form.control}
              name="reason"
              render={({field}) => (
                <FormItem>
                  <FormLabel>{t('search', 'logReason')}</FormLabel>
                  <FormControl>
                    <Textarea
                      size="sm"
                      maxLength={MAX_REASON_LENGTH}
                      placeholder={t('search', 'logReasonPlaceholder')}
                      {...field}
                    />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}
          {outcome !== 'zero' && (
            <FormField
              control={form.control}
              name="count"
              render={({field}) => (
                <FormItem>
                  <FormLabel>{t('search', 'logCount')}</FormLabel>
                  <FormControl>
                    <Input type="number" min={1} inputMode="numeric" size="sm" placeholder={t('search', 'logCountPlaceholder')} {...field} />
                  </FormControl>
                  <FormMessage />
                </FormItem>
              )}
            />
          )}
        </fieldset>
        {error && (
          <p role="alert" className="break-words text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="sm" disabled={busy || lost === 'reading'}>
          {outcome === 'files' ? t('search', 'addFile') : t('search', 'logSave')}
        </Button>
      </form>
    </Form>
  );
}
