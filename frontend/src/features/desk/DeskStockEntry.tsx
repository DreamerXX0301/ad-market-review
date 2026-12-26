import { ArrowUpRight } from "lucide-react";
import type { Row } from "../../lib/api";
import { ReplayChartButton } from "./DeskReplay";
import { stageLabel } from "./navigation";
import type { ReplayAnchor } from "./replayData";
import { ownFrame } from "./timeEvidence";
import { slotCutoff } from "./stockTrendTarget";
import { StockTrendButton } from "./StockTrendButton";
import "./DeskStockEntry.css";

/** 收盘复盘分开正式图表和原档回放，其他档位只看原始证据。 */
export function EvidenceStock({
  stock,
  at,
  selected,
  inspect,
}: {
  stock: { instrument_id: string; name: string };
  at: ReplayAnchor;
  selected: ReplayAnchor;
  inspect?: (id: string) => void;
}) {
  const id = stock.instrument_id;
  const name = stock.name || id;
  const through = slotCutoff(at.date, at.slot, at.observed_at);
  return (
    <span className="desk-stock-entry">
      {inspect ? (
        <button
          type="button"
          className="link ink"
          title={
            selected.slot === "close"
              ? id + " · 查看收盘资料"
              : id + " · 查看 " + stageLabel(selected.slot) + " 的个股留档"
          }
          onClick={() => inspect(id)}
        >
          {name}
          <ArrowUpRight size={13} aria-hidden />
        </button>
      ) : (
        name
      )}
      <ReplayChartButton
        point={at}
        selected={selected}
        id={id}
        name={name}
        compact
      />
      {through && at.snapshot_id && (
        <StockTrendButton
          symbol={id}
          name={name}
          date={at.date}
          through={through}
        />
      )}
    </span>
  );
}

/** 简报可能引用较早的档位，不能从当前页面补日期、档位或快照。 */
export function slotStockPoint(s: Row, row: Row): ReplayAnchor | null {
  const date = s.date ?? s.trade_date;
  if (
    !s.id ||
    !s.slot ||
    s.slot === "auction" ||
    s.slot === "close" ||
    !date ||
    typeof s.collected_end_at !== "string" ||
    !s.collected_end_at.startsWith(date + "T") ||
    !Number.isFinite(Date.parse(s.collected_end_at)) ||
    !ownFrame(s, s) ||
    !ownFrame(row, s)
  )
    return null;
  return {
    date,
    slot: s.slot,
    snapshot_id: s.id,
    observed_at: s.collected_end_at,
    ...(s.available_at != null && { available_at: s.available_at }),
  };
}

type StockAtSlot = { snapshot: Row; row: Row };

export function SlotChartButton({ snapshot, row }: StockAtSlot) {
  const point = slotStockPoint(snapshot, row);
  const through =
    point && slotCutoff(point.date, point.slot, point.observed_at);
  return point ? (
    <>
      <ReplayChartButton
        point={point}
        id={row.instrument_id}
        name={row.name || row.instrument_id}
        compact
      />
      {through && (
        <StockTrendButton
          symbol={row.instrument_id}
          name={row.name}
          date={point.date}
          through={through}
        />
      )}
    </>
  ) : (
    <small className="meta">原档待核</small>
  );
}

export function SlotStockName({
  snapshot,
  row,
  inspect,
}: StockAtSlot & { inspect: (row: Row) => void }) {
  return (
    <span className="desk-stock-entry">
      <button type="button" className="s-name" onClick={() => inspect(row)}>
        <b>
          {row.name || row.instrument_id}
          <ArrowUpRight size={13} aria-hidden />
        </b>
        <small className="code">{row.instrument_id}</small>
      </button>
      <SlotChartButton snapshot={snapshot} row={row} />
    </span>
  );
}
