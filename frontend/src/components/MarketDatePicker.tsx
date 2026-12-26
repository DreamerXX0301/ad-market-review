import { ChevronLeft, ChevronRight, RotateCcw } from "lucide-react";
import { createContext, useMemo } from "react";
import DatePicker from "./DatePicker";
import { adjacentMarketDate, retainedMarketDates } from "./marketDate";
import "./MarketDatePicker.css";

export const ChartMarketDatesContext = createContext<string[]>([]);

/** Session navigation and all other date fields share one calendar panel. */
export default function MarketDatePicker({
  value,
  dates,
  onChange,
  onLatest,
  latestDate,
  fixed = false,
  scope = "market",
  dateCopy,
  headline = false,
  stepKeys = false,
}: {
  value: string;
  dates: string[];
  onChange: (date: string) => void;
  onLatest?: () => void;
  latestDate?: string;
  fixed?: boolean;
  scope?: "market" | "chart" | "news" | "popularity";
  headline?: boolean;
  stepKeys?: boolean;
  dateCopy?: { label: string; title: string; help: string };
}) {
  const retained = useMemo(() => retainedMarketDates(dates), [dates]);
  const previous = adjacentMarketDate(retained, value, -1),
    next = adjacentMarketDate(retained, value, 1),
    newest =
      latestDate && retained.includes(latestDate)
        ? latestDate
        : retained.at(-1) || "";
  const chart = scope === "chart";
  const news = scope === "news" || scope === "popularity";
  return (
    <div
      className={`market-date-picker${chart ? " chart-date-picker" : ""}`}
      role={chart ? "group" : undefined}
      aria-label={chart ? "切换图表交易日" : undefined}
      onKeyDown={(event) => {
        if (
          !stepKeys ||
          !["ArrowLeft", "ArrowRight"].includes(event.key) ||
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          !event.currentTarget.contains(event.target as Node) ||
          event.currentTarget.querySelector(".date-picker-trigger.is-open")
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        const day = event.key === "ArrowLeft" ? previous : next;
        if (!day || event.repeat) return;
        // Keep focus on the date, even when the pressed step becomes disabled.
        event.currentTarget
          .querySelector<HTMLButtonElement>(".date-picker-trigger")
          ?.focus({ preventScroll: true });
        onChange(day);
      }}
    >
      <button
        type="button"
        className="market-date-step"
        aria-label={
          news ? "前一观察日" : chart ? "图表前一交易日" : "前一交易日"
        }
        title={
          news
            ? previous
              ? "前一观察日 " + previous
              : "没有更早的可选日期"
            : previous
              ? `前一交易日 ${previous}`
              : retained.includes(value)
                ? "已到最早留存交易日"
                : "当前日期不在可选交易日内"
        }
        disabled={!previous}
        onClick={() => previous && onChange(previous)}
      >
        <ChevronLeft size={14} />
      </button>
      <DatePicker
        value={value}
        displayValue={headline ? value.replaceAll("-", ".") : undefined}
        allowedDates={retained}
        onChange={onChange}
        compact
        ariaLabel={dateCopy?.label ?? (chart ? "图表观察日期" : "盘面观察日期")}
        title={dateCopy?.title ?? (chart ? "跳转图表日期" : "盘面观察日")}
        help={
          dateCopy?.help ??
          (chart
            ? "选择已发布交易日，仅切换当前图表"
            : "仅改变盘面研究，策略与跟踪保持独立")
        }
        shortcut={{ label: news ? "回到今天" : "回到最新", date: newest }}
        onShortcut={onLatest}
        shortcutActive={fixed}
        selectCurrent
      />
      <button
        type="button"
        className="market-date-step"
        aria-label={
          news ? "后一观察日" : chart ? "图表后一交易日" : "后一交易日"
        }
        title={
          news
            ? next
              ? "后一观察日 " + next
              : "没有更晚的可选日期"
            : next
              ? `后一交易日 ${next}`
              : retained.includes(value)
                ? "已到最新留存交易日"
                : "当前日期不在可选交易日内"
        }
        disabled={!next}
        onClick={() => next && onChange(next)}
      >
        <ChevronRight size={14} />
      </button>
      <button
        type="button"
        className="market-date-step market-date-latest"
        aria-label={
          news
            ? scope === "popularity"
              ? "热榜回到今天"
              : "消息回到今天"
            : chart
              ? "图表回到最新交易日"
              : "回到最新交易日"
        }
        title={
          news
            ? "回到今天 " + newest
            : newest
              ? `回到最新交易日 ${newest}`
              : "暂无已留存交易日"
        }
        disabled={!newest || (value === newest && !fixed)}
        onClick={() => newest && (onLatest ? onLatest() : onChange(newest))}
      >
        <RotateCcw size={13} />
      </button>
    </div>
  );
}
