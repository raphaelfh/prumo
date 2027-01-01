/**
 * The columns of the article list, one set for both kinds.
 *
 * The widths are the starting ones; the person may drag them. Title, status
 * and action fit the narrowest table (a tablet with the sidebar open); year
 * and authors join when the list itself, not the window, has room for them.
 */
import type {CSSProperties} from 'react';

export const COLUMN_WIDTHS_KEY = 'article-list-column-widths-v1';

export const DEFAULT_COLUMN_WIDTHS: Record<string, number> = {
  title: 280,
  authors: 150,
  year: 90,
  status: 148,
  actions: 80,
};

/** The list's scroller is the container these classes measure. */
export const COLUMN_CLASS = {
  authors: 'hidden @[49rem]/worklist:table-cell',
  year: 'hidden @[40rem]/worklist:table-cell',
} as const;

export type ColumnStyle = (columnId: string) => CSSProperties;

export function storedColumnWidths(): Record<string, number> {
  try {
    const stored = JSON.parse(localStorage.getItem(COLUMN_WIDTHS_KEY) ?? '{}') as Record<string, number>;
    return {...DEFAULT_COLUMN_WIDTHS, ...stored};
  } catch {
    return {...DEFAULT_COLUMN_WIDTHS};
  }
}
