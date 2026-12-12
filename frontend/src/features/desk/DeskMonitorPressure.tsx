import { useEffect, useMemo, useRef, useState } from "react";
import { Bell, ChevronRight, RefreshCw } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { useApi } from "../../lib/api";
import { integer, num } from "../../lib/format";
import type { MonitorWorkspace as Model } from "../monitor/IntradayMonitor";
import { MONITOR_EVENTS_OPEN } from "../monitor/monitorTypes";
import {
  comparePressure,
  filterPressure,
  pressureLabels,
  pressureModes,
  pressureRows,
  usablePressure,
  type PressureBand,
  type PressureBaseline,
  type PressureFilter,
  type PressureLevel,
  type PressureRead,
  type PressureRow,
  type PressureTopic,
} from "../monitor/monitorPressure";
import { Field, Pills, Sheet } from "./DeskControls";
import { CoreAction } from "./DeskStockProfile";
import { MonName, timeAt } from "./DeskMonitorRecords";
import { Change, DataRows, FindInput, Head, Note, Reading } from "./Prototype";
import { relationshipKey } from "./relatedTopics";
import RelatedTags from "./RelatedTags";
import { orderRows, type SortField, type TableOrder } from "./tableOrder";

type Props = { model: Model };
type SampleProps = Props & { read: PressureRead; close: () => void };
const bands = [
  ["0.5", "距上沿 0.5% 内"],
  ["1", "距上沿 1% 内"],
  ["2", "距上沿 2% 内"],
  ["3", "距上沿 3% 内"],
] as const;
const stages: [PressureFilter, string][] = [
  ["near", "临近"],
  ["over", "越线待核"],
  ["held", "已确认"],
  ["risk", "偏离与回落"],
  ["all", "全部"],
];
const strengthLabel = {
  strong: "偏强",
  weak: "偏弱",
  mixed: "分化",
  unknown: "样本不足",
};
const batchStatus: Record<string, string> = {
  succeeded: "完成",
  partial: "部分完成",
  queued: "排队中",
  running: "采集中",
  failed: "失败",
  cancelled: "已取消",
};
const preferencesKey = "monitor.pressure.v1";
function preferences() {
  try {
    const saved = JSON.parse(sessionStorage.getItem(preferencesKey) || "null");
    if (bands.some(([b]) => b === saved?.band))
      return {
        band: saved.band as PressureBand,
        notify: saved.notify === true,
      };
  } catch {
    /* Storage can be disabled. Keep changes local to this tab. */
  }
  return { band: "1" as PressureBand, notify: false };
}
function strength(group: PressureTopic) {
  return (
    <span
      className={
        "tag " +
        (group.strength === "strong"
          ? "u"
          : group.strength === "weak"
            ? "d"
            : "")
      }
    >
      {strengthLabel[group.strength]}
    </span>
  );
}
function LevelMark({ level: l }: { level: PressureLevel }) {
  return (
    <span
      className={
        "tag " +
        { near: "amber", held: "u", over: "", extended: "amber", faded: "d" }[
          l.stage
        ]
      }
    >
      {pressureLabels[l.stage]}
      {l.stage === "extended" && (l.confirmed ? " · 已确认" : " · 待核")}
    </span>
  );
}
function openRecords(item: PressureRow, read: PressureRead, close: () => void) {
  close();
  window.dispatchEvent(
    new CustomEvent(MONITOR_EVENTS_OPEN, {
      detail: { instrumentId: item.instrument_id, date: read.date },
    }),
  );
}

