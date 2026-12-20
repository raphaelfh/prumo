/**
 * Risk-of-bias traffic light plot: one row per report, one column per domain
 * and overall. Fixed palette on a white ground so the exported SVG reads the
 * same anywhere. Each circle carries a letter and a title, never colour alone.
 */
import {t} from '@/lib/copy';
import {TONE_FILL, TONE_LETTER, type Tone} from '@/lib/quality/tone';
import type {QualitySummaryRead} from '@/services/qualitySummaryService';

const CELL = 28;
const LEFT = 190;
const TOP = 120;
const FONT = 'system-ui, -apple-system, Segoe UI, sans-serif';
const INK = '#101828';

export function TrafficLightPlot({summary}: {summary: QualitySummaryRead}) {
  const columns = [...summary.domains, ...summary.overall_labels];
  const width = LEFT + columns.length * CELL + 20;
  const height = TOP + summary.rows.length * CELL + 12;
  const title = t('qa', 'plotTitle');
  return (
    <svg
      role="img"
      aria-label={title}
      viewBox={`0 0 ${width} ${height}`}
      width={width}
      height={height}
      fontFamily={FONT}
    >
      <title>{title}</title>
      <rect width={width} height={height} fill="#FFFFFF" />
      {columns.map((name, c) => (
        <text
          key={`${name}-${c}`}
          fontSize="11"
          fill={INK}
          transform={`translate(${LEFT + c * CELL + CELL / 2} ${TOP - 8}) rotate(-45)`}
        >
          {name}
        </text>
      ))}
      {summary.rows.map((row, r) => {
        const cy = TOP + r * CELL + CELL / 2;
        const cells = [...row.cells, ...row.overalls];
        return (
          <g key={row.article_id}>
            <text x={LEFT - 10} y={cy + 4} textAnchor="end" fontSize="12" fill={INK}>
              {row.label.length > 28 ? `${row.label.slice(0, 27)}…` : row.label}
            </text>
            {cells.map((cell, c) => {
              const tone = cell.tone as Tone;
              const cx = LEFT + c * CELL + CELL / 2;
              return (
                <g key={`${row.article_id}-${c}`}>
                  <circle cx={cx} cy={cy} r={11} fill={TONE_FILL[tone]}>
                    <title>{`${row.label}, ${columns[c] ?? ''}: ${cell.label ?? ''}`}</title>
                  </circle>
                  <text
                    x={cx}
                    y={cy + 4}
                    textAnchor="middle"
                    fontSize="11"
                    fontWeight="600"
                    fill={tone === 'none' ? INK : '#FFFFFF'}
                  >
                    {TONE_LETTER[tone]}
                  </text>
                </g>
              );
            })}
          </g>
        );
      })}
    </svg>
  );
}
