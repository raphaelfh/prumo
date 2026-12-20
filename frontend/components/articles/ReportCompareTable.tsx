/** The report being linked and the chosen one side by side: title, authors, year, DOI, PMID. */
import {t} from '@/lib/copy';
import type {ReportIdentity} from '@/lib/studies';

type FieldKey = 'fieldTitle' | 'fieldAuthors' | 'fieldYear' | 'fieldDoi' | 'fieldPmid';

const FIELDS: {key: FieldKey; read: (report: ReportIdentity) => string | null}[] = [
  {key: 'fieldTitle', read: (report) => report.title},
  {key: 'fieldAuthors', read: (report) => report.authors?.join('; ') ?? null},
  {key: 'fieldYear', read: (report) => (report.year ? String(report.year) : '')},
  {key: 'fieldDoi', read: (report) => report.doi ?? ''},
  {key: 'fieldPmid', read: (report) => report.pmid ?? ''},
];

export function ReportCompareTable({current, selected}: {current: ReportIdentity; selected: ReportIdentity}) {
  const show = (value: string | null) => (value === null ? t('studies', 'notAvailable') : value || t('studies', 'noValue'));
  return (
    <table aria-label={t('studies', 'compareLabel')} className="w-full text-[13px]">
      <thead>
        <tr className="text-left text-xs text-muted-foreground">
          <th scope="col" className="sr-only">
            {t('studies', 'compareField')}
          </th>
          <th scope="col" className="font-medium">
            {t('studies', 'compareThis')}
          </th>
          <th scope="col" className="font-medium">
            {t('studies', 'compareSelected')}
          </th>
        </tr>
      </thead>
      <tbody>
        {FIELDS.map(({key, read}) => (
          <tr key={key} className="border-t border-border/30 align-top">
            <th scope="row" className="py-1 pr-2 text-left font-normal text-muted-foreground">
              {t('studies', key)}
            </th>
            <td className="py-1 pr-2">{show(read(current))}</td>
            <td className="py-1">{show(read(selected))}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
