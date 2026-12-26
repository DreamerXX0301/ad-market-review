import {
  clamp,
  finite,
  signalValue,
  type Geometry,
  type Scene,
} from "./studioGeometry";
import type { BoardText } from "./studioEvents";

type Box = { x: number; y: number; w: number; h: number };
type Level = Scene["lines"][number];
type Turn = Scene["wave"][number];
type Anchor = { index: number; ax: number; ay: number };
type Pin = Anchor & {
  target: number;
  x: number;
  y: number;
};
type Caption = Box & { text: string };
export type BoardMark = BoardText & {
  index: number;
  high: boolean;
  color: string;
};
type BoardLabel = BoardMark & { x: number; y: number; caption?: Caption };
type PointLabel = Caption & {
  ax: number;
  ay: number;
  high: boolean;
  extreme: boolean;
  turn?: Turn;
};
const spaced = (a: Box, b: Box) =>
  Math.abs(a.x - b.x) >= (a.w + b.w) / 2 + 3 ||
  Math.abs(a.y - b.y) >= (a.h + b.h) / 2 + 2;

// Allow for tabular digits, CJK glyphs and the text halo without reading the DOM.
export function textWidth(text: string, size: number) {
  let width = 0;
  for (const ch of text)
    width += /[ .]/.test(ch) ? 0.34 : /[0-9?]/.test(ch) ? 0.67 : 1.04;
  return Math.ceil(width * size) + 8;
}
function levelText(line: Level, short: boolean) {
  const name = line.label || line.detail.split(" · ", 1)[0];
  const compact = name.replace(/^结构失效参考$/, "失效").replace(/参考$/, "");
  const title = short && line.group === "price-volume" ? compact || name : name;
  const chars = Array.from(title);
  return (
    (chars.length > 11 ? chars.slice(0, 10).join("") + "…" : title) +
    " " +
    line.price.toFixed(2)
  );
}

