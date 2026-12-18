import { useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, GitBranch, History, TriangleAlert } from "lucide-react";
import ReviewStock, { type StockProps } from "./ReviewStock";
import ReviewThemeHistory, { PastThemes } from "./ReviewThemeHistory";
import { useThemeHistory } from "./themeHistoryData";
import { setLinkedTheme } from "./reviewNavigation";
import {
  placementLabel,
  placementTime,
  validManualOverride,
} from "./dailyMainlinePresentation";
import type { ManualTopicOverride } from "./TopicAdjustmentDialog";
import "./ReviewThemes.css";

type Point = {
  date: string;
  slot: string;
  snapshot_id: string;
  available_at?: string | null;
};
type Stock = {
  manual_override?: ManualTopicOverride;
  instrument_id: string;
  state?: "unknown" | "normal" | "limit_down";
  name: string;
  height: number | null;
  prior_height: number | null;
  change_pct: number | null;
  reason: string | null;
};
type Amounts = { prior_amount: number; amount: number };
type Branch = {
  turnover?: Amounts & { prior_pct: number; pct: number };
  key: string;
  name: string;
  sealed: number;
  prior: number | null;
  first: number;
  second: number;
  high: number;
  added: number | null;
  kept: number | null;
  lost: number | null;
  stocks: Stock[];
  more_stocks?: Stock[];
};
type Theme = {
  adjusted?: boolean;
  manual_count?: number;
  turnover?: (Amounts & { basis: string; members: number }) | null;
  key: string;
  name: string;
  basis: string;
  status: string;
  tone: "up" | "down" | "mixed" | "watch";
  headline: string;
  caution: string;
  sealed: number;
  prior: number | null;
  highest: number;
  branches: Branch[];
  evidence: string[];
  dropped: Stock[];
};
export type ThemeData = {
  point: Point;
  state: "available" | "empty" | "unknown";
  reason: string | null;
  previous: Point | null;
  baseline_note: string | null;
  items: Theme[];
  display_items?: Theme[];
};
type Actions = Pick<StockProps, "onStock">;

export function pendingFrontStock(stock: Stock) {
  return stock.state !== "normal" && stock.state !== "limit_down";
}

export function frontRowTitle(intraday: boolean, stocks: Stock[]) {
  if (stocks.some(pendingFrontStock))
    return intraday ? "前排本档反馈" : "前排收盘反馈";
  return intraday ? "前排本档未封" : "前排收盘未封";
}

function validPoint(at?: Point | null) {
  return [at?.date, at?.slot, at?.snapshot_id, at?.available_at].every(
    (key) => typeof key === "string" && key.length > 0,
  );
}

function validStocks(rows: Stock[]) {
  return (
    Array.isArray(rows) &&
    rows.every(
      (row) =>
        typeof row?.instrument_id === "string" &&
        typeof row.name === "string" &&
        (row.reason == null || typeof row.reason === "string"),
    )
  );
}

function validTheme(item: Theme, date: string) {
  if (
    !Array.isArray(item?.branches) ||
    !validStocks(item.dropped) ||
    !Array.isArray(item.evidence) ||
    !item.evidence.every((text) => typeof text === "string")
  )
    return false;
  const seen = new Set<string>();
  let manual = 0;
  for (const branch of item.branches) {
    if (!validStocks(branch?.stocks) || !validStocks(branch.more_stocks ?? []))
      return false;
    const stocks = [...branch.stocks, ...(branch.more_stocks ?? [])];
    if (
      (item.adjusted || branch.more_stocks) &&
      stocks.length !== branch.sealed
    )
      return false;
    for (const stock of stocks) {
      if (seen.has(stock.instrument_id)) return false;
      seen.add(stock.instrument_id);
      if (stock.manual_override) {
        if (
          !item.adjusted ||
          !validManualOverride(stock.manual_override, date) ||
          stock.manual_override.effective_date !== date
        )
          return false;
        manual++;
      }
    }
  }
  return (
    !item.adjusted ||
    (item.sealed === seen.size &&
      item.manual_count === manual &&
      item.prior == null &&
      !item.turnover &&
      item.dropped.length === 0)
  );
}

