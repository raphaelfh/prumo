/**
 * About section: what prumo is, how to cite it and how to help. A reading page,
 * not a settings form (design 2026-12-27 § 9). Every address that leaves the app
 * is a plain link; nothing is loaded from GitHub.
 */

import {useState, type ReactNode} from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Copy,
  LayoutTemplate,
  MessageSquare,
  MessagesSquare,
  Pencil,
  ShieldAlert,
  type LucideIcon,
} from 'lucide-react';
import {FeedbackDialog} from '@/components/feedback/FeedbackDialog';
import {Button} from '@/components/ui/button';
import {ToggleGroup, ToggleGroupItem} from '@/components/ui/toggle-group';
import {COARSE_HIT} from '@/components/ui/touch';
import {useCopyToClipboard} from '@/hooks/useCopyToClipboard';
import {citation, CONTRIBUTING_URL, DISCUSSIONS_URL, REPO_URL, type CitationFormat} from '@/lib/citation';
import {t} from '@/lib/copy';
import {cn} from '@/lib/utils';
import type {FeedbackType} from '@/types/feedback';

const FORMATS: {id: CitationFormat; label: string}[] = [
  {id: 'vancouver', label: t('about', 'formatVancouver')},
  {id: 'bibtex', label: t('about', 'formatBibtex')},
  {id: 'ris', label: t('about', 'formatRis')},
];

/** The one look of a link or row action on this page. */
const ACTION = cn(
  'relative rounded-sm font-medium text-info underline-offset-4 hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
  COARSE_HIT,
);
const ACTION_WITH_ARROW = cn(ACTION, 'inline-flex shrink-0 items-center gap-1');
const BOX = 'overflow-hidden rounded-xl border border-border bg-card';

function NewTabLink({href, className, children}: {href: string; className: string; children: ReactNode}) {
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {children}
      <span className="sr-only">, {t('about', 'opensNewTab')}</span>
    </a>
  );
}

function ExternalAction({href, children}: {href: string; children: ReactNode}) {
  return (
    <NewTabLink href={href} className={ACTION_WITH_ARROW}>
      {children}
      <ArrowUpRight className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
    </NewTabLink>
  );
}

/** `subject` completes the button's name, so that the two buttons differ to a screen reader. */
function OpenFormAction({subject, onClick}: {subject: string; onClick: () => void}) {
  return (
    <button type="button" className={ACTION_WITH_ARROW} onClick={onClick}>
      {t('about', 'openForm')}
      <span className="sr-only">: {subject}</span>
      <ArrowRight className="h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
    </button>
  );
}

/** The action sits at the right, and under the text when the page is narrow. */
function HelpRow({icon: Icon, title, text, children}: {icon: LucideIcon; title: string; text: string; children: ReactNode}) {
  return (
    <li className="flex items-start gap-3 p-4 @[32rem]/about:items-center">
      <Icon className="mt-0.5 h-5 w-5 shrink-0 text-muted-foreground @[32rem]/about:mt-0" strokeWidth={1.5} aria-hidden="true" />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2 @[32rem]/about:flex-row @[32rem]/about:items-center @[32rem]/about:justify-between">
        <div className="min-w-0">
          <p className="font-semibold text-foreground">{title}</p>
          <p className="text-muted-foreground">{text}</p>
        </div>
        {children}
      </div>
    </li>
  );
}

function Section({title, intro, children}: {title: string; intro: string; children: ReactNode}) {
  return (
    <section className="space-y-4">
      <div className="space-y-1">
        <h2 className="text-lg font-semibold text-foreground">{title}</h2>
        <p className="text-muted-foreground">{intro}</p>
      </div>
      {children}
    </section>
  );
}

function CitationBox() {
  const [format, setFormat] = useState<CitationFormat>('vancouver');
  // The day the person opened the page.
  const [accessed] = useState(() => new Date());
  const {copied, copy} = useCopyToClipboard();
  const text = citation(format, accessed);

  return (
    <div className={cn(BOX, 'flex flex-col items-start gap-4 p-4')}>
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
      <p className={cn('w-full whitespace-pre-wrap break-words text-base text-foreground', format !== 'vancouver' && 'font-mono')}>
        {text}
      </p>
      <Button type="button" size="default" onClick={() => copy(text)} aria-label={t('about', 'copyCitation')}>
        <Copy strokeWidth={1.5} aria-hidden="true" />
        {copied ? t('about', 'copied') : t('about', 'copyCitation')}
      </Button>
      {/* The button keeps its name; the swap to "Copied" is announced here. */}
      <span role="status" aria-live="polite" className="sr-only">
        {copied ? t('about', 'copied') : ''}
      </span>
    </div>
  );
}

export function AboutSection() {
  const [form, setForm] = useState<FeedbackType | null>(null);

  return (
    <div className="@container/about mx-auto w-full max-w-[40rem] space-y-10 px-2 py-6 text-sm">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t('about', 'aboutTitle')}</h1>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
          <span>{t('about', 'aboutText')}</span>
          <ExternalAction href={REPO_URL}>{t('about', 'viewCode')}</ExternalAction>
        </p>
      </header>

      <Section title={t('about', 'citeTitle')} intro={t('about', 'citeIntro')}>
        <CitationBox />
      </Section>

      <Section title={t('about', 'helpTitle')} intro={t('about', 'helpIntro')}>
        <div className="space-y-2">
          <h3 className="font-medium text-muted-foreground">{t('about', 'hereTitle')}</h3>
          <ul className={cn(BOX, 'divide-y divide-border')}>
            <HelpRow icon={MessageSquare} title={t('about', 'reportLabel')} text={t('about', 'reportText')}>
              <OpenFormAction subject={t('about', 'reportLabel')} onClick={() => setForm('bug')} />
            </HelpRow>
            <HelpRow icon={LayoutTemplate} title={t('about', 'templateLabel')} text={t('about', 'templateText')}>
              <OpenFormAction subject={t('about', 'templateLabel')} onClick={() => setForm('suggestion')} />
            </HelpRow>
          </ul>
        </div>

        <div className="space-y-2">
          <h3 className="font-medium text-muted-foreground">{t('about', 'githubTitle')}</h3>
          <div className={BOX}>
            <p className="flex gap-3 border-b border-border bg-warning/10 px-4 py-3 text-warning">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" strokeWidth={1.5} aria-hidden="true" />
              <span>
                <strong className="font-semibold">{t('about', 'publicTitle')}</strong> {t('about', 'publicWarning')}
              </span>
            </p>
            <ul className="divide-y divide-border">
              <HelpRow icon={Pencil} title={t('about', 'codeLabel')} text={t('about', 'codeText')}>
                <ExternalAction href={CONTRIBUTING_URL}>{t('about', 'readGuide')}</ExternalAction>
              </HelpRow>
              <HelpRow icon={MessagesSquare} title={t('about', 'discussLabel')} text={t('about', 'discussText')}>
                <ExternalAction href={DISCUSSIONS_URL}>{t('about', 'discussions')}</ExternalAction>
              </HelpRow>
            </ul>
          </div>
        </div>
      </Section>

      <p className="text-muted-foreground">
        {t('about', 'starBefore')}
        <NewTabLink href={REPO_URL} className={cn(ACTION, 'underline')}>{t('about', 'starLink')}</NewTabLink>
        {t('about', 'starAfter')}
      </p>

      {form && <FeedbackDialog open initialType={form} onOpenChange={() => setForm(null)} />}
    </div>
  );
}
