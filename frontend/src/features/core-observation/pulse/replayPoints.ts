import type { Plot } from "./Ui";
import type { Num, ReplayStock, ReplayTheme, Tick } from "./model";
import { pct } from "./model";

export function boards(h: Num, closed: boolean) {
  if (h == null || h < 1) return closed ? "已涨停" : "暂封";
  if (h === 1) return closed ? "首板" : "暂封首板";
  return closed ? h + " 连板" : "暂封 " + h + " 板";
}

export function poolLabel(t: ReplayTheme, closed: boolean) {
  if (!t.memberDate) return "名册待核";
  if (t.h == null)
    return t.seen ? "已见 " + t.seen + " 只 · 名单待核" : "封板数待核";
  return t.h + " 只" + (closed ? "涨停" : "暂封");
}

export function pointText(tick?: Tick) {
  if (!tick) return "未回放";
  if (tick.missing) return "未留档";
  const closed = tick.slot === "close";
  return (
    tick.themes
      ?.map((t) =>
        [
          t.name,
          pct(t.p),
          poolLabel(t, closed),
          ...t.stocks.map((s) => s.name + " " + boards(s.height, closed)),
        ].join(" "),
      )
      .join("，") ||
    tick.issue ||
    "未见可核对的板块封板"
  );
}

type Marker = {
  index: number;
  group: ReplayTheme;
  stock?: ReplayStock;
  priority: number;
};

function candidates(ticks: Tick[]) {
  const marks: Marker[] = [];
  // Prefer a change in the active direction or a reported multi-board name.
  // Never pick a sector just because it will be important at the close.
  ticks.forEach((tick, index) => {
    if (tick.missing) return;
    const groups = tick.themes ?? [];
    const direct = groups
      .filter((t) => t.stocks[0]?.direct && (t.stocks[0].height ?? 0) > 1)
      .sort((a, b) => (b.stocks[0].height ?? 0) - (a.stocks[0].height ?? 0))[0];
    const main = groups[0];
    const previous = ticks[index - 1]?.themes?.[0];
    const changed = main && previous && main.code !== previous.code;
    const rising = groups
      .filter((t) => (t.delta ?? 0) > 0 && (t.p ?? 0) > 0 && (t.h ?? 0) >= 2)
      .sort((a, b) => (b.delta ?? 0) - (a.delta ?? 0))[0];
    const group =
      (tick.slot === "close" && direct) || (changed && main) || rising || main;
    if (!group || group.p == null) return;
    const stock = group.stocks[0];
    const priority =
      (index === ticks.length - 1 ? 200 : index === 0 ? 90 : 0) +
      (group.h != null ? 23 : 0) +
      (changed ? 18 : 0) +
      (stock?.direct ? 10 : 0) +
      Math.min(8, Math.abs(group.delta ?? 0) * 2);
    marks.push({ index, group, stock, priority });
  });
  return marks.sort((a, b) => b.priority - a.priority || a.index - b.index);
}

export function shorten(value: string, limit: number) {
  let used = 0;
  let text = "";
  for (const c of value) {
    used += c.charCodeAt(0) > 255 ? 2 : 1.2;
    if (used > limit) {
      const base = value.replace(/[（(][^()（）]+[）)]$/, "");
      if (base && base !== value && text.startsWith(base)) return base;
      return text.replace(/[(（][^(（]*$/, "") + "…";
    }
    text += c;
  }
  return text;
}

type Box = { left: number; top: number; width: number; height: number };
type Note = Marker & Box & { cx: number; cy: number; above: boolean };

function collides(box: Box, plot: Plot) {
  // Check whole line segments in the proposed label's x range, including
  // the comparison line. A marker should never conceal a turn in the chart.
  const left = box.left - 5,
    right = box.left + box.width + 5;
  const top = box.top - 6,
    bottom = box.top + box.height + 6;
  return plot.lines.some((line) =>
    line.values.some((v, i) => {
      if (v == null) return false;
      const x = plot.x(i),
        y = plot.y(v);
      if (x >= left && x <= right && y >= top && y <= bottom) return true;
      const next = line.values[i + 1];
      if (next == null || x > right || plot.x(i + 1) < left) return false;
      const slope = (plot.y(next) - y) / (plot.x(i + 1) - x);
      const a = y + Math.max(0, left - x) * slope;
      const b = y + (Math.min(right, plot.x(i + 1)) - x) * slope;
      return Math.min(a, b) <= bottom && Math.max(a, b) >= top;
    }),
  );
}

export function placeNotes(ticks: Tick[], plot: Plot) {
  const { right, top, bottom, x, y, lines } = plot;
  const width = right < 420 ? 119 : 142,
    height = 49;
  const maxNotes = Math.min(
    5,
    Math.max(1, Math.floor((right + 6) / (width + 14))),
  );
  const keep: Note[] = [];
  // Index-only mode uses the blue price. In comparison mode follow the
  // sector series itself and leave a missing sector quote unmarked.
  const anchor = lines.at(-1);
  if (!anchor || right < width) return [];
  for (const item of candidates(ticks)) {
    if (keep.length >= maxNotes) break;
    const { index, group } = item;
    const price = anchor.values[index];
    // A comparison has just one theme. Use secondary space for real
    // changes, not repeated "pending" badges from incomplete pools.
    if (lines.length > 1 && index !== ticks.length - 1 && group.h == null)
      continue;
    if (
      price == null ||
      keep.some(
        (a) =>
          a.group.code === group.code &&
          !group.delta &&
          (lines.length === 1 ||
            (a.stock?.id === item.stock?.id && a.group.h === group.h)),
      )
    )
      continue;
    const cx = x(index),
      cy = y(price);
    // Near a steep turn an off-centre box can fit where a centred one
    // would cover the curve. Keep its stem anchored to the original tick.
    const offsets = [width / 2, 10, width - 10];
    const preferAbove = cy > (top + bottom) / 2;
    placement: for (const inset of offsets) {
      const left = Math.min(right - width, Math.max(0, cx - inset));
      if (keep.some((b) => Math.abs(left - b.left) < width + 10)) continue;
      for (const above of [preferAbove, !preferAbove]) {
        const space = above ? cy - top - height : bottom - cy - height;
        if (space < 12) continue;
        for (let d = Math.min(42, space); d < space + 12; d += 12) {
          const offset = Math.min(d, space);
          const box = {
            left,
            top: above ? cy - offset - height : cy + offset,
            width,
            height,
          };
          if (!collides(box, plot)) {
            keep.push({ ...item, ...box, cx, cy, above });
            break placement;
          }
        }
      }
    }
  }
  return keep.sort((a, b) => a.index - b.index);
}