export function boundThemes(data: ThemeData | undefined, point: Point) {
  const at = data?.point;
  if (
    !at ||
    !validPoint(at) ||
    at.date !== point.date ||
    at.slot !== point.slot ||
    at.snapshot_id !== point.snapshot_id ||
    at.available_at !== point.available_at ||
    (data.previous &&
      (!validPoint(data.previous) ||
        data.previous.date > point.date ||
        !Number.isFinite(Date.parse(data.previous.available_at!)) ||
        Date.parse(data.previous.available_at!) >
          Date.parse(at.available_at!))) ||
    !Array.isArray(data.items) ||
    !data.items.every((item) => !item?.adjusted && validTheme(item, point.date))
  )
    return undefined;
  if (
    data.display_items !== undefined &&
    (point.slot !== "close" ||
      !Array.isArray(data.display_items) ||
      !data.display_items.length ||
      !data.display_items.every((item) => validTheme(item, point.date)))
  )
    return {
      ...data,
      display_items: undefined,
      baseline_note: "手工归类与本档证据不一致，仅展示来源归类。",
    };
  return data;
}

function when({ date, slot }: Point) {
  const time =
    slot === "close"
      ? "收盘"
      : slot === "noon"
        ? "午评"
        : slot.slice(0, 2) + ":" + slot.slice(2);
  return date.slice(5) + " " + time;
}

function Counts({ prior, sealed }: Pick<Branch, "prior" | "sealed">) {
  return (
    <span className="theme-counts">
      {prior != null && (
        <>
          {prior} <ArrowRight size={13} aria-label="变为" />
        </>
      )}
      <b data-change={prior == null ? 0 : Math.sign(sealed - prior)}>
        {sealed}
      </b>
      只
    </span>
  );
}

function money(value: number) {
  return value >= 1e8
    ? (value / 1e8).toFixed(2) + " 亿"
    : (value / 1e4).toFixed(1) + " 万";
}

function Turnover({ value }: { value: Branch["turnover"] }) {
  if (!value) return null;
  const start = value.prior_pct.toFixed(1),
    end = value.pct.toFixed(1);
  return (
    <div
      className="theme-share"
      title={
        "累计成交额 " +
        money(value.prior_amount) +
        "元 → " +
        money(value.amount) +
        "元"
      }
    >
      成交占比 {start}% →{" "}
      <b data-change={Math.sign(Number(end) - Number(start))}>{end}%</b>
      <span> · {money(value.amount)}元</span>
    </div>
  );
}

function Ladder({
  branch,
  peak,
  showAmount,
}: {
  branch: Branch;
  peak: number;
  showAmount: boolean;
}) {
  const levels = [branch.first, branch.second, branch.high];
  return (
    <div className="theme-ladder">
      <div className="theme-track" aria-hidden>
        {levels.map((n, i) => (
          <i key={i} style={{ width: (n / peak) * 100 + "%" }} />
        ))}
      </div>
      <div className="theme-levels">
        {["首板", "二板", "三板及以上"].map((label, i) => (
          <span key={label}>
            {label} <b>{levels[i]}</b>
          </span>
        ))}
      </div>
      {showAmount && <Turnover value={branch.turnover} />}
    </div>
  );
}

function Example({
  stock,
  intraday,
  compareClose,
  onStock,
  dropped = false,
}: Actions & {
  stock: Stock;
  intraday: boolean;
  compareClose?: boolean;
  dropped?: boolean;
}) {
  const { instrument_id: code, name, height, prior_height, change_pct } = stock;
  const promoted =
    compareClose &&
    prior_height != null &&
    prior_height > 0 &&
    height === prior_height + 1;
  return (
    <ReviewStock
      code={code}
      name={name || code}
      onStock={onStock}
      intraday={intraday}
      quotes={{
        [code]: {
          state: dropped ? (stock.state ?? "unknown") : "limit_up",
          change_pct,
          board_count: height,
          reason: dropped ? stock.reason : undefined,
        },
      }}
    >
      {dropped && prior_height != null && <small>原 {prior_height} 板</small>}
      {dropped && stock.state === "normal" && <small>未封</small>}
      {dropped &&
        pendingFrontStock(stock) &&
        intraday &&
        change_pct != null &&
        change_pct >= 0 && <small>涨跌停待核</small>}
      {dropped && pendingFrontStock(stock) && stock.reason && (
        <small>{stock.reason}</small>
      )}
      {!dropped && promoted && (
        <span className="theme-promotion">{intraday ? "暂晋级" : "晋级"}</span>
      )}
    </ReviewStock>
  );
}

