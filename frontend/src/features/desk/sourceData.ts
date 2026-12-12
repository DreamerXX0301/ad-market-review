import type { Row } from "../../lib/api";
import {
  sourceCapabilities,
  capabilityState,
} from "../sources/sourcePresentation";

export const feedLabels = [
  ["daily", "日 K"],
  ["index", "指数"],
  ["adjustment", "复权与除权"],
  ["topics", "行业题材"],
  ["realtime", "实时行情"],
  ["minutes", "分钟 K"],
  ["level2", "五档盘口"],
  ["financial", "财务"],
  ["bulk", "全市场批量"],
] as const;
export const sourceStates = [
  ["", "全部"],
  ["verified", "本次验证可用"],
  ["denied", "接口拒绝访问"],
  ["unknown", "待核验"],
  ["unsupported", "未接入"],
] as const;
export const sourceId = (s: Row) => s.source_id || s.id;
export const sourceTitle = (s: Row) =>
  sourceId(s) === "tickflow" ? "TickFlow 账号" : s.name || sourceId(s);
export const sourceRole = (s: Row) =>
  s.sync_supported
    ? "全市场盘后同步"
    : sourceId(s) === "tickflow-public"
      ? "历史查询与交叉核对"
      : "按账号权限验证";
export function capabilityFor(s: Row, key: string): Row {
  const found = sourceCapabilities(s).filter((v) => v.key === key);
  return found.length === 1
    ? found[0]
    : {
        key,
        status: "unknown",
        reason: found.length
          ? "同项返回多个结果，需重新核验。"
          : "未返回这一能力的核验结果。",
      };
}
export function matchedFeeds(provider: Row, status: string) {
  return feedLabels.filter(
    ([key]) =>
      !status || status === capabilityState(capabilityFor(provider, key)),
  );
}
export const previewSources = import.meta.env.VITE_DESK_PREVIEW === "1";
