import type { Row } from "../../lib/api";
import { Modal } from "../../components/UI";
import {
  placementLabel,
  placementTime,
} from "../market/dailyMainlinePresentation";
import { StockName } from "./DeskList";
import type { OpenStock } from "./DeskRanks";
import { Change, DataRows, DialogFoot, Note } from "./Prototype";

/** A reason group has no provider member id. Show exactly its dated, confirmed list. */
export default function LadderSamples({
  date,
  name,
  scope,
  rows,
  complete,
  related,
  onStock,
  close,
}: {
  date: string;
  name: string;
  scope: string;
  rows: Row[];
  complete: boolean;
  related?: boolean;
  onStock: OpenStock;
  close: () => void;
}) {
  return (
    <Modal
      title={name + " · " + date + " 收盘涨停"}
      onClose={close}
      wide
      escapeUnderStock
    >
      <div className="modal-body ui-view">
        <div className="stack">
          <Note warm={!complete}>
            {related
              ? "含次要来源标签，同股可关联多个方向。"
              : "按当日主归类，每股只计一次。"}
            本组已核 {rows.length}{" "}
            只，手工标注单列。此处只展示涨停样本，未推断板块成分。
            {!complete && "来源池或逐股报价有缺口，家数为已核下限。"}
          </Note>
          <DataRows
            rows={rows}
            caption={name + " · 归类涨停股"}
            rowKey={(r) => r.instrument_id}
            heads={["股票", "板高", "涨跌幅", "展示归属", "涨停原因原文"]}
            sortBy={[
              (r) => r.name,
              (r) => r.board_count,
              (r) => r.change_pct,
              (r) => r.manual_override?.name,
              (r) => r.reason,
            ]}
            cells={(r, _index, ordered) => [
              <StockName
                row={r}
                rows={[...ordered]}
                date={date}
                label={name + " · 归类涨停股"}
                scope={scope}
                onStock={onStock}
                showHeight={false}
              />,
              r.board_count === 1
                ? "首板"
                : r.board_count > 1
                  ? r.board_count + " 板"
                  : "高度待核",
              <Change value={r.change_pct} />,
              r.manual_override ? (
                <div className="stack">
                  <span>{placementLabel(r.manual_override)}</span>
                  <small>{placementTime(r.manual_override)}</small>
                </div>
              ) : (
                "当日来源"
              ),
              r.reason || "未披露",
            ]}
          />
          <DialogFoot close={close} />
        </div>
      </div>
    </Modal>
  );
}
