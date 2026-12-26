import { ChartNoAxesCombined, Repeat2 } from "lucide-react";
import { point, toolLink, type Tool } from "./pulse/routes";

type Props = {
  tool: Tool;
  date: string;
  scope?: string;
  indexId?: string;
  slot?: string;
  compact?: boolean;
};
const indices = ["000001.SH", "399001.SZ", "399006.SZ", "000688.SH"];
export default function MarketToolEntry({
  tool,
  date,
  scope,
  indexId,
  slot,
  compact,
}: Props) {
  const review = tool === "replay";
  const name = review ? "大盘回顾" : "热点轮动";
  const Icon = review ? ChartNoAxesCombined : Repeat2;
  if (!date || (slot && point(new URLSearchParams({ slot })) === "latest"))
    return null;
  const from = slot ? "#intraday?date=" + date + "&slot=" + slot : undefined;
  return (
    <a
      className={"btn cp-open-tool" + (compact ? " small" : "")}
      href={toolLink(tool, date, {
        scope,
        slot,
        from,
        index: indexId ? String(indices.indexOf(indexId)) : undefined,
      })}
      title={
        review
          ? slot
            ? "仅回放到所选时点"
            : "查看指数、题材和涨跌分布"
          : "按交易日比较行业与概念的强弱和成交变化"
      }
    >
      <Icon size={15} />
      {name}
    </a>
  );
}
