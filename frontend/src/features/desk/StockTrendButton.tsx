import { memo, useCallback, useState } from "react";
import { hosted } from "../../lib/deployment";
import { validTarget, type TrendTarget } from "./stockTrendTarget";

type PanelState =
  | { target: TrendTarget; Panel: typeof import("./StockTrendPanel").default }
  | "loading"
  | "error"
  | null;

/** In a list this is a button only. No quote hooks, timers or fetch on mount. */
export const StockTrendButton = memo(function StockTrendButton({
  symbol,
  name,
  date,
  through,
  alert = false,
  trigger,
  samples,
  caption = "分时",
  kind = "row",
}: TrendTarget & { caption?: string; kind?: "row" | "candle" }) {
  const [active, show] = useState<PanelState>(null);
  const dismiss = useCallback(() => show(null), []);
  const target = { symbol, name, date, through, alert, trigger, samples };
  if (hosted || !validTarget(target)) return null;
  const text =
    (name || symbol) +
    (date ? " · " + date : "") +
    (through ? " 至 " + through : "") +
    (samples ? " 留样回放" : " 分时");
  return (
    <>
      <button
        type="button"
        className="stock-trend-open"
        data-place={kind}
        aria-busy={active === "loading"}
        aria-haspopup="dialog"
        aria-label={text}
        title={
          (kind === "candle" ? "点日 K 固定日期，再查看 " : "查看 ") + text
        }
        onClick={async (e) => {
          e.stopPropagation();
          if (active === "loading" || document.hidden) return;
          show("loading");
          try {
            const { default: Panel } = await import("./StockTrendPanel");
            show(document.hidden ? null : { target, Panel });
          } catch {
            show("error");
          }
        }}
      >
        {active === "loading" ? "打开中…" : caption}
      </button>
      {active === "error" && (
        <small role="status">分时面板未能加载，请重试</small>
      )}
      {active && typeof active === "object" && (
        <active.Panel target={active.target} close={dismiss} />
      )}
    </>
  );
});
