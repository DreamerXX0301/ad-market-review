import type { Row } from "../../lib/api";
import type { Geometry, Scale } from "./studioGeometry";

/** Only an explicit, evidenced API observation can mark the quote. Old frozen
 * charts and temporary intraday bars must not infer a state from bar height. */
export function isBreadthIce(b: Row) {
  return (
    b.breadth_ice === true &&
    !b.breadth_reason &&
    !b.noon_provisional &&
    !b.intraday_provisional &&
    Number.isInteger(b.advancers) &&
    b.advancers >= 0 &&
    Number.isInteger(b.breadth_comparable) &&
    b.breadth_comparable > 0 &&
    b.breadth_comparable >= b.advancers &&
    Number.isInteger(b.breadth_denominator) &&
    b.breadth_denominator >= b.breadth_comparable &&
    Number.isFinite(b.breadth_temperature) &&
    Number.isFinite(b.breadth_coverage_pct)
  );
}

/** Keep the dot on every qualifying session. When labels touch, favour the
 * smallest observed count, never a midpoint between unrelated dates. */
export function iceLabels(g: Geometry, s: Scale) {
  const centers: number[] = [];
  const short = s.h < 50;
  const dots = g.rows.flatMap((b, i) => {
    if (!isBreadthIce(b)) return [];
    const x = g.x(g.range.first + i);
    return [
      {
        bar: b,
        x,
        y: s.y(b.advancers),
        labelX: Math.min(g.right - 13, Math.max(g.left + 13, x)),
        labelY: Math.max(s.t + 29, s.y(b.advancers) - (short ? 5 : 8)),
        label: false,
      },
    ];
  });
  for (const dot of [...dots].sort(
    (a, b) => a.bar.advancers - b.bar.advancers,
  )) {
    if (
      g.right - g.left < 28 ||
      centers.some((x) => Math.abs(x - dot.labelX) < 32)
    )
      continue;
    centers.push(dot.labelX);
    dot.label = true;
  }
  return dots;
}

export const iceRule =
  "冰点仅描述当日沪深市场低广度。样本可比率达到 80%，且上涨少于 500 家、广度温度不高于 15 时标记。";
