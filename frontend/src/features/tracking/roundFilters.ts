import type { Row } from "../../lib/api";
import { trackingPriceContext } from "./trackingPricePresentation";

export type ChangeFilter = {
  measure: "day" | "tracking";
  op: ">" | ">=" | "<" | "<=";
  value: number;
};
export type RoundFilters = { change?: ChangeFilter; pending?: true };
export type FilterIntent = RoundFilters & {
  kind?: "industry" | "concept";
  triggered?: true;
};

export function changeLabel({ measure, op, value }: ChangeFilter) {
  return (
    (measure === "day" ? "当日涨幅" : "跟踪涨幅") +
    " " +
    (op === ">=" ? "≥" : op === "<=" ? "≤" : op) +
    " " +
    value +
    "%"
  );
}

export function passesRoundFilters(row: Row, filters: RoundFilters) {
  if (filters.pending && row.policy_review_pending !== true) return false;
  if (!filters.change) return true;
  const { measure, op, value } = filters.change;
  const v =
    measure === "day" ? row.today_change_pct : trackingPriceContext(row).change;
  if (typeof v !== "number" || !Number.isFinite(v)) return false;
  switch (op) {
    case ">":
      return v > value;
    case "<":
      return v < value;
    case ">=":
      return v >= value;
    case "<=":
      return v <= value;
  }
}

const comparisons: Record<string, ChangeFilter["op"]> = {
  高于: ">",
  超过: ">",
  大于: ">",
  低于: "<",
  小于: "<",
  至少: ">=",
  不低于: ">=",
  不超过: "<=",
  至多: "<=",
  "≥": ">=",
  "≤": "<=",
  ">": ">",
  "<": "<",
  ">=": ">=",
  "<=": "<=",
};

// Full consumption only. No market queries, model requests, policy changes or review actions.
export function parseRoundFilter(
  raw: string,
  sector: boolean,
): FilterIntent | null {
  let text = raw
    .trim()
    .replace(/\s+/g, "")
    .replaceAll("％", "%")
    .replace(/[，,。]/g, "");
  if (!text || text.length > 100) return null;
  const intent: FilterIntent = {};
  const kind = text.match(/行业|概念/);
  if (kind) {
    if (!sector) return null;
    intent.kind = kind[0] === "行业" ? "industry" : "concept";
    text = text.replace(kind[0], "");
  }
  const pending = text.match(/(?:待核对|待复核|尚未核对)/);
  if (pending) {
    intent.pending = true;
    text = text.replace(pending[0], "");
  }
  const triggered = text.match(/(?:当日|今天|今日)?(?:已经|已)?触发(?:提醒)?/);
  if (triggered) {
    intent.triggered = true;
    text = text.replace(triggered[0], "");
  }
  const metric = text.match(
    /(跟踪|当日|今日|今天)(?:涨跌幅|涨幅|收益率)(?:(为正|为负|是正的|是负的)|([<>]=?|≥|≤|高于|大于|低于|小于|至少|不低于|不超过|至多|超过)(-?\d{1,5}(?:\.\d{1,6})?)%)/,
  );
  if (metric) {
    intent.change = {
      measure: metric[1] === "跟踪" ? "tracking" : "day",
      op: metric[2]
        ? metric[2].includes("正")
          ? ">"
          : "<"
        : comparisons[metric[3]],
      value: metric[2] ? 0 : Number(metric[4]),
    };
    text = text.replace(metric[0], "");
  }
  text = text.replace(
    /只看|筛选|列出|找出|仅看|里|的|并且|且|同时|轮次|跟踪中/g,
    "",
  );
  if (sector) text = text.replace("板块", "");
  else text = text.replace(/股票|个股/, "");
  return !text && Object.keys(intent).length ? intent : null;
}
