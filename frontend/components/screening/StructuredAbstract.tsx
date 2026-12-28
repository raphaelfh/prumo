/**
 * The abstract as read for screening: labelled sections when PubMed
 * structured it, else the raw text as one paragraph.
 */
import {parseStructuredAbstract} from '@/lib/screening/abstract';

import {MarkedText} from './terms/MarkedText';

export function StructuredAbstract({
  abstract,
  labelLevel: Label = 'h3',
}: {
  abstract: string;
  /** One level under the heading that holds the abstract. */
  labelLevel?: 'h3' | 'h4';
}) {
  const sections = parseStructuredAbstract(abstract);
  if (sections === null) {
    return <p className="whitespace-pre-line leading-relaxed text-foreground"><MarkedText text={abstract} /></p>;
  }
  return (
    <div className="flex flex-col gap-3">
      {sections.map((section, index) =>
        section.label === null ? (
          <p key={index} className="leading-relaxed text-foreground">
            <MarkedText text={section.text} />
          </p>
        ) : (
          <section key={index} className="flex flex-col gap-0.5">
            <Label className="text-[13px] font-semibold uppercase tracking-wide text-muted-foreground">
              {section.label}
            </Label>
            <p className="leading-relaxed text-foreground"><MarkedText text={section.text} /></p>
          </section>
        ),
      )}
    </div>
  );
}
