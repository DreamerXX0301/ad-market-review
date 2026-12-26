import { hosted } from "../../lib/deployment";
import type { Row } from "../../lib/api";
import { Activity, RefreshCw } from "lucide-react";
import { statusText } from "../../lib/format";
import { archivedQuality, receiptTime } from "./centerData";
import { Modal } from "../../components/UI";
import { IntradayAutomationStatus } from "../market/IntradayAutomation";
import { stageHref, stages, type Stage } from "./navigation";
import { DataRows, DialogFoot, Fold, Note } from "./Prototype";
export type SlotState = {
  key: string;
  start: string;
  label: string;
  status: string;
  at?: string;
  quality?: string;
  reason?: string;
};
function slotStatus(row: SlotState) {
  if (!row.at) return row.status;
  return (
    archivedQuality(row.quality) +
    (stages.includes(row.key as Stage) ? "" : " · 旧窗口")
  );
}
export default function DeskCollection({
  date,
  view,
  slot,
  entries,
  busy,
  submitting,
  select,
  reload,
  reset,
  resetLabel,
  close,
  canReset,
  capture,
}: {
  date: string;
  view: Row | null;
  slot: string;
  entries: SlotState[];
  busy: boolean;
  submitting: boolean;
  select: (s: string) => void;
  reload: () => void;
  reset: () => void;
  resetLabel: string;
  canReset: boolean;
  close: () => void;
  capture: () => void;
}) {
  const preview = import.meta.env.VITE_DESK_PREVIEW === "1";
  const job = view?.latest_job;
  const reasons = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.reason)
      reasons.set(entry.reason, [
        ...(reasons.get(entry.reason) || []),
        entry.start,
      ]);
  }
  const retained = entries.filter((s) => s.at).length;
  return (
    <Modal title={"盘中采集与状态 · " + date} onClose={close} wide>
      <div className="modal-body ui-view">
        <div className="stack">
          <div className="spread wrap">
            <h3>各档状态与留存时间</h3>
            <div className="wrap">
              <IntradayAutomationStatus value={view?.automation} />
              {canReset && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => {
                    close();
                    reset();
                  }}
                >
                  {resetLabel}
                </button>
              )}
              <button
                type="button"
                className="btn small"
                onClick={reload}
                aria-label="刷新盘中观察状态"
              >
                <RefreshCw size={14} />
                刷新状态
              </button>
            </div>
          </div>
          {entries.length > 0 && (
            <div className="elastic">
              <span className="tag">
                已留档 {retained} / {entries.length} 档
              </span>
              <span className="sub">
                仅统计本页各档，竞价单列。留档时间按北京时间显示。
              </span>
            </div>
          )}
          {!!reasons.size && (
            <Fold title="时点缺项说明" meta={reasons.size + " 类"}>
              {[...reasons].map(([reason, times]) => (
                <p key={reason}>
                  <b>{times.join("、")}</b>
                  <br />
                  {reason}
                </p>
              ))}
            </Fold>
          )}
          <DataRows
            caption="分档留存"
            sortBy={[
              (r) => r.start,
              (r) => r.label,
              slotStatus,
              (r) => (r.at ? Date.parse(r.at) : null),
              null,
            ]}
            align={{ 1: "left", 2: "left", 4: "center" }}
            heads={["档位", "观察窗口", "状态", "实际留存", "查看"]}
            rows={entries}
            rowKey={(r) => r.key}
            cells={(r) => {
              const regular = stages.includes(r.key as Stage);
              return [
                <strong>{r.start}</strong>,
                r.label,
                <span
                  title={r.reason}
                  className={"tag" + (r.at ? "" : " amber")}
                >
                  {slotStatus(r)}
                </span>,
                receiptTime(r.at),
                r.key === slot ? (
                  <span className="meta">当前档</span>
                ) : regular ? (
                  <a
                    className="link"
                    href={stageHref(date, r.key as Stage)}
                    onClick={close}
                  >
                    查看 {r.start}
                  </a>
                ) : (
                  <button
                    className="link"
                    type="button"
                    onClick={() => {
                      close();
                      select(r.key);
                    }}
                  >
                    查看 {r.start}
                  </button>
                ),
              ];
            }}
          />
          {job?.message && (
            <p className="sub">
              {statusText[job.stage] || job.stage}　{job.message}
            </p>
          )}
          {view?.reason && <p className="sub">{view.reason}</p>}
          <Note>
            {hosted
              ? "公开站点仅展示已采集的时段。"
              : preview
                ? "独立联调环境仅供查看留档，采集和自动任务已关闭。"
                : "只在指定交易日和有效窗口内手动采集当前时段。历史时段不能补造，自动采集由数据中心单独授权。"}
          </Note>
        </div>
        <DialogFoot close={close} label="返回当档">
          <button
            className="btn"
            type="button"
            disabled={
              hosted || preview || !view?.can_capture || busy || submitting
            }
            onClick={capture}
            title={view?.reason || undefined}
          >
            <Activity size={14} />
            {busy ? "采集中" : submitting ? "提交中" : "采集当前时段"}
          </button>
        </DialogFoot>
      </div>
    </Modal>
  );
}
