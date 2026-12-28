/**
 * About section: what prumo is, how to cite it and how to help. Every address
 * that leaves the app is a plain link; nothing is loaded from GitHub.
 */

import {useState, type ReactNode} from 'react';
import {ArrowUpRight} from 'lucide-react';
import {FeedbackDialog} from '@/components/feedback/FeedbackDialog';
import {SettingsGroup, SettingsPage, SettingsRow} from '@/components/settings';
import {Button} from '@/components/ui/button';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {CopyBlock} from '@/components/user/CopyBlock';
import {citation, CONTRIBUTING_URL, DISCUSSIONS_URL, REPO_URL, type CitationFormat} from '@/lib/citation';
import {t} from '@/lib/copy';
import type {FeedbackType} from '@/types/feedback';

const FORMATS: {id: CitationFormat; label: string}[] = [
  {id: 'vancouver', label: t('about', 'formatVancouver')},
  {id: 'bibtex', label: t('about', 'formatBibtex')},
  {id: 'ris', label: t('about', 'formatRis')},
];

function NewTabLink({href, children}: {href: string; children: ReactNode}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-1 rounded-sm text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {children}
      <ArrowUpRight className="h-3.5 w-3.5 shrink-0" strokeWidth={1.5} aria-hidden="true" />
      <span className="sr-only">, {t('about', 'opensNewTab')}</span>
    </a>
  );
}

function ContributeRow({label, text, children}: {label: string; text: string; children: ReactNode}) {
  return (
    <SettingsRow label={label}>
      <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
        <span className="text-muted-foreground">{text}</span>
        {children}
      </div>
    </SettingsRow>
  );
}

/** `subject` completes the button's name, so that the two buttons differ to a screen reader. */
function OpenFormButton({subject, onClick}: {subject: string; onClick: () => void}) {
  return (
    <Button type="button" size="sm" variant="outline" onClick={onClick}>
      {t('about', 'openForm')}
      <span className="sr-only">: {subject}</span>
    </Button>
  );
}

export function AboutSection() {
  const [format, setFormat] = useState<CitationFormat>('vancouver');
  // The day the person opened the page.
  const [accessed] = useState(() => new Date());
  const [form, setForm] = useState<FeedbackType | null>(null);
  const formatLabel = FORMATS.find((option) => option.id === format)!.label;

  return (
    <SettingsPage>
      <SettingsGroup title={t('about', 'aboutTitle')}>
        <div className="flex flex-wrap items-center justify-between gap-2 py-1 text-[13px]">
          <p>{t('about', 'aboutText')}</p>
          <NewTabLink href={REPO_URL}>{t('about', 'viewCode')}</NewTabLink>
        </div>
      </SettingsGroup>

      <SettingsGroup title={t('about', 'citeTitle')}>
        <ToggleGroup
          type="single"
          className="flex-wrap justify-start"
          aria-label={t('about', 'citeFormatAria')}
          value={format}
          onValueChange={(v) => v && setFormat(v as CitationFormat)}
        >
          {FORMATS.map((option) => (
            <ToggleGroupItem key={option.id} value={option.id}>
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <CopyBlock label={formatLabel} code={citation(format, accessed)} prose={format === 'vancouver'} />
      </SettingsGroup>

      <SettingsGroup title={t('about', 'contributeTitle')}>
        <ContributeRow label={t('about', 'reportLabel')} text={t('about', 'reportText')}>
          <OpenFormButton subject={t('about', 'reportLabel')} onClick={() => setForm('bug')} />
        </ContributeRow>
        <ContributeRow label={t('about', 'templateLabel')} text={t('about', 'templateText')}>
          <OpenFormButton subject={t('about', 'templateLabel')} onClick={() => setForm('suggestion')} />
        </ContributeRow>
        <ContributeRow label={t('about', 'codeLabel')} text={t('about', 'codeText')}>
          <NewTabLink href={CONTRIBUTING_URL}>{t('about', 'readGuide')}</NewTabLink>
        </ContributeRow>
        <ContributeRow label={t('about', 'discussLabel')} text={t('about', 'discussText')}>
          <NewTabLink href={DISCUSSIONS_URL}>{t('about', 'discussions')}</NewTabLink>
        </ContributeRow>
        <div className="space-y-1 pt-3 text-[13px] text-muted-foreground">
          <p>{t('about', 'publicWarning')}</p>
          <p>
            {t('about', 'starBefore')}
            <NewTabLink href={REPO_URL}>{t('about', 'starLink')}</NewTabLink>
            {t('about', 'starAfter')}
          </p>
        </div>
      </SettingsGroup>

      {form && <FeedbackDialog open initialType={form} onOpenChange={() => setForm(null)} />}
    </SettingsPage>
  );
}