function WatchInfo({ model: m, read, close }: SampleProps) {
  const { sample, latest_task: task, coverage: c } = read;
  return (
    <Sheet title="采样与确认依据" close={close}>
      <div className="spread wrap">
        <b>{read.date} · 监控名单</b>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            close();
            m.setView("settings");
          }}
        >
          采集设置
        </button>
      </div>
      <div className="ui-kv">
        <div className="read-key">
          <span>最近任务</span>
          <b>
            {task
              ? task.slot_key + " · " + (batchStatus[task.status] || "状态待核")
              : "暂无任务"}
          </b>
        </div>
        <div className="read-key">
          <span>可读采样</span>
          <b>
            {sample
              ? sample.slot_key +
                " · " +
                timeAt(sample.completed_at_ms) +
                " 完成"
              : "尚无已发布采样"}
          </b>
        </div>
        {sample && (
          <div className="read-key">
            <span>当时任务回执</span>
            <b>
              有效 {integer(sample.valid_count)} /{" "}
              {integer(sample.requested_count)} · 未知{" "}
              {integer(sample.unknown_count)}
            </b>
          </div>
        )}
      </div>
      {c && (
        <>
          <Reading
            items={[
              ["冻结名单", integer(c.requested)],
              ["报价可核", integer(c.verified)],
              ["压力可比", integer(c.comparable)],
              ["进入 3% 范围或越线等", integer(read.items.length)],
            ]}
          />
          <p className="sub">
            状态未保留 {integer(c.unavailable)} 只，报价未通过核对{" "}
            {integer(c.unverified)} 只。有报价但缺可比压力位{" "}
            {integer(c.no_pressure)} 只，仍低于所有压力上沿 3% 以上{" "}
            {integer(c.outside)} 只。
          </p>
        </>
      )}
      {read.gap && <Note warm>{read.gap}</Note>}
      <h3>名单与节奏</h3>
      <p>
        跟踪策略、自选、手动画线或 30 日涨幅榜决定跟哪些股票。30
        日榜按已发布的收盘数据选股，不在盘中重算排名。采集按 09:30 至
        11:30、13:10 至 15:00 的十分钟档进行，刷新只读取留档。
      </p>
      <h3>临近与确认</h3>
      <p>
        偏离按采样价相对压力上沿的涨跌幅计算。未越过上沿且进入选定范围记为临近。开启页内提示后，从下一档开始只提示同一股票、同一压力位由下方首次进入范围。切换页面、午休、缺档、名单或范围变化后重新对照。没有后台推送，也不写入提醒记录。
      </p>
      <p>
        越过压力上沿还要经过原规则核验。突破压力最早 09:50
        确认。需同一时段连续两档达到含缓冲上沿，涨幅至少
        1.5%，不低于今开和累计均价，距高点不超过
        1.5%，还需核验接近压力样本与量能等依据。越过上沿超过 {read.extended_pct}
        % 单列偏离。回落只依据对应压力位的状态或走弱记录，日内高点的差值单列。
      </p>
      <p className="sub">
        同股多条压力线按筛选范围取最近一条。已确认且偏离较大的股票也列入偏离与回落，全部按股票去重。行业题材按{" "}
        {read.basis_date || "前日"} 可核验名单，与同批监控股票对照。
      </p>
    </Sheet>
  );
}