function ThemeBody({
  data,
  item,
  onStock,
}: Actions & {
  data: ThemeData;
  item: Theme;
}) {
  const intraday = data.point.slot !== "close";
  const previous = item.prior == null ? null : data.previous;
  const compareClose =
    previous?.slot === "close" && previous.date < data.point.date;
  const peak = Math.max(1, ...item.branches.map((b) => b.sealed));
  return (
    <div className="review-panel-card theme-panel" data-tone={item.tone}>
      <div className="theme-overview">
        <div className="theme-heading">
          <GitBranch size={18} aria-hidden />
          <strong>{item.name}</strong>
          <span className="review-panel-badge">{item.status}</span>
          <span>{item.basis}</span>
          <span>本档 {when(data.point)}</span>
        </div>
        <div className="theme-metrics">
          <span>
            {intraday ? "本档暂封" : "收盘涨停"}{" "}
            <Counts prior={previous ? item.prior : null} sealed={item.sealed} />
          </span>
          {item.highest > 0 && (
            <span>
              最高 <b>{item.highest}</b> 板
            </span>
          )}
        </div>
      </div>
      <p className="theme-headline">{item.headline}</p>
      {item.caution && (
        <p className="theme-caution">
          <TriangleAlert size={14} aria-hidden />
          {item.caution}
        </p>
      )}
      <div className="theme-reference">
        <History size={14} aria-hidden />
        {previous ? "对比 " + when(previous) : "暂无可比档"}
        {data.baseline_note && <span>{data.baseline_note}</span>}
      </div>
      {previous && item.turnover && (
        <p className="theme-base">
          成交占比按{item.turnover.basis} {item.turnover.members} 只计算，
          {intraday ? "日内累计" : "全日"}成交额{" "}
          {money(item.turnover.prior_amount)}元 → {money(item.turnover.amount)}
          元，不代表净流入。
        </p>
      )}
      <ul className="theme-branches">
        {item.branches.map((branch) => (
          <li key={branch.key}>
            <div className="theme-branch-heading">
              <strong>{branch.name}</strong>
              <Counts
                prior={previous ? branch.prior : null}
                sealed={branch.sealed}
              />
            </div>
            <Ladder
              branch={branch}
              peak={peak}
              showAmount={!!previous && !!item.turnover}
            />
            <div className="theme-flow">
              {previous && branch.prior != null ? (
                <>
                  <span>
                    新进 <b>{branch.added ?? "待核"}</b>
                  </span>
                  <span>
                    保留 <b>{branch.kept ?? "待核"}</b>
                  </span>
                  <span>
                    移出 <b>{branch.lost ?? "待核"}</b>
                  </span>
                </>
              ) : (
                "名单变化待核"
              )}
            </div>
            <div className="theme-stocks">
              {[...branch.stocks, ...(branch.more_stocks ?? [])].map(
                (stock) => (
                  <Example
                    key={stock.instrument_id}
                    stock={stock}
                    intraday={intraday}
                    compareClose={compareClose && branch.prior != null}
                    onStock={onStock}
                  />
                ),
              )}
              {!branch.stocks.length &&
                (branch.sealed ? "代表股待核" : "暂无封板")}
            </div>
          </li>
        ))}
      </ul>
      {previous && item.dropped.length > 0 && (
        <div className="theme-stocks theme-dropped">
          <strong>{frontRowTitle(intraday, item.dropped)}</strong>
          {item.dropped.map((stock) => (
            <Example
              key={stock.instrument_id}
              intraday={intraday}
              stock={stock}
              dropped
              onStock={onStock}
            />
          ))}
        </div>
      )}
      <details className="theme-proof">
        <summary>查看统计范围与代表股涨停原因</summary>
        {item.evidence.map((text, i) => (
          <p key={i}>{text}</p>
        ))}
        <p>
          横条按本题材封板最多的分支等比例绘制。新进、保留、移出指分支封板名单的变化，新进可能包含连板股。不同题材可能重叠，家数不能相加。
        </p>
        {intraday && <p>盘中暂封仍可能打开，收盘结果待核。</p>}
        {item.branches.flatMap((branch) =>
          [...branch.stocks, ...(branch.more_stocks ?? [])].map((stock) => (
            <div
              className="theme-reason"
              key={branch.key + "-" + stock.instrument_id}
            >
              <span>{branch.name}</span>
              <strong>{stock.name || stock.instrument_id}</strong>
              <span>
                {stock.manual_override && (
                  <>
                    {placementLabel(stock.manual_override)} ·{" "}
                    {placementTime(stock.manual_override)}
                    <br />
                  </>
                )}
                {stock.reason || "本档原因待核"}
              </span>
            </div>
          )),
        )}
      </details>
    </div>
  );
}

