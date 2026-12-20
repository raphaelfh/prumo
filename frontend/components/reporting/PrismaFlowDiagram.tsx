/**
 * The PRISMA 2020 flow figure as hand-built SVG. A fixed palette on a white
 * background, not theme colors: an exported file must look the same in light and
 * dark mode and in a manuscript. `role="img"` flattens the children for assistive
 * tech, so the same numbers also exist as a text alternative next to it.
 */
import {t} from '@/lib/copy';
import type {FlowBox, FlowModel} from '@/lib/reporting/flow';

const INK = '#111827';
const STROKE = '#374151';
const FILL = '#F9FAFB';
const TITLE_ID = 'prisma-flow-title';
const DESC_ID = 'prisma-flow-desc';

function arrowPoints(from: FlowBox, to: FlowBox) {
  if (from.y !== to.y) {
    return {x1: from.x + from.w / 2, y1: from.y + from.h, x2: to.x + to.w / 2, y2: to.y};
  }
  const y = from.y + from.h / 2;
  // Sideways: out of a left box towards the right, or from the right back into a left box.
  return from.x < to.x
    ? {x1: from.x + from.w, y1: y, x2: to.x, y2: to.y + to.h / 2}
    : {x1: from.x, y1: y, x2: to.x + to.w, y2: to.y + to.h / 2};
}

export function PrismaFlowDiagram({flow}: {flow: FlowModel}) {
  return (
    <svg
      role="img"
      aria-labelledby={`${TITLE_ID} ${DESC_ID}`}
      viewBox={`0 0 ${flow.width} ${flow.height}`}
      width={flow.width}
      height={flow.height}
      xmlns="http://www.w3.org/2000/svg"
      fontFamily="Arial, Helvetica, sans-serif"
      className="h-auto max-w-full"
    >
      <title id={TITLE_ID}>{t('reporting', 'diagramTitle')}</title>
      <desc id={DESC_ID}>{t('reporting', 'diagramDesc')}</desc>
      <defs>
        <marker id="prisma-arrow" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto">
          <path d="M0,0 L8,4 L0,8 z" fill={STROKE} />
        </marker>
      </defs>
      <rect width={flow.width} height={flow.height} fill="#FFFFFF" />
      {flow.arrows.map((a) => {
        const from = flow.boxes.find((b) => b.id === a.from);
        const to = flow.boxes.find((b) => b.id === a.to);
        if (!from || !to) return null;
        return (
          <line
            key={`${a.from}-${a.to}`}
            {...arrowPoints(from, to)}
            stroke={STROKE}
            strokeWidth={1.5}
            markerEnd="url(#prisma-arrow)"
          />
        );
      })}
      {flow.boxes.map((b) => (
        <g key={b.id}>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={4} fill={FILL} stroke={STROKE} strokeWidth={1.5} />
          <text x={b.x + 12} y={b.y + 22} fontSize={13} fontWeight={700} fill={INK}>
            {b.title}
          </text>
          {b.lines.map((line, i) => (
            <text key={`${i}-${line}`} x={b.x + 12} y={b.y + 22 + 16 * (i + 1)} fontSize={12} fill={INK}>
              {line}
            </text>
          ))}
        </g>
      ))}
    </svg>
  );
}
