/** Why a form was not added: one line, or the issues the server found in a file. */
import {t} from '@/lib/copy';

export interface TemplateProblem {
  heading: 'importErrorImport' | 'importFileErrorsHeading';
  lines: string[];
  /** Issues the server capped off (spec: 20 shown, total reported). */
  hidden: number;
}

export function ImportTemplateProblem({problem}: {problem: TemplateProblem}) {
  return (
    <>
      <p className="font-medium">{t('templateConfig', problem.heading)}</p>
      <ul className="list-disc space-y-0.5 pl-4">
        {problem.lines.map((line, i) => (
          <li key={i}>{line}</li>
        ))}
      </ul>
      {problem.hidden > 0 && (
        <p>{t('templateConfig', 'importFileMoreIssues').replace('{{n}}', String(problem.hidden))}</p>
      )}
    </>
  );
}