/** Only labels move. Price scales, candle locations and event identities are fixed. */
export function studioLabels(
  g: Geometry,
  scene: Scene,
  detailed: boolean,
  marks: BoardMark[] = [],
) {
  const { left, right, rows, main, mainH, range } = g;
  const size = g.small ? 11 : 11.5;
  const levels = scene.lines
    .filter((l) => finite(l.price))
    .sort((a, b) => b.price - a.price);
  const turns = scene.wave.filter((t) => {
    const i = g.byDate.get(t.date);
    return i !== undefined && g.has(i);
  });
  const dense =
    g.small ||
    mainH < 225 ||
    g.gap < 8 ||
    scene.visible.size >= 6 ||
    turns.length > (right - left) / 110;
  const occupied: Box[] = [];
  const horizontal = levels.map((line) => main.y(line.price));
  const halfBody = clamp(g.gap * 0.31, 0.5, 7.5);
  const last = rows.at(-1)?.close;
  if (finite(last)) horizontal.push(main.y(last));

  // Use the same projected samples as the rendered trend segments. Nulls
  // before the start and after a crossing leave that part of the chart free.
  const trends = scene.trend.lines.filter((line) => scene.visible.has(line.id));
  if (scene.trendEvents)
    scene.trend.events.forEach((event, i) => {
      if (scene.visible.has("trend-event:" + i)) trends.push(event.line);
    });
  const bars = rows.map((b, i) => {
    const temporary = b.noon_provisional || b.intraday_provisional;
    const pad = temporary ? 7 : 4;
    return {
      half: Math.max(4, halfBody + (temporary ? 4 : 1)),
      top: finite(b.high) ? main.y(b.high) - pad : Infinity,
      bottom: finite(b.low) ? main.y(b.low) + pad : -Infinity,
      curves: [
        ...scene.mas.map((n) => signalValue(b, "ma" + n)),
        ...trends.map((line) => line.values[range.first + i]),
      ]
        .filter(finite)
        .map(main.y),
    };
  });
  // Reserve the detached dot before placing prices or trend targets, including
  // when the same candle also owns a wave pivot at the true high or low.
  const boards: BoardLabel[] = marks.map((mark) => {
    const { index, high } = mark;
    const bar = bars[index];
    const x = g.x(range.first + index);
    const y =
      main.y(high ? rows[index].high : rows[index].low) + (high ? -8 : 8);
    if (high) bar.top = y - 4;
    else bar.bottom = y + 4;
    return { ...mark, x, y };
  });
  // Check just the candles beneath a proposed label, even in the all-history view.
  // Wicks and already placed labels are hard exclusions. Curves are a secondary
  // constraint so the window extrema still fit at the edges of a short pane.
  function fits(box: Box, clearLines: boolean, replacing?: Box) {
    const x1 = box.x - box.w / 2,
      x2 = box.x + box.w / 2;
    const y1 = box.y - box.h / 2,
      y2 = box.y + box.h / 2;
    if (
      x1 < left ||
      x2 > right ||
      y1 < 2 ||
      y2 > mainH - 2 ||
      occupied.some((b) => b !== replacing && !spaced(b, box))
    )
      return false;
    if (clearLines && horizontal.some((y) => y > y1 - 2 && y < y2 + 2))
      return false;
    const first = g.index(x1 - 6),
      end = g.index(x2 + 6);
    for (let i = first; i <= end; i++) {
      const bar = bars[i - range.first];
      if (!bar) continue;
      // g.index includes the space between candles. Use the actual width
      // for hard exclusions so a tall neighbour doesn't hide a short caption.
      if (
        bar.top < y2 &&
        bar.bottom > y1 &&
        Math.abs(g.x(i) - box.x) < box.w / 2 + bar.half
      )
        return false;
      if (clearLines && bar.curves.some((y) => y > y1 - 3 && y < y2 + 3))
        return false;
    }
    return true;
  }

  // Keep prices next to their own line where the left edge is clear. On a
  // crowded edge the entire key moves together into the unused top inset.
  const levelLabels: (Caption & { line: Level })[] = [];
  const boardGap = 13;
  const boardWidth = (text: string) => textWidth(text, size) - 4;
  const names = levels.map((l) => levelText(l, false));
  const width = Math.max(0, ...names.map((s) => textWidth(s, size)));
  let prev = 0;
  for (const [i, line] of levels.entries()) {
    const y = Math.max(main.y(line.price), prev + 20);
    const box = { x: left + width / 2, y, w: width, h: 17 };
    if (g.small || Math.abs(y - main.y(line.price)) > 9 || !fits(box, false))
      break;
    levelLabels.push({ ...box, text: names[i], line });
    prev = y;
  }
  const legend = levelLabels.length !== levels.length;
  let overflow = 0;
  if (legend) {
    levelLabels.length = 0;
    let x = left;
    // The top line can use the space above the price axis as well.
    const end = g.width - 5;
    const short =
      names.reduce((sum, s) => sum + textWidth(s, size) + 12, -12) > end - left;
    for (const [i, line] of levels.entries()) {
      const text = levelText(line, short),
        w = textWidth(text, size);
      const remaining = levels.length - i;
      if (x + w > end - (remaining > 1 ? 54 : 0)) {
        overflow = remaining;
        break;
      }
      levelLabels.push({ x: x + w / 2, y: 11, w, h: 17, text, line });
      x += w + (short ? 4 : 12);
    }
    if (overflow) occupied.push({ x: end - 25, y: 11, w: 50, h: 17 });
    else if (levelLabels.length && boards.length) {
      // A narrow key may be the only obstacle above a limit-up candle.
      // Use either edge, moving the entire key only if more names fit.
      const last = levelLabels.at(-1)!;
      const shift = end - (last.x + last.w / 2);
      const width = end - left - shift;
      const key = { x: left + width / 2, y: 11, w: width, h: 17 };
      const alternate = { ...key, x: key.x + shift };
      let gain = 0;
      for (const mark of boards) {
        if (!mark.high) continue;
        const caption = {
          x: mark.x,
          y: mark.y - boardGap,
          w: boardWidth(mark.short ?? mark.text),
          h: 14,
        };
        gain +=
          Number(spaced(alternate, caption)) - Number(spaced(key, caption));
      }
      if (gain > 0) for (const label of levelLabels) label.x += shift;
    }
  }
  occupied.push(...levelLabels);

  // A board event is a dated fact. Reserve its short name before placing
  // extrema, trend numbers or wave labels. Curves can pass under the text
  // halo if needed, but no label can cover a wick or move to a different day.
  function boardCaption(mark: BoardLabel, text: string) {
    const w = boardWidth(text);
    const nudge = Math.max(0, Math.min(g.gap / 2 - 1, w / 2 - 5));
    for (const clear of [true, false]) {
      for (const dx of nudge >= 3 ? [0, -nudge, nudge] : [0]) {
        const x = clamp(mark.x + dx, left + w / 2, right - w / 2);
        if (g.index(x) !== range.first + mark.index) continue;
        for (let dy = boardGap; dy <= 52; dy += 3) {
          const y = mark.y + (mark.high ? -dy : dy);
          if (y < 9 || y > mainH - 9) break;
          const box = { x, y, w, h: 14, text };
          if (fits(box, clear, mark.caption)) return box;
        }
      }
    }
  }
  for (const mark of boards) {
    const short = mark.short ?? mark.text;
    mark.caption = boardCaption(mark, short);
    if (!mark.caption && mark.tiny && mark.tiny !== short)
      mark.caption = boardCaption(mark, mark.tiny);
    if (mark.caption) occupied.push(mark.caption);
  }
  // Expand only into spare space. "Detailed" must never evict a neighbour
  // that already fit in auto mode, even in a run of consecutive limit-ups.
  if (detailed) {
    for (const mark of boards) {
      if (!mark.caption || mark.caption.text === mark.text) continue;
      const full = boardCaption(mark, mark.text);
      if (full) Object.assign(mark.caption, full);
    }
  }

  function caption(
    ax: number,
    ay: number,
    high: boolean,
    text: string,
    priority: boolean,
    extreme = false,
  ) {
    const w = textWidth(text, size),
      h = 14;
    for (const clear of priority ? [true, false] : [true]) {
      for (const offset of [16, 26, 36, 48, 60]) {
        const y = clamp(
          ay + (high ? -offset : offset),
          legend && high ? 29 : 9,
          mainH - 9,
        );
        for (const dx of [0, -w / 2, w / 2]) {
          const x = clamp(ax + dx, left + w / 2, right - w / 2);
          const box = { x, y, w, h };
          if (!fits(box, clear)) continue;
          occupied.push(box);
          return { ...box, text };
        }
      }
      // A shallow pane may only have room alongside the wick, particularly
      // below a top legend. Keep the leader on the actual high/low.
      if (extreme)
        for (const d of [12, 25, 40]) {
          for (const sign of [1, -1]) {
            const x = ax + sign * (w / 2 + d);
            const y = clamp(ay, legend ? 29 : 9, mainH - 9);
            const box = { x, y, w, h };
            if (!fits(box, clear)) continue;
            occupied.push(box);
            return { ...box, text };
          }
        }
    }
  }

  const points: PointLabel[] = [];
  const covered = new Set<Turn>();
  for (const kind of ["high", "low"] as const) {
    if (scene.clean) break;
    const high = kind === "high";
    const values = rows.map((b) => b[kind]).filter(finite);
    if (!values.length) continue;
    const price = high ? Math.max(...values) : Math.min(...values);
    const i = rows.findIndex((b) => b[kind] === price);
    const turn = turns.find(
      (t) => t.date === rows[i].date && t.kind === kind && t.price === price,
    );
    const ax = g.x(range.first + i),
      ay = main.y(price);
    const word = turn && !scene.turning ? turn.label : high ? "高" : "低";
    const label = caption(
      ax,
      ay,
      high,
      word + " " + price.toFixed(2),
      true,
      true,
    );
    if (!label) continue;
    if (turn) covered.add(turn);
    points.push({ ...label, ax, ay, high, extreme: true, turn });
  }
  // Recent crossings arrive newest first. Keep their original record numbers
  // while placing adjacent targets in one row, oldest on the left.
  const pins: Pin[] = [];
  const anchors: Anchor[] = [];
  const groups: Anchor[][] = [];
  if (scene.trendEvents)
    for (const [index, event] of scene.trend.events.entries()) {
      const i = g.byDate.get(event.date);
      if (i === undefined || !g.has(i)) continue;
      const ax = g.x(i),
        ay = main.y(event.price);
      if (!finite(ay) || ay < 0 || ay > mainH) continue;
      const pin = { index, ax, ay };
      const group = groups.at(-1);
      if (group && Math.abs(group.at(-1)!.ax - ax) < 32) group.push(pin);
      else groups.push([pin]);
    }
  function pinRow(group: Anchor[], target = 24) {
    const step = target + 2;
    const w = group.length * step - 2;
    const center = (group[0].ax + group.at(-1)!.ax) / 2;
    const top = Math.min(...group.map((p) => p.ay));
    const bottom = Math.max(...group.map((p) => p.ay));
    for (const clear of [true, false]) {
      for (let d = 20; d < mainH; d += 4) {
        for (const proposed of [top - d, bottom + d]) {
          const edge = target / 2 + 2;
          if (proposed < edge - 4 || proposed > mainH - edge + 4) continue;
          const y = clamp(proposed, edge, mainH - edge);
          for (const dx of clear ? [0] : [0, -26, 26, -52, 52, -78, 78]) {
            const x = clamp(center + dx, left + w / 2, right - w / 2);
            const box = { x, y, w, h: target };
            if (!fits(box, clear)) continue;
            occupied.push(box);
            group.forEach((p, i) => {
              pins.push({
                ...p,
                target,
                x: x + ((group.length - 1) / 2 - i) * step,
                y,
              });
            });
            return;
          }
        }
      }
    }
    if (target > 20) pinRow(group, 20);
    else if (group.length > 1) group.forEach((pin) => pinRow([pin]));
    // Even very compressed history must keep a clickable point on the
    // actual event bar if no separate numbered target fits.
    else anchors.push(group[0]);
  }
  groups.forEach((group) => pinRow(group));

  const concise =
    !detailed &&
    scene.turning &&
    dense &&
    (turns.length > 6 || g.gap < 24 || mainH < 230);
  const latest = new Set<string>();
  for (const turn of turns.reverse()) {
    if (concise && latest.has(turn.kind)) continue;
    latest.add(turn.kind);
    if (covered.has(turn)) continue;
    const ax = g.x(g.byDate.get(turn.date)!),
      ay = main.y(turn.price);
    const high = turn.kind === "high";
    const name = scene.turning ? (high ? "高点" : "低点") : turn.label;
    const text = name + " " + turn.price.toFixed(2);
    const label =
      caption(ax, ay, high, text, detailed || !scene.turning) ||
      (!scene.turning && caption(ax, ay, high, name, true));
    if (label) points.push({ ...label, ax, ay, high, extreme: false, turn });
  }
  // Keep the day and price fixed. Only the caption can move or be omitted.
  const maPoints = (scene.maOverlay?.points ?? []).flatMap((point) => {
    const index = g.byDate.get(point.day);
    if (index === undefined || !g.has(index)) return [];
    const x = g.x(index),
      y = main.y(point.price);
    const label =
      caption(x, y, point.top, point.text, true) ??
      caption(x, y, !point.top, point.text, false);
    return [{ ...point, x, y, label }];
  });
  return {
    size,
    maPoints,
    dense,
    boards,
    points,
    pins,
    anchors,
    levels: levelLabels,
    legend,
    overflow,
  };
}
