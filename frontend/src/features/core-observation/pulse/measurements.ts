import { fmt, type Num } from "./model";

export const methods = [
  ["all", "原榜全部"],
  ["focus", "每日复核"],
  ["original", "同名额原榜"],
  ["strength", "强度优先"],
  ["broad", "封板对照"],
  ["close", "收盘位置优先"],
  ["screen", "去风险标记"],
  ["third", "低波补封板"],
  ["openThird", "低波补非一字"],
  ["dual", "双条件对照"],
] as const;

export function summarize(values: (Num | undefined)[]) {
  const samples = values
    .filter((n): n is number => n != null && Number.isFinite(n))
    .sort((a, b) => a - b);
  const n = samples.length,
    i = n >> 1,
    up = samples.filter((x) => x > 0).length;
  return {
    n,
    up,
    median: n ? (samples[i] + samples[(n - 1) >> 1]) / 2 : null,
    ratio: n ? fmt((up * 100) / n, 2) + "%" : "—",
    above: samples.filter((x) => x >= 5).length,
    below: samples.filter((x) => x <= -5).length,
  };
}
export function change(to?: Num, from?: Num) {
  return to != null && from != null && from > 0 ? (to / from - 1) * 100 : null;
}
