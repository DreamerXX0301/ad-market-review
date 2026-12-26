import { useEffect } from "react";
import { ArrowUpRight, Bell } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import type { MonitorWorkspace as Model } from "../monitor/IntradayMonitor";
import { openDeskBell } from "./DeskSession";
import { Pills, Sheet } from "./DeskControls";
import { Note, Title } from "./Prototype";
import {
  MonitorBoardView,
  MonitorRoster,
  MonitorSettings,
} from "./DeskMonitorPool";
import MonitorHeatView from "./DeskMonitorHeat";
import MonitorRecords from "./DeskMonitorRecords";
import MonitorPressure from "./DeskMonitorPressure";
import "./DeskMonitor.css";

const views = [
  ["pressure", "临近观察"],
  ["events", "当日提醒"],
  ["stocks", "监控股票"],
  ["boards", "板况观察"],
  ["heat", "行业概念"],
  ["settings", "采集设置"],
] as const;
type Props = { model: Model };
export default function DeskMonitor({ model: m }: Props) {
  const { view, data, detail, setDetail, DetailContent } = m;
  const available =
    view !== "auto" && (data || (view === "stocks" && m.stocksReady));
  const select = (v: Model["view"]) => {
    m.setView(v);
    m.setRowJump(undefined);
    m.setDetail(null);
    if (v !== "heat" && !(view === "heat" && v === "stocks"))
      m.editStockQuery("");
  };
  useEffect(() => {
    if (!m.active) setDetail(null);
  }, [m.active, setDetail]);
  return (
    <div className="ui-view ui-monitor" data-ui-page="monitor">
      <Title
        title="盘中监控"
        sub={
          <>
            每 10 分钟采样
            <span className="mon-caption-detail">
              {" "}
              · 临近观察看位置，当日提醒看触发与回落。
            </span>
          </>
        }
      >
        <button className="btn" type="button" onClick={openDeskBell}>
          <Bell size={16} />
          行情提醒
        </button>
      </Title>
      <div className="stack">
        <div className="spread wrap mon-sections">
          <Pills label="监控各页" items={views} value={view} change={select} />
          <a href="#core-observation?pulse=hand" className="link">
            观察名单 · 1 / 5 分钟可选 <ArrowUpRight size={14} />
          </a>
        </div>
        {m.overview.error && !(view === "stocks" && available) && (
          <ErrorBox message={m.overview.error} retry={m.overview.reload} />
        )}
        {m.error && <ErrorBox message={m.error} retry={m.refresh} />}
        {m.notice && (
          <div role="status">
            <Note>{m.notice}</Note>
          </div>
        )}
        {m.stockDateMismatch && (view === "boards" || view === "heat") ? (
          <Note>正在切换观察日，等待同日监控名单。</Note>
        ) : available &&
          (view === "boards" || view === "heat") &&
          (!m.rosterComplete || m.overview.error) ? (
          !m.overview.error &&
          (m.overview.loading ? (
            <Loading />
          ) : (
            <ErrorBox
              message="监控名单未读取完整，暂不汇总板况与行业概念。"
              retry={m.overview.reload}
            />
          ))
        ) : available ? (
          view === "pressure" ? (
            <MonitorPressure model={m} />
          ) : view === "events" ? (
            <MonitorRecords model={m} />
          ) : view === "stocks" ? (
            <MonitorRoster model={m} />
          ) : view === "boards" ? (
            <MonitorBoardView model={m} />
          ) : view === "heat" ? (
            <MonitorHeatView key={m.stockDay} model={m} />
          ) : (
            <MonitorSettings model={m} />
          )
        ) : !m.overview.error ? (
          <Loading />
        ) : null}
      </div>
      {detail &&
        (!detail.stockDay ||
          (view === "stocks" &&
            m.stocksReady &&
            detail.stockDay === m.stockDay)) && (
          <Sheet
            title={
              (detail.row.name || detail.row.instrument_id) +
              " · " +
              m.detailLabels[detail.kind]
            }
            close={() => setDetail(null)}
          >
            <div className="intraday-monitor-detail">
              <DetailContent detail={detail} topicDate={m.chartAsOf} />
            </div>
            {detail.kind === "topics" &&
              m.currentMonitorTopics(detail.row, m.chartAsOf).map((r) => (
                <div className="read-key" key={r.topic_id}>
                  <span>
                    {r.name} · {r.source_code || r.source || "人工"}
                  </span>
                  <span>采集日 {r.source_observed_date || "待核验"}</span>
                </div>
              ))}
          </Sheet>
        )}
    </div>
  );
}
