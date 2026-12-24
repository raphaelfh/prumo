/** The height of the unmounted rows above or below a windowed list (`useRecordWindow`); a table spacer is a row with no cells. */
export function WindowSpacer({height, as: Tag}: {height: number; as: 'tr' | 'div'}) {
    if (height <= 0) return null;
    // Inline height: a measured pixel value no utility class can enumerate.
    // shrink-0: in a flex-column scroller the spacer would collapse, and the list could not scroll to its end.
    return <Tag aria-hidden="true" className="shrink-0" style={{height}} />;
}
