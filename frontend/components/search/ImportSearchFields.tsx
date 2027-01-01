/** Which search the records of an import came from: shared by the import dialogs. */
import {useId} from 'react';

import {Input} from '@/components/ui/input';
import {Label} from '@/components/ui/label';
import {Select, SelectContent, SelectItem, SelectTrigger, SelectValue} from '@/components/ui/select';
import {Textarea} from '@/components/ui/textarea';
import {t} from '@/lib/copy';
import {localToday, SEARCH_SOURCES, searchSourceLabel, type SearchDraft, MAX_QUERY_LENGTH, type SearchSource} from '@/lib/search/sources';

/** The select takes no empty value. */
const NOT_RECORDED = 'not_recorded';
/** The server's caps. */
const MAX_LABEL_LENGTH = 200;

interface ImportSearchFieldsProps {
  value: SearchDraft;
  onChange: (next: SearchDraft) => void;
  disabled?: boolean;
}

export function ImportSearchFields({value, onChange, disabled}: ImportSearchFieldsProps) {
  const id = useId();
  return (
    <div className="space-y-4">
      <div className="grid gap-2">
        <Label htmlFor={`${id}-source`}>{t('search', 'importedFrom')}</Label>
        <Select
          value={value.source === undefined ? '' : (value.source ?? NOT_RECORDED)}
          onValueChange={(next) => onChange({...value, source: next === NOT_RECORDED ? null : (next as SearchSource)})}
          disabled={disabled}
        >
          <SelectTrigger id={`${id}-source`} size="sm">
            <SelectValue placeholder={t('search', 'chooseSource')}/>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={NOT_RECORDED}>{t('search', 'notRecorded')}</SelectItem>
            {SEARCH_SOURCES.map((source) => (
              <SelectItem key={source} value={source}>
                {searchSourceLabel(source)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {value.source === 'other' && (
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor={`${id}-label`}>{t('search', 'otherName')}</Label>
            <Input
              id={`${id}-label`}
              size="sm"
              value={value.label}
              maxLength={MAX_LABEL_LENGTH}
              placeholder={t('search', 'otherNamePlaceholder')}
              onChange={(e) => onChange({...value, label: e.target.value})}
              disabled={disabled}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-kind`}>{t('search', 'kind')}</Label>
            <Select
              value={value.kind}
              onValueChange={(kind) => onChange({...value, kind: kind as SearchDraft['kind']})}
              disabled={disabled}
            >
              <SelectTrigger id={`${id}-kind`} size="sm">
                <SelectValue/>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="database">{t('search', 'kindDatabase')}</SelectItem>
                <SelectItem value="register">{t('search', 'kindRegister')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      )}

      {value.source && (
        <>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-date`}>{t('search', 'searchedOn')}</Label>
            <Input
              id={`${id}-date`}
              type="date"
              size="sm"
              value={value.searchedOn}
              max={localToday()}
              onChange={(e) => onChange({...value, searchedOn: e.target.value})}
              disabled={disabled}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor={`${id}-query`}>{t('search', 'query')}</Label>
            <Textarea
              id={`${id}-query`}
              size="sm"
              className="min-h-16"
              value={value.query}
              // The dialog says why beside its Import button.
              aria-invalid={[...value.query].length > MAX_QUERY_LENGTH}
              placeholder={t('search', 'queryPlaceholder')}
              onChange={(e) => onChange({...value, query: e.target.value})}
              disabled={disabled}
            />
          </div>
        </>
      )}
    </div>
  );
}
