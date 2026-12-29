/**
 * The abstract as read for screening: labelled sections when PubMed
 * structured it, else the raw text as one paragraph.
 */
import type {ReactNode} from 'react';

import {parseStructuredAbstract} from '@/lib/screening/abstract';

interface StructuredAbstractProps {
  abstract: string;
  /** One level under the heading that holds the abstract. */
  labelLevel?: 'h3' | 'h4';
  /** Draws the text of a section, never its label; `earlier`: the texts of the sections before it; `start`: its place in the abstract. */
  renderText?: (text: string, earlier: readonly string[], start: number) => ReactNode;
}

const asSent = (text: string): ReactNode => text;

export function StructuredAbstract({
  abstract,
  labelLevel: Label = 'h3',
  renderText = asSent,
}: StructuredAbstractProps) {
  const sections = parseStructuredAbstract(abstract);
  if (sections === null) {
    return <p className="whitespace-pre-line leading-relaxed text-foreground">{renderText(abstract, [], 0)}</p>;
  }
  const texts = sections.map(({text}) => text);
  return (
    <div className="flex flex-col gap-3">
      {sections.map((section, index) =>
        section.label === null ? (
          <p key={index} className="leading-relaxed text-foreground">
            {renderText(section.text, texts.slice(0, index), section.start)}
          </p>
        ) : (
          <section key={index} className="flex flex-col gap-0.5">
            <Label className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
              {section.label}
            </Label>
            <p className="leading-relaxed text-foreground">{renderText(section.text, texts.slice(0, index), section.start)}</p>
          </section>
        ),
      )}
    </div>
  );
}
