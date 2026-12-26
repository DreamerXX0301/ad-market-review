import {
  intradayReadingSections,
  type IntradayReadingKey,
} from "../market/intradayReadingNavigation";
import { hosted } from "../../lib/deployment";
import { isCalendarDate } from "../../components/marketDate";
import { marketPageLink } from "../../components/marketViewDate";

export const groups = [
  {
    name: "复盘台",
    ids: ["market", "auction", "intraday", "noon", "emotion", "news-events"],
  },
  {
    name: "行情",
    ids: [
      "sectors",
      "indices",
      "ladder",
      "gainers",
      ...(hosted ? [] : ["stock-popularity"]),
      "dragon-tiger",
      "abnormal",
    ],
  },
  { name: "观察", ids: ["watchlist", "monitor", "core-observation", "zodiac"] },
  { name: "策略", ids: ["strategy", "tracking", "backtest"] },
  { name: "研究", ids: ["research", "topics", "ai"] },
  { name: "数据", ids: hosted ? ["data"] : ["data", "sources"] },
];

export const pageHints: Record<string, string> = {
  market: "指数、市场广度、主线与大盘回顾",
  auction: "开盘定价、竞价发现与名单",
  intraday: "全市场快照、主线档案与分歧",
  noon: "午间留档与收盘对照",
  emotion: "市场温度、连板反馈与炸板",
  "news-events": "当日消息与事件日历",
  sectors: "板块指数、历史成分与同类比较",
  rotation: "行业与概念的每日排行、连续上榜与成交占比变化",
  indices: "指数 K 线、指标与成交额",
  ladder: "连板高度、封板时间与节点",
  gainers: "区间收益与排名",
  "stock-popularity": "同花顺、东方财富与财联社小时热榜",
  "dragon-tiger": "单日、三日与席位披露",
  abnormal: "风险提示与监管名单",
  watchlist: "关注股票、划线提醒与盘后日报",
  monitor: "关注股 · 10 分钟提醒与记录",
  "core-observation": "主线追踪、观察名单、竞价与分钟留样",
  zodiac: "按观察年整理名称线索",
  strategy: "策略列表、草稿版本、运行结果、批量跟踪与价区观察",
  tracking: "跟踪轮次、策略事件与离场",
  backtest: "区间、费用与交易报告",
  research: "研究报告与历史证据",
  topics: "题材目录、成员与交并集",
  ai: "会话、附件与行情复盘",
  data: hosted ? "覆盖缺口与任务记录" : "覆盖缺口、任务与自动计划",
  sources: "来源能力、密钥与模型配置",
};

export const stages = [
  "auction",
  "0935",
  "0945",
  "1000",
  "1030",
  "1100",
  "noon",
  "1330",
  "1400",
  "1430",
  "close",
] as const;
export type Stage = (typeof stages)[number];
export function stageLabel(slot: string) {
  return slot === "auction"
    ? "竞价"
    : slot === "noon"
      ? "午评"
      : slot === "close"
        ? "收盘"
        : slot.slice(0, 2) + ":" + slot.slice(2);
}
export function stageHref(date: string, slot: Stage) {
  if (!isCalendarDate(date)) return "";
  if (slot === "close") return marketPageLink("market", date);
  if (slot === "noon" || slot === "auction") return marketPageLink(slot, date);
  return marketPageLink("intraday", date) + "&slot=" + slot;
}

export const deskPanels = {
  chart: [
    "完整看图",
    "指数 K 线、严格交易日、趋势、波浪、量价、均线、测量、图层",
  ],
  focus: ["主线复盘", "主观察与挑战者、板高和方向证据"],
  branches: ["题材与分支", "封板梯队、保留、新进与移出"],
  themes: ["跨日演变", "个股联动、五日轨迹、昨日落榜、分歧与修复"],
  height: ["市场与成员高度", "首板、二板、三板和高标"],
  compare: ["主线对照", "主观察与挑战者双栏对照"],
  ledger: ["昨日判断复核", "同轮延续、原核心风险"],
  rotation: ["补涨、补跌与轮动", "方向切换、分化与延续"],
  learning: ["错例与规则对照", "复盘学习与评价"],
  forecast: ["AI 判断复核", "实际预测与回放"],
  coverage: ["数据与来源", "指数成交额、缺口、样本和日期"],
} as const;
export type DeskPanel = keyof typeof deskPanels;
export function deskHref(date: string | undefined, panel: DeskPanel) {
  const day = date && isCalendarDate(date) ? date : undefined;
  return marketPageLink("market", day) + (day ? "&" : "?") + "panel=" + panel;
}
export function linkedPanel(hash: string, date: string) {
  const [route, query] = hash.split("?", 2);
  if (route !== "#market") return null;
  const params = new URLSearchParams(query);
  const key = params.get("panel");
  if (
    params.getAll("panel").length !== 1 ||
    params.getAll("date").length > 1 ||
    (params.has("date") && params.get("date") !== date)
  )
    return null;
  return key && Object.hasOwn(deskPanels, key) ? (key as DeskPanel) : null;
}
export function inDesk() {
  return (
    typeof document !== "undefined" &&
    document.documentElement?.dataset?.layout === "desk"
  );
}

export type Section = { title: string; description: string; node: HTMLElement };
export function collectSections(main: HTMLElement): Section[] {
  const page = main.querySelector(".workspace-page:not([hidden])");
  if (!page) return [];
  const entries: Section[] = [];
  const seen = new Set<string>();
  for (const node of page.querySelectorAll<HTMLElement>(
    "[data-desk-section], [data-intraday-reading], h2, h3, details > summary",
  )) {
    if (
      node.closest(
        '[hidden], [aria-hidden="true"], [role="dialog"], .modal-backdrop',
      ) ||
      !node.getClientRects().length
    )
      continue;
    const key = node.dataset.intradayReading;
    const section =
      key && Object.hasOwn(intradayReadingSections, key)
        ? intradayReadingSections[key as IntradayReadingKey]
        : undefined;
    if (
      !section &&
      !node.dataset.deskSection &&
      node.parentElement?.closest(
        "[data-desk-section], [data-intraday-reading]",
      )
    )
      continue;
    if (node.getBoundingClientRect().height === 0) continue;
    const label =
      node.dataset.deskSection ||
      section?.label ||
      node.querySelector("h2,h3")?.textContent ||
      node.innerText;
    const title = label?.replace(/\s+/g, " ").trim().slice(0, 50);
    if (!title || seen.has(title)) continue;
    seen.add(title);
    entries.push({
      title,
      description: node.dataset.deskHint || section?.description || "",
      node,
    });
  }
  return entries;
}
