import {render, screen} from '@testing-library/react';
import {describe, expect, it} from 'vitest';

import {TrafficLightPlot} from '@/components/quality/TrafficLightPlot';
import type {QualitySummaryRead} from '@/services/qualitySummaryService';

const summary = (overall: string) => ({
  domains: ['Participants', 'Analysis'], overall_labels: [overall],
  rows: [{article_id: 'a', label: 'Silva 2020', cells: [{label: 'Low', tone: 'low'}, {label: 'Low', tone: 'low'}], overalls: [{label: 'High', tone: 'high'}]}],
}) as unknown as QualitySummaryRead;

describe('TrafficLightPlot', () => {
  it.each(['Overall', 'Overall risk of bias', 'Overall concern about applicability (evaluation)'])(
    'keeps the whole name of every column inside the figure (%s)', (name) => {
      render(<TrafficLightPlot summary={summary(name)} />);
      const [x, y] = screen.getByText(name).getAttribute('transform')!.match(/translate\((\S+) (\S+)\)/)!.slice(1).map(Number);
      // 11 px letters are 5.5 px wide on average; the name goes up at 45 degrees.
      const reach = name.length * 5.5 * Math.SQRT1_2;
      const width = Number(screen.getByRole('img').getAttribute('width'));
      expect(x! + reach).toBeLessThanOrEqual(width);
      expect(y! - reach).toBeGreaterThanOrEqual(0);
    });
});