function ThemePicker({
  data: source,
  onStock,
  initialTheme,
}: Actions & { data: ThemeData; initialTheme?: string }) {
  const [original, showOriginal] = useState(!!initialTheme);
  const adjusted = !!source.display_items && !original;
  const data = adjusted ? { ...source, items: source.display_items! } : source;
  const [chosen, choose] = useState(initialTheme ?? data.items[0]?.key);
  const surface = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const current = surface.current?.querySelector<HTMLElement>(
      '.theme-picker button[aria-pressed="true"]',
    );
    const menu = current?.parentElement;
    if (!current || !menu || menu.scrollWidth <= menu.clientWidth) return;
    const button = current.getBoundingClientRect(),
      bounds = menu.getBoundingClientRect();
    if (button.left < bounds.left || button.right > bounds.right)
      menu.scrollLeft +=
        button.left - bounds.left - (menu.clientWidth - button.width) / 2;
  }, [chosen]);
  function setChosen(key: string) {
    choose(key);
    if (!adjusted) setLinkedTheme(data.point.date, data.point.slot, true, key);
  }
  function selectComparison(key: string) {
    setChosen(key);
    // Switching unmounts the comparison trigger. Keep the selected theme visible on narrow screens.
    requestAnimationFrame(() => {
      const active = surface.current?.querySelector<HTMLButtonElement>(
        '.theme-picker button[aria-pressed="true"], .th-yesterday button[aria-pressed="true"]',
      );
      active?.focus({ preventScroll: true });
      active?.scrollIntoView({ block: "nearest", inline: "nearest" });
      surface.current?.scrollIntoView({ block: "start" });
    });
  }
  const result = useThemeHistory(source);
  const extra =
    result.history?.items.filter(
      (t) => t.yesterday && !data.items.some((row) => row.key === t.key),
    ) ?? [];
  const followups = result.history?.followups ?? [];
  const past = adjusted ? [] : [...extra, ...followups];
  const item = data.items.find((row) => row.key === chosen);
  const selected =
    item?.key ??
    past.find((t) => t.key === chosen)?.key ??
    (!chosen ? past[0]?.key : undefined);
  const unavailable = chosen && !selected && !result.loading;
  return (
    <div className="review-themes" ref={surface}>
      {source.display_items && (
        <>
          <button
            type="button"
            className="link"
            onClick={() => {
              const next = adjusted ? source.items : source.display_items!;
              choose(
                next.find((item) => item.key === chosen)?.key ?? next[0]?.key,
              );
              showOriginal(adjusted);
            }}
          >
            {adjusted ? "查看来源归类与跨日演变" : "查看手工归类后名单"}
          </button>
          {adjusted && (
            <p className="th-note">
              含事后录入或连板沿用的展示归类。展开统计范围可核对归类日期和原因原文。
            </p>
          )}
        </>
      )}
      {data.items.length > 0 &&
        (data.items.length + past.length > 1 || !item) && (
          <div role="group" aria-label="切换题材" className="theme-picker">
            {data.items.map((row) => (
              <button
                type="button"
                key={row.key}
                data-tone={row.tone}
                onClick={() => setChosen(row.key)}
                aria-pressed={row.key === selected}
              >
                {row.name}
                <span>{row.status}</span>
              </button>
            ))}
          </div>
        )}
      {!data.items.length && (
        <p className="th-note">
          {data.reason || "本档暂未发现成组的题材响应。"}
          {data.state === "unknown" &&
            past.length > 0 &&
            " 仅复核历史入选题材。"}
        </p>
      )}
      {unavailable && (
        <p className="th-note" role="status">
          当前记录中未找到链接指定的题材。
          {data.items.length + past.length > 0 && "可切换到已核题材。"}
        </p>
      )}
      {!adjusted && (
        <>
          <PastThemes items={extra} selected={selected} change={setChosen} />
          <PastThemes
            items={followups}
            selected={selected}
            change={setChosen}
            followup
          />
          <ReviewThemeHistory
            result={result}
            selected={selected}
            change={selectComparison}
            onStock={onStock}
          />
        </>
      )}
      {item && (
        <ThemeBody key={item.key} data={data} item={item} onStock={onStock} />
      )}
    </div>
  );
}

export default function ReviewThemes({
  data,
  point,
  onStock,
  initialTheme,
}: Actions & {
  data?: ThemeData;
  point: Point;
  initialTheme?: string;
}) {
  const current = boundThemes(data, point);
  if (!current) return null;
  return (
    <ThemePicker
      key={[
        point.date,
        point.slot,
        point.snapshot_id,
        point.available_at,
        initialTheme,
      ].join("|")}
      data={
        current.state === "unknown"
          ? {
              ...current,
              reason: current.reason || "本档题材证据待核。",
              items: [],
            }
          : current
      }
      initialTheme={initialTheme}
      onStock={onStock}
    />
  );
}
