import { useState } from "react";
import { ChartCandlestick } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import type { StockChartTool } from "../../components/stockNavigation";
import { dateTime, num } from "../../lib/format";
import type { Row } from "../../lib/api";
import { yearLabel, groupKeys, columns } from "../zodiac/zodiacPresentation";
import { MetricCell } from "../zodiac/ZodiacCells";
import { Change, DataRows, Fold, Note, Reading, Seg } from "./Prototype";
import { Pills, Sheet, type Read } from "./DeskControls";

type Props = {
  result: Read;
  row: Row;
  events: Row[];
  onStock: (tool?: StockChartTool) => void;
  onClose: () => void;
  onEdit: (row: Row) => void;
  onVerify: () => void;
  period: string;
  setPeriod: (v: string) => void;
  group: string;
  setGroup: (v: string) => void;
  technical: Row;
  shown: string[];
};
const edits: Record<string, string> = {
  add: "加入观察",
  edit: "更新观察信息",
  end: "移出观察",
  verify_baseline: "重新核验基准",
};
function Raw({ label, value }: { label: string; value: unknown }) {
  const [shown, show] = useState(false);
  return (
    <details className="ui-z-raw" onToggle={(e) => show(e.currentTarget.open)}>
      <summary>{label}</summary>
      {shown && <pre>{JSON.stringify(value, null, 2)}</pre>}
    </details>
  );
}
export default function DeskZodiacDetail({
  result,
  row: r,
  events,
  onStock,
  onClose,
  onEdit,
  onVerify,
  period,
  setPeriod,
  group,
  setGroup,
  technical,
  shown,
}: Props) {
  const complete =
    result.data?.item?.member_id === r.member_id && !result.error;
  const basis = r.entry_basis,
    history: Row[] = complete ? result.data?.history || [] : [];
  const canOpen = !!r.metrics_as_of;
  const tech = group === "技术趋势";
  const topics: Row[] = r.current_topics || [];
  const link = (value: string) =>
    /^https?:\/\//i.test(value) ? (
      <a
        className="link"
        key={value}
        href={value}
        rel="noopener noreferrer"
        target="_blank"
      >
        {value}
      </a>
    ) : (
      <span key={value}>{value}</span>
    );
  return (
    <Sheet
      title={r.name + " · 第 " + r.round_number + " 轮"}
      close={onClose}
      classes="ui-zodiac"
      actions={
        <>
          <button
            type="button"
            className="btn"
            onClick={() => onStock("profile")}
            disabled={!canOpen}
          >
            查看个股
          </button>
          <button
            type="button"
            className="btn gold"
            onClick={() => onStock()}
            disabled={!canOpen}
          >
            <ChartCandlestick size={15} />
            日周月图
          </button>
        </>
      }
    >
      <div className="spread wrap">
        <button
          className="s-name"
          type="button"
          disabled={!canOpen}
          onClick={() => onStock()}
        >
          <b>{r.name}</b>
          <small className="code">{r.instrument_id}</small>
        </button>
        <span className="tag">{yearLabel(r.observation_year)}</span>
        <div className="elastic">
          <button
            type="button"
            className="btn small"
            disabled={!canOpen}
            onClick={() => onStock("annotations")}
          >
            划线
          </button>
          <button
            type="button"
            className="btn small"
            disabled={!canOpen}
            onClick={() => onStock("automatic-alerts")}
          >
            自动提醒
          </button>
          <button type="button" className="btn small" onClick={() => onEdit(r)}>
            编辑观察信息
          </button>
        </div>
      </div>
      <div className="ui-links">
        {r.status === "ended" ? "已移出" : "观察中"} · 行情截至{" "}
        {r.metrics_as_of || "待发布"} · {r.stats_year || "—"} 年内统计 ·{" "}
        {r.board_label || "上市板块待核验"}
      </div>
      <Reading
        items={[
          ["当日涨幅", <Change value={r.change_pct} />],
          ["近 30 日", <Change value={r.change_30d_pct} />],
          ["年内涨幅", <Change value={r.return_ytd_pct} />],
          [
            "年内涨停",
            <MetricCell
              row={r}
              column={columns.find((c) => c.key === "limit_up_ytd")!}
            />,
          ],
          ["加入后涨幅", <Change value={r.since_entry_pct} />],
        ]}
      />
      {result.error ? (
        <ErrorBox message={result.error} retry={result.reload} />
      ) : (
        !complete && <Loading />
      )}
      <div className="ui-z-facts">
        <span>关联类型</span>
        <p>
          {r.custom_label || r.relation_label}
          {r.focused && " · 重点"}
        </p>
        <span>完整理由</span>
        <p>{r.reason || "未填写观察理由"}</p>
        <span>依据链接</span>
        <div className="stack">
          {r.links?.length ? r.links.map(link) : "未填写"}
        </div>
        <span>正式加入基准</span>
        <p>
          {r.added_business_date} · 未复权收盘{" "}
          {r.entry_price != null ? num(r.entry_price) + " 元" : "待核验"}
        </p>
        <span>最近涨停</span>
        <div>
          <MetricCell
            row={r}
            column={columns.find((c) => c.key === "last_limit_up_date")!}
          />
        </div>
        {r.status === "ended" && (
          <>
            <span>移出记录</span>
            <p>
              {r.end_business_date} · {r.end_reason || "未写明原因"}
            </p>
          </>
        )}
      </div>
      <Fold
        title="行业与概念"
        meta={
          topics.length +
          " 项 · " +
          (r.current_topics_observed_date || "日期未知")
        }
      >
        <Note>
          按当前归属列出，采集日和行情日分开核对。不能据此推断历史成员。
        </Note>
        <DataRows
          sortBy={[
            (t) => (t.kind === "industry" ? "行业" : "概念"),
            (t) => t.name,
            (t) => t.source_observed_date,
            (t) => (t.manual_override === "include" ? "人工纳入" : "来源归属"),
          ]}
          align={{ 1: "left" }}
          caption="当前行业与概念"
          rows={topics}
          rowKey={(t) => t.topic_id}
          heads={["类型", "名称", "来源采集日", "调整"]}
          cells={(t) => [
            t.kind === "industry" ? "行业" : "概念",
            t.name,
            t.source_observed_date,
            t.manual_override === "include" ? "人工纳入" : "来源归属",
          ]}
        />
      </Fold>
      <Fold
        title="基准与来源"
        meta={r.entry_price != null ? "已冻结保存" : "待核验"}
      >
        <div className="ui-links">
          {r.added_business_date} · 未复权原始收盘 {num(r.entry_price)} ·{" "}
          {basis?.reason || dateTime(basis?.captured_at_ms)}
        </div>
        {r.entry_price == null && (
          <button
            type="button"
            disabled={!complete}
            className="btn"
            onClick={onVerify}
          >
            重新核验缺失基准
          </button>
        )}
        {complete && <Raw label="查看完整核验凭据" value={basis} />}
      </Fold>
      <Fold title="行情与技术指标" meta={r.metrics_as_of}>
        <Pills
          label="指标分类"
          items={Object.keys(groupKeys).map((g) => [g, g] as const)}
          value={group}
          change={setGroup}
        />
        {tech && (
          <div className="spread wrap">
            <span className="sub">
              {r.technical_price_basis || "口径待核"} ·{" "}
              {r.technical_anchor || "锚点待核"}
            </span>
            <Seg
              label="技术周期"
              value={period}
              onChange={setPeriod}
              items={[
                ["D", "日线"],
                ["W", "完整周"],
                ["M", "完整月"],
              ]}
            />
          </div>
        )}
        <div className="ui-z-values">
          {shown.flatMap((key) => {
            const c = columns.find((col) => col.key === key);
            return c
              ? [
                  <div key={key}>
                    <small className="sub">{c.label}</small>
                    <MetricCell row={tech ? technical : r} column={c} />
                  </div>,
                ]
              : [];
          })}
        </div>
        {tech && period !== "D" && !result.data?.period_metrics?.[period] && (
          <Note>完整周期资料不足，指标保持未知。</Note>
        )}
      </Fold>
      {complete && (
        <>
          <Fold title="已留存事件与研究" meta={events.length + " 项"}>
            <DataRows
              sortBy={[
                (e) => e.date,
                (e) => e.label,
                (e) =>
                  e.state === "invalidated"
                    ? "风险提醒"
                    : e.state === "triggered"
                      ? "已触发"
                      : null,
              ]}
              caption="已留存事件与研究"
              rows={events}
              heads={["日期", "类别", "状态"]}
              rowKey={(r) => r.id}
              cells={(e) => [
                e.date,
                e.label,
                e.state === "invalidated"
                  ? "风险提醒"
                  : e.state === "triggered"
                    ? "已触发"
                    : e.state
                      ? "待核验"
                      : "—",
              ]}
              empty={<Note>本轮尚未留存相关事件。仅查看本地记录。</Note>}
            />
          </Fold>
          <Fold title="观察维护记录" meta={history.length + " 次"}>
            {history.map((h) => (
              <div className="report-chunk" key={h.audit_id}>
                <div className="spread wrap">
                  <b>{edits[h.action] || "记录变更"}</b>
                  <span className="sub">{dateTime(h.occurred_at_ms)}</span>
                </div>
                <p>
                  {h.after?.reason || "未填写观察理由"}{" "}
                  {h.after?.end_reason && " · 移出原因 " + h.after.end_reason}
                </p>
                <Raw
                  label="查看修改前后"
                  value={{ 修改前: h.before, 修改后: h.after }}
                />
              </div>
            ))}
          </Fold>
        </>
      )}
    </Sheet>
  );
}
