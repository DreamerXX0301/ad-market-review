import {
  maColors,
  maKinds,
  maRange,
} from "../../components/chartMaZonePresentation";
import type { Geometry, Scene } from "./studioGeometry";
import type { studioLabels } from "./studioLabels";

type Ink = { g: Geometry; overlay: NonNullable<Scene["maOverlay"]> };

// The confirmation close is the first position at which this band was known.
// The parent main-plot clip handles pan/zoom without inventing a new edge.
export function MaStudioBands({ g, overlay }: Ink) {
  return (
    <g pointerEvents="none">
      {overlay.bands.map((b) => {
        const start = g.byDate.get(b.confirmed_on);
        const end = g.byDate.get(b.end_date);
        if (
          start == null ||
          end == null ||
          start >= g.range.first + g.range.count ||
          end < g.range.first
        )
          return null;
        const x = g.x(start),
          y = g.main.y(b.high),
          bottom = g.main.y(b.low);
        const color = maColors[b.kind];
        return (
          <g
            key={b.id}
            data-ma-band={b.kind}
            data-confirmed={b.confirmed_on}
            stroke={color}
          >
            <title>
              {maKinds[b.kind] + " " + maRange(b) + " · " + b.confirmed_on}
            </title>
            {start === end ? (
              <line x1={x} x2={x} y1={y} y2={bottom} strokeWidth={3} />
            ) : (
              <rect
                x={x}
                y={y}
                width={g.x(end) - x}
                height={Math.max(0.75, bottom - y)}
                strokeDasharray={b.kind === "resistance" ? "5 3" : undefined}
                strokeWidth={1.3}
                fill={color}
                fillOpacity={0.14}
              />
            )}
          </g>
        );
      })}
    </g>
  );
}

export function MaStudioMarks({
  g,
  overlay,
  points,
}: Ink & {
  points: ReturnType<typeof studioLabels>["maPoints"];
}) {
  const focus = overlay.focus;
  return (
    <g pointerEvents="none">
      {points.map(({ day, price, color, text, x, y, label }, i) => (
        <g key={day + ":" + i} data-ma-event={day}>
          <title>{day + " · " + text + " " + price.toFixed(3)}</title>
          {label && (
            <>
              <line
                x1={x}
                y1={y}
                x2={label.x}
                y2={label.y}
                stroke={color}
                strokeDasharray="2 2"
                opacity={0.8}
              />
              <rect
                x={label.x - label.w / 2}
                y={label.y - label.h / 2}
                width={label.w}
                height={label.h}
                rx={3}
                fill={color}
              />
              <text
                x={label.x}
                y={label.y + 3.6}
                fill="#fff"
                textAnchor="middle"
                fontSize={10.5}
                fontWeight={550}
              >
                {text}
              </text>
            </>
          )}
          <path
            d={`M${x} ${y - 4.5}l4.5 4.5-4.5 4.5-4.5-4.5Z`}
            fill={color}
            stroke="var(--surface)"
            strokeWidth={1}
          />
        </g>
      ))}
      {focus?.crosses.map((p) => {
        const i = g.byDate.get(p.date);
        if (i == null || i < 1 || !(g.has(i) || g.has(i - 1))) return null;
        return (
          <circle
            key={p.fast + ":" + p.slow}
            data-ma-intersection={p.date}
            cx={g.x(i - 1 + p.fraction)}
            cy={g.main.y(p.price)}
            r={4}
            fill="var(--surface)"
            fillOpacity={0.65}
            stroke={maColors[focus.kind]}
            strokeWidth={2}
          >
            <title>{"MA" + p.fast + " × MA" + p.slow + " · " + p.date}</title>
          </circle>
        );
      })}
    </g>
  );
}