function Evidence({
  model: m,
  read,
  row: r,
  close,
}: SampleProps & { row: PressureRow }) {
  const lag = r.received_at_ms - r.source_time_ms;
  const source = r.quality === "batch_time_only" ? "来源批次" : "来源报价";
  return (
    <Sheet
      title={r.name + " · " + read.date + " " + read.sample?.slot_key}
      close={close}
      actions={
        <button
          type="button"
          className="btn"
          onClick={() => openRecords(r, read, close)}
        >
          查看当天提醒
        </button>
      }
    >
      <div className="spread wrap">
        <div className="elastic">
          <b>{r.instrument_id}</b>
          <LevelMark level={r.level} />
          <span className="sub">
            {r.origins
              .map((key) => m.eventOriginLabels[key] || "来源待核")
              .join("、")}
          </span>
        </div>
        <CoreAction id={r.instrument_id} name={r.name} />
      </div>
      <p className="sub">
        加入当前核心观察池后，可在核心观察单独授权 1 或 5 分钟采样。
      </p>
      {r.origins.includes("gainers_30d") && (
        <div className="read-key">
          <span>30 日榜 · {r.gainers_basis_date || "日期待核"}</span>
          <b>
            排名 {integer(r.gainers_rank)} ·{" "}
            <Change value={r.gainers_return_pct} />
          </b>
        </div>
      )}
      <Reading
        items={[
          ["采样原价", num(r.latest_price), <Change value={r.change_pct} />],
          ["前收", num(r.previous_close)],
          ["开盘", num(r.open)],
          ["累计均价", num(r.vwap)],
          [
            "日内最高",
            num(r.high),
            <>
              距高点 <Change value={r.from_high_pct} />
            </>,
          ],
        ]}
      />
      <div className="spread wrap">
        <span>
          {source} {timeAt(r.source_time_ms)} · 收到 {timeAt(r.received_at_ms)}
        </span>
        <span className="sub">
          {lag >= 0 ? "相差 " + num(lag / 1000, 1) + " 秒" : "时钟存在偏差"}
          {r.quality === "batch_time_only" && " · 逐股成交时刻未知"}
        </span>
      </div>
      <h3>压力位依据 · {read.basis_date}</h3>
      {r.levels.map((l) => (
        <div key={l.key} className="read-key">
          <div className="ui-kv left">
            <b>
              {l.label ||
                (l.source_kind === "manual_line"
                  ? "手动压力线"
                  : "自动压力区")}{" "}
              · {l.lower !== l.upper && num(l.lower) + " – "}
              {num(l.upper)}
            </b>
            <small>
              上沿含缓冲 {num(l.confirmation_floor, 4)} · 连续满足突破价格条件{" "}
              {integer(l.streak)} 档
            </small>
            <small>
              {l.confirmed
                ? "已通过原规则确认，首次依据见当天提醒。"
                : l.reason || "未通过完整确认。"}
            </small>
          </div>
          <div className="elastic">
            <LevelMark level={l} />
            <Change value={l.distance_pct} />
          </div>
        </div>
      ))}
      <h3>同档行业与题材 · 仅监控池内</h3>
      <p className="sub">
        按{read.basis_date}的可核对成员统计。至少 3
        只报价有效，超过半数上涨且中位涨幅为正记为偏强。偏弱反向计算。一股可属于多个方向，样本含本股。
      </p>
      <DataRows
        caption="池内行业与题材对照"
        heads={[
          "方向",
          "样本日期",
          "有效 / 名单",
          "上涨",
          "下跌",
          "中位涨幅",
          "池内表现",
        ]}
        sortBy={[
          (g) => g.name,
          (g) => g.source_observed_date,
          (g) => g.valid,
          (g) => g.up,
          (g) => g.down,
          (g) => g.median_pct,
          (g) =>
            g.strength === "unknown"
              ? null
              : { strong: 2, mixed: 1, weak: 0 }[g.strength],
        ]}
        rows={r.groups}
        rowKey={(g) => [g.kind, g.source, g.topic_id].join("/")}
        cells={(g) => [
          <div className="ui-kv left">
            <b>{g.name}</b>
            <small>
              {g.kind === "industry" ? "行业" : "题材"} · {g.source}
            </small>
          </div>,
          g.source_observed_date,
          integer(g.valid) + " / " + integer(g.members),
          g.up,
          g.down,
          <Change value={g.median_pct} />,
          strength(g),
        ]}
        empty={
          <Note>{read.topics?.reason || "这只股票缺少可核验的前日归属。"}</Note>
        }
      />
    </Sheet>
  );
}

const emptySet = new Set<string>();

