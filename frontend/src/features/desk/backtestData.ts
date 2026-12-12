import type { Row } from "../../lib/api";
import type { BacktestModel } from "../backtests/Backtests";

export const parameters: readonly [string, string, number, number, boolean?][] =
  [
    ["initial_capital", "初始资金（元）", 1000, 1e10],
    ["max_positions", "最多持仓数", 1, 20, true],
    ["position_pct", "单股目标仓位（%）", 0.1, 100],
    ["hold_days", "持有交易日", 1, 250, true],
    ["stop_loss_pct", "收盘止损（%）", 0, 99],
    ["take_profit_pct", "收盘止盈（%）", 0, 1000],
    ["commission_bps", "佣金（基点）", 0, 1000],
    ["min_commission", "最低佣金（元）", 0, 1000],
    ["sell_tax_bps", "卖出税费（基点）", 0, 1000],
    ["slippage_bps", "滑点（基点）", 0, 1000],
  ];
export const exitOptions = [0, 5, 10, 20, 30, 60, 250];
export function backtestChecks({
  availability: a,
  availabilityError,
  strategiesReady,
  chosenStrategy,
  checking,
  config,
  start,
  end,
  marketDates,
}: Pick<
  BacktestModel,
  | "availability"
  | "availabilityError"
  | "strategiesReady"
  | "chosenStrategy"
  | "checking"
  | "config"
  | "start"
  | "end"
  | "marketDates"
>) {
  const problems: string[] = [];
  if (!strategiesReady || !chosenStrategy)
    problems.push("请选择已保存的个股策略。");
  else if (checking) problems.push("正在核验信号预热和可用区间。");
  else if (!a?.available)
    problems.push(availabilityError || a?.reason || "可用性尚未确认。");
  const days = marketDates.filter((d) => d >= start && d <= end);
  if (!start || !end || start > end) problems.push("请核对起止日期。");
  else if (a?.available && (start < a.min_date || end > a.max_date))
    problems.push("所选日期超出可用区间。");
  else if (!marketDates.length) problems.push("尚未读取完整交易日历。");
  else if (!days.includes(start) || !days.includes(end))
    problems.push("起止日必须是已完成的交易日。");
  else if (days.length < (a?.min_sessions ?? 10))
    problems.push(
      "所选区间只有 " +
        days.length +
        " 个交易日，至少需要 " +
        (a?.min_sessions ?? 10) +
        " 个。",
    );
  for (const [key, name, min, max, whole] of parameters) {
    const n = config[key];
    if (
      !Number.isFinite(n) ||
      n < min ||
      n > max ||
      (whole && !Number.isInteger(n))
    )
      problems.push(
        name +
          "应在 " +
          min +
          " 至 " +
          max +
          " 之间" +
          (whole ? "，只允许整数" : "") +
          "。",
      );
  }
  if (!exitOptions.includes(config.exit_ma ?? 0))
    problems.push("退出均线超出支持范围。");
  return { problems, sessions: days.length };
}
export function ledgerOf(r: Row) {
  const trades: Row[] = r.trades ?? [],
    orders: Row[] = r.orders ?? [],
    fills: Row[] = r.fills ?? [];
  const positions: Row[] = (r.positions ?? []).filter(
    (p: Row) => !p.date || p.date === (r.end_date || r.config?.end_date),
  );
  return { trades, orders, fills, positions };
}
export const ledgerNames = [
  ["trades", "闭合交易"],
  ["orders", "委托"],
  ["fills", "成交"],
  ["positions", "期末持仓"],
] as const;
export const orderLabels: Record<string, string> = {
  filled: "已成交",
  rejected: "已拒绝",
  unexecuted: "未执行",
  not_filled: "未成交",
  pending: "待执行",
};
