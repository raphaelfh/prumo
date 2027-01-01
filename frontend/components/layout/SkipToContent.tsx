/**
 * The first Tab stop of a shell: past the sidebar and the header, to the page. Seen only while it
 * has the focus. It moves the focus itself, because a `#` address would be a step in the history.
 */
import {focusableUntilBlur} from '@/lib/dialogOpener';
import {t} from '@/lib/copy';

/** The id of the `<main>` it goes to. */
export const CONTENT_ID = 'content';

export function SkipToContent() {
  return (
    <a
      href={`#${CONTENT_ID}`}
      onClick={(event) => {
        event.preventDefault();
        focusableUntilBlur(document.getElementById(CONTENT_ID))?.focus();
      }}
      className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-2 focus:z-50 focus:rounded-md focus:border focus:border-border focus:bg-popover focus:px-3 focus:py-1.5 focus:text-[13px] focus:font-medium focus:text-foreground focus:shadow-md focus:outline-hidden focus:ring-2 focus:ring-ring print:hidden"
    >
      {t('layout', 'skipToContent')}
    </a>
  );
}