function useVisibleWatch(active: boolean) {
  const [visible, set] = useState(document.visibilityState !== "hidden");
  const [resumes, wake] = useState(0);
  useEffect(() => {
    const onChange = () => {
      const shown = document.visibilityState !== "hidden";
      set(shown);
      if (shown) wake((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onChange);
    return () => document.removeEventListener("visibilitychange", onChange);
  }, []);
  return { active: active && visible, resumes };
}

function useEntries(
  read: PressureRead | null,
  band: PressureBand,
  notify: boolean,
  active: boolean,
  fresh: boolean,
) {
  const before = useRef<PressureBaseline | undefined>(undefined);
  const [notice, setNotice] = useState<{ batch: string; keys: Set<string> }>();
  useEffect(() => {
    if (
      !active ||
      !notify ||
      (before.current && before.current.band !== band)
    ) {
      before.current = undefined;
      setNotice(undefined);
    }
    if (
      !active ||
      !notify ||
      !fresh ||
      !read ||
      before.current?.batch === read.sample?.batch_id
    )
      return;
    const { baseline, entered } = comparePressure(read, band, before.current);
    before.current = baseline;
    setNotice(
      baseline && entered.size
        ? { batch: baseline.batch, keys: entered }
        : undefined,
    );
  }, [read, band, notify, active, fresh]);
  return fresh && notify && notice?.batch === read?.sample?.batch_id
    ? (notice?.keys ?? emptySet)
    : emptySet;
}

const pressureSort: SortField<PressureRow>[] = [
  (r) => r.name,
  (r) => r.groups[0]?.median_pct,
  (r) => r.latest_price,
  (r) => r.change_pct,
  (r) => r.level.upper,
  (r) => r.level.distance_pct,
  (r) => r.from_high_pct,
  (r) =>
    pressureLabels[r.level.stage] +
    (r.level.stage === "extended"
      ? r.level.confirmed
        ? "已确认"
        : "待核"
      : ""),
  null,
];

function PressureTable({
  model: m,
  read,
  band,
  entered,
}: {
  model: Model;
  read: PressureRead;
  band: PressureBand;
  entered: Set<string>;
}) {
  const [query, search] = useState("");
  const [origin, chooseOrigin] = useState("all");
  const [strong, onlyStrong] = useState(false);
  const [showFilters, reveal] = useState(false);
  const [kind, choose] = useState<PressureFilter>("near");
  const [evidence, inspect] = useState<{
    row: PressureRow;
    read: PressureRead;
  }>();
  const filter = kind === "new" && !entered.size ? "near" : kind;
  const rows = useMemo(() => pressureRows(read), [read]);
  const { counts, selected, entries } = useMemo(
    () =>
      filterPressure(rows, { filter, query, band, entered, origin, strong }),
    [rows, filter, query, band, entered, origin, strong],
  );
  // A new batch or search starts on the first page without silently reverting the selected sort.
  const [order, sort] = useState<TableOrder>({ column: -2, direction: "desc" });
  const topicKey = (r: PressureRow) =>
    relationshipKey(
      {
        instrument_id: r.instrument_id,
        topics: r.groups,
        topics_date: read.basis_date,
        previous_limit_reason: r.previous_limit_reason,
      },
      read.basis_date || "",
      "dated",
      read.date,
    );
  const orderedRows = useMemo(
    () =>
      orderRows(
        selected,
        order.column === -1 ? topicKey : pressureSort[order.column],
        order.direction,
      ),
    [selected, order, read.date, read.basis_date],
  );
  const reset = (next: PressureFilter) => {
    search("");
    chooseOrigin("all");
    onlyStrong(false);
    choose(next);
  };
  const scope = JSON.stringify([
    read.sample?.batch_id,
    filter,
    query,
    band,
    origin,
    strong,
  ]);
  const choices: [PressureFilter, string][] = [...stages];
  if (entries.length || filter === "new") choices.unshift(["new", "本档新进"]);
  return (
    <>
      {entries.length > 0 && (
        <div className="padx pb">
          <div className="note warm spread wrap" role="status">
            <span>
              本档新进临近范围 {entries.length} 只 ·{" "}
              {entries
                .slice(0, 3)
                .map((r) => r.name)
                .join("、")}
              {entries.length > 3 ? " 等" : ""}
            </span>
            <button
              className="link"
              type="button"
              onClick={() => choose("new")}
            >
              查看本档新进 <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}
      <div className="padx pb spread wrap mon-filters">
        <Pills
          label="压力位置"
          items={choices.map(
            ([key, title]) => [key, title + " " + counts[key]] as const,
          )}
          value={filter}
          change={choose}
        />
        <button
          className="mon-filter-toggle link"
          type="button"
          aria-expanded={showFilters}
          onClick={() => reveal(!showFilters)}
        >
          {showFilters
            ? "收起筛选"
            : query || origin !== "all" || strong
              ? "已筛选 · 调整"
              : "按来源、方向或股票筛选"}
        </button>
        <div
          className={
            "elastic mon-filter-fields" + (showFilters ? " shown" : "")
          }
        >
          <Field
            short
            label="名单来源"
            value={origin}
            change={chooseOrigin}
            items={[
              ["all", "全部来源"],
              ...Object.entries(m.eventOriginLabels).filter(
                ([k]) =>
                  k !== "unknown" &&
                  (k !== "core_plan" ||
                    rows.some((r) => r.origins.includes(k))),
              ),
            ]}
          />
          <button
            type="button"
            className={"pill" + (strong ? " on" : "")}
            aria-pressed={strong}
            onClick={() => onlyStrong(!strong)}
          >
            仅池内偏强
          </button>
          <FindInput
            label="股票、代码、拼音或题材"
            value={query}
            change={search}
          />
        </div>
      </div>
      <DataRows
        key={scope}
        caption="临近压力观察"
        heads={[
          "股票",
          "池内对照",
          "采样价",
          "本档涨幅",
          "压力上沿",
          "距上沿",
          "距日高",
          "状态",
          "",
        ]}
        sortBy={pressureSort}
        align={{ 1: "left" }}
        sortRelated={topicKey}
        sortControl={{
          ...order,
          onChange: (column, direction) => sort({ column, direction }),
        }}
        rows={orderedRows}
        rowKey={(r) => r.instrument_id}
        size={15}
        related={(r) => (
          <RelatedTags
            row={{
              instrument_id: r.instrument_id,
              topics: r.groups,
              topics_date: read.basis_date,
            }}
            date={read.basis_date!}
            history={r.previous_limit_reason}
            historyDay={read.date}
            scope="dated"
            compact
            limit={2}
          />
        )}
        cells={(r, _i, ordered) => {
          const group = r.groups[0];
          const details = () => inspect({ row: r, read });
          return [
            <MonName model={m} row={r} rows={ordered} />,
            group ? (
              <button
                type="button"
                className="ui-kv left mon-sector"
                onClick={details}
                title={
                  group.name +
                  " · 池内 " +
                  group.valid +
                  " 只有效报价 · 中位涨幅"
                }
              >
                <span>{group.name}</span>
                <small>
                  {strength(group)} <Change value={group.median_pct} /> ·{" "}
                  {group.valid} 只
                </small>
              </button>
            ) : (
              "—"
            ),
            num(r.latest_price),
            <Change value={r.change_pct} />,
            num(r.level.upper),
            <b>
              <Change value={r.level.distance_pct} />
            </b>,
            <Change value={r.from_high_pct} />,
            <LevelMark level={r.level} />,
            <button
              type="button"
              className="link"
              onClick={details}
              aria-label={r.name + " 采样依据"}
            >
              依据 <ChevronRight size={14} />
            </button>,
          ];
        }}
        empty={
          <div className="empty">
            <h3>{counts.all ? "当前分组没有匹配项" : "当前范围没有匹配项"}</h3>
            <p>
              {counts.all
                ? "可以查看同档其他股票的压力位置。"
                : "调整距离或筛选条件，缺少可比压力位的报价只计入样本覆盖。"}
            </p>
            {(query || strong || origin !== "all" || filter !== "all") && (
              <button
                type="button"
                className="btn small"
                onClick={() => reset("all")}
              >
                查看全部
              </button>
            )}
          </div>
        }
      />
      {!!rows.length && (
        <p className="padx pb local-help">
          行业 / 题材按 {read.basis_date}{" "}
          留档。池内对照优先列偏强方向，再按同档中位涨幅排序。点击依据查看全部方向。
        </p>
      )}
      {evidence && m.active && (
        <Evidence model={m} {...evidence} close={() => inspect(undefined)} />
      )}
    </>
  );
}

export default function MonitorPressure({ model: m }: Props) {
  const { active, resumes } = useVisibleWatch(m.active);
  const day = m.defaultEventsDay;
  const [settings, update] = useState(preferences);
  const { notify, band } = settings;
  const change = (next: typeof settings) => {
    update(next);
    try {
      sessionStorage.setItem(preferencesKey, JSON.stringify(next));
    } catch {
      /* Only in memory. */
    }
  };
  const [info, showInfo] = useState(false);
  // Keep the selected roster and search when hidden, but reset alert history.
  // The shared revision reader stops polling while the document is hidden.
  const request = useApi<PressureRead>(
    m.active && day ? "/intraday-monitor/pressure?date=" + day : null,
    [m.data?.revision, resumes],
  );
  const read = useMemo(
    () =>
      request.data && usablePressure(request.data, day) ? request.data : null,
    [request.data, day],
  );
  const [timedOut, expire] = useState<PressureRead | null>(null);
  // Use the server's slot cutoff. A missing revision or a throttled tab must
  // never let the previous batch keep showing as a fresh notification.
  useEffect(() => {
    if (!active || !read?.expires_at_ms) return;
    const due = read.expires_at_ms - Math.max(read.server_now_ms, Date.now());
    if (due <= 0) {
      expire(read);
      return;
    }
    const timer = window.setTimeout(() => {
      expire(read);
      request.reload();
    }, due);
    return () => window.clearTimeout(timer);
  }, [active, read, request.reload]);
  const expired =
    !!read &&
    read.mode === "current" &&
    (timedOut === read ||
      !read.expires_at_ms ||
      read.expires_at_ms <= Date.now());
  const fresh =
    !!read &&
    active &&
    read.mode === "current" &&
    !expired &&
    !request.loading &&
    !request.error &&
    !m.overview.error;
  const entered = useEntries(
    read,
    band,
    notify,
    active && !request.error && !m.overview.error,
    fresh,
  );
  if (request.error)
    return <ErrorBox message={request.error} retry={request.reload} />;
  if (!read)
    return request.data && request.data.date === day && !request.loading ? (
      <ErrorBox
        message="采样日期、数量或价位依据未通过核对。"
        retry={request.reload}
      />
    ) : (
      <Loading />
    );
  const { coverage: c, sample } = read;
  const mode = expired ? "expired" : read.mode;
  return (
    <section className="card mon-watch">
      <Head
        title={day + (sample ? " · " + sample.slot_key : "")}
        side={
          <>
            <span className={"tag" + (fresh ? " amber" : "")}>
              {request.loading ? "正在核对" : pressureModes[mode]}
            </span>
            {c && (
              <button
                type="button"
                className="link"
                onClick={() => showInfo(true)}
              >
                报价 {integer(c.verified)} / {integer(c.requested)} · 压力可比{" "}
                {integer(c.comparable)}
              </button>
            )}
          </>
        }
      >
        <div className="elastic">
          <Field
            short
            label="临近范围"
            items={bands}
            value={band}
            change={(value) => change({ ...settings, band: value })}
          />
          <button
            type="button"
            aria-pressed={notify}
            className={"btn small" + (notify ? " accent" : "")}
            title="仅当前标签页可见时对照相邻档，首次读取用作基准"
            onClick={() => change({ ...settings, notify: !notify })}
          >
            <Bell size={15} />
            页内提示{notify ? "开" : "关"}
          </button>
          <button
            type="button"
            className="btn small"
            onClick={() => showInfo(true)}
          >
            采样与规则
          </button>
          <button
            type="button"
            className="btn icon"
            title="重新读取留档"
            aria-label="重新读取留档"
            disabled={request.loading}
            onClick={() => {
              m.refresh();
              request.reload();
            }}
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </Head>
      <div
        className={
          "padx pb local-help" +
          (notify ||
          expired ||
          !["archive", "closed", "current"].includes(read.mode)
            ? ""
            : " mon-note-short")
        }
      >
        {expired ? "本档已过期，等待下一档发布" : read.reason}。
        {notify &&
          (fresh
            ? "已开启相邻档进入提示，仅当前页可见时生效。"
            : "非当前有效档，页内提示暂停。")}
        {sample && "按采样原价对照压力上沿，确认记录见当日提醒。"}
      </div>
      {read.gap ? (
        <div className="padx pb stack">
          <Note warm>{read.gap}</Note>
          <div className="elastic">
            <button
              type="button"
              className="btn small"
              onClick={() => m.setView("events")}
            >
              当日提醒
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => m.setView("settings")}
            >
              查看采集设置
            </button>
          </div>
        </div>
      ) : (
        <PressureTable model={m} read={read} band={band} entered={entered} />
      )}
      {info && m.active && (
        <WatchInfo model={m} read={read} close={() => showInfo(false)} />
      )}
    </section>
  );
}
