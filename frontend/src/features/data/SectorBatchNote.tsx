import type { Row } from "../../lib/api";
import { integer } from "../../lib/format";

export function SectorBatchNote({ report }: { report?: Row | null }) {
  const flags = report?.batch_enabled;
  if (!flags) return null;
  const state = (value: unknown) =>
    value === true ? "已开启" : value === false ? "未开启" : "待核";
  const requests = report?.grouped_request_count;
  const codes = report?.grouped_code_count;
  return (
    <p className="sub">
      同花顺板块日 K 按相同日期范围批量请求 · 首次{state(flags.initial)}，增量
      {state(flags.increment)}。
      {Number.isSafeInteger(requests) &&
      requests > 0 &&
      Number.isSafeInteger(codes) &&
      codes > 0
        ? `该观察日回执记录了 ${integer(requests)} 次批量请求，涉及 ${integer(codes)} 个板块。`
        : requests === 0
          ? "该观察日回执未使用批量请求。"
          : "该观察日暂无批量统计。"}
    </p>
  );
}
