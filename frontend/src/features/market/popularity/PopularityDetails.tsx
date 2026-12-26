import { Activity, ChevronRight, X } from "lucide-react";
import { Change } from "../../desk/Prototype";
import { NoonTrend } from "./NoonTrend";
import { Modal } from "../../../components/UI";
import {
  labels,
  formatHeat,
  upcomingHour,
  score,
  signed,
  tone,
  sources,
  dateTime,
  time,
  full,
  type Data,
  type Source,
  type Rank,
  type PopularStock,
} from "./popularity";
import type { usePopularity } from "./usePopularity";

export function Delta({
  value,
  state,
}: {
  value: number | null;
  state?: Rank["state"];
}) {
  return state === "new" ? (
    <span className="pop-new">新进</span>
  ) : state === "out" ? (
    <span className="dn">退出</span>
  ) : (
    <span className={tone(value)}>{signed(value)}</span>
  );
}
export function rankLabel(data: Data, key: Source, position: number | null) {
  if (position) return "第 " + position + " 名";
  const board = data.boards[key];
  return board.complete
    ? "未进前 " + board.total
    : board.total
      ? "未核实"
      : board.received_ms
        ? "未取到"
        : "缺档";
}
export function BoardTime({ data, source }: { data: Data; source: Source }) {
  const board = data.boards[source];
  if (!board.received_ms) return <>本档未采集</>;
  const shown =
    board.source_display || (board.source_ms ? time(board.source_ms) : null);
  return (
    <>
      采集 {dateTime(board.received_ms, data.date)}
      {shown ? " · 榜单 " + shown : ""}
    </>
  );
}
function EventDetail({ event: e }: { event: PopularStock["events"][number] }) {
  const up = e.kind === "limitup";
  const timeText =
    e.first && e.first === e.last
      ? "首封和最后封板均为 " + e.first
      : [e.first && "首封 " + e.first, e.last && "最后封板 " + e.last]
          .filter(Boolean)
          .join(" · ");
  return (
    <li className={up ? "pop-limit" : ""}>
      <div className="pop-event-line">
        <time>{e.date.slice(5).replace("-", "/")}</time>
        <strong>
          {up
            ? e.boards === 1
              ? "首板"
              : e.boards
                ? e.boards + " 连板"
                : "涨停"
            : "炸板"}
        </strong>
        <span>{e.close.toFixed(2)} 元</span>
        <Change value={e.change_pct} />
      </div>
      {up ? (
        <>
          {timeText ? (
            <p>{timeText}</p>
          ) : (
            e.limit_time && <p>涨停时间 {e.limit_time}</p>
          )}
          {e.reason && <p className="pop-reason">涨停原因　{e.reason}</p>}
        </>
      ) : (
        e.from_high_pct != null && (
          <p>
            日高至收盘 <Change value={e.from_high_pct} />
          </p>
        )
      )}
    </li>
  );
}
export function RankMove({ rank }: { rank: Rank }) {
  if (rank.state === "new" || rank.state === "out")
    return <Delta value={null} state={rank.state} />;
  if (rank.moves == null || rank.moves === 0) return null;
  return (
    <span className={`pop-move ${tone(rank.moves)}`}>
      {rank.moves > 0 ? "↑" : "↓"}
      {Math.abs(rank.moves)}
    </span>
  );
}

function ScoreGauge({ value }: { value: number }) {
  return (
    <div
      className="pop-gauge"
      role="img"
      aria-label={`三榜分 ${score(value)}，满分 100`}
    >
      <svg viewBox="0 0 90 78" fill="none" aria-hidden="true">
        <path d="M 16 69 A 38 38 0 1 1 74 69" />
        <path
          d="M 16 69 A 38 38 0 1 1 74 69"
          pathLength="100"
          strokeDasharray={`${value} 100`}
        />
      </svg>
      <strong>{score(value)}</strong>
      <span>三榜分</span>
    </div>
  );
}

function BoardComparison({ data, row }: { data: Data; row: PopularStock }) {
  const manual = data.slot?.startsWith("manual-");
  const compared =
    data.previous &&
    sources.some(
      (k) =>
        data.boards[k].previous_complete || row.ranks[k].previous_rank != null,
    );
  const label = manual
    ? data.slots.find((s) => s.id === data.slot)?.label
    : data.slot === "day"
      ? "自然日榜"
      : data.slot === "noon"
        ? "午评留档"
        : compared
          ? data.previous + " → " + data.slot
          : data.slot;
  const heat = row.ranks.ths.heat;
  return (
    <section className="pop-comparison">
      <div className="pop-between">
        <h3>三家排名</h3>
        <small>{label}</small>
      </div>
      <div className="pop-venues">
        {sources.map((key) => {
          const rank = row.ranks[key];
          const name = rankLabel(data, key, rank.rank);
          const current = rank.rank;
          const detail = rank.previous_rank
            ? "上档第 " + rank.previous_rank + " 名"
            : data.boards[key].previous_complete
              ? "上档未入围"
              : "";
          return (
            <div
              className={`pop-venue pop-${key}`}
              key={key}
              title={[
                labels[key],
                name,
                detail,
                rank.score != null ? "热度分 " + score(rank.score) : "",
                rank.delta != null ? "涨分 " + signed(rank.delta) : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <span className="pop-brand">{labels[key]}</span>
              <div className="pop-standing">
                {current != null ? (
                  <>
                    <b>{current}</b>
                    <span>名</span>
                  </>
                ) : (
                  <span className="pop-unranked">
                    {rank.state === "out" ? "退出前 30" : name}
                  </span>
                )}
                {current != null && <RankMove rank={rank} />}
              </div>
              <span className="pop-venue-meter" aria-hidden="true">
                {rank.score != null && (
                  <i style={{ width: rank.score + "%" }} />
                )}
              </span>
              <div className="pop-venue-value">
                {rank.score != null ? (
                  <span>{score(rank.score)} 分</span>
                ) : (
                  <span>—</span>
                )}
                {rank.delta != null && (
                  <b aria-label={"涨分 " + signed(rank.delta)}>
                    {rank.delta === 0 ? "持平" : <Delta value={rank.delta} />}
                  </b>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {(heat != null || row.delta != null) && (
        <div className="pop-comparison-foot">
          {heat != null && (
            <span>
              同花顺热度 <b>{formatHeat(heat)}</b>
            </span>
          )}
          {row.delta != null && (
            <span>
              三榜涨分 <Delta value={row.delta} />
            </span>
          )}
        </div>
      )}
    </section>
  );
}

export function StockPanel({
  data,
  row,
  open,
  close,
}: {
  data: Data;
  row: PopularStock;
  open: () => void;
  close: () => void;
}) {
  const period = data.coverage;
  const missing = period.filter((day) => !day.limit_up || !day.broken);
  return (
    <aside className="pop-panel" aria-label={row.name + "的热榜面板"}>
      <div className="pop-panel-head">
        <div className="pop-summary">
          <div className="pop-flex">
            <button
              className="pop-panel-name"
              onClick={open}
              disabled={!row.chart_available}
              title="查看个股详情和 K 线"
            >
              {row.name}
              <ChevronRight size={17} />
            </button>
            <span className="pop-muted">{row.instrument_id}</span>
          </div>
          <div className="pop-price">
            <strong>
              {row.close == null ? "—" : row.close.toFixed(2)}
              <small> 元</small>
            </strong>
            <Change value={row.change_pct} />
            <span className="pop-muted">
              {data.quote_date
                ? data.quote_date.slice(5).replace("-", "/") + " 收盘"
                : "收盘未核验"}
            </span>
          </div>
        </div>
        {row.score != null ? (
          <ScoreGauge value={row.score} />
        ) : (
          <span
            className="pop-muted pop-no-score"
            title="三家前 30 名核验齐全且至少入围一榜时计分"
          >
            三榜分 —
          </span>
        )}
        <button
          className="icon small pop-close"
          onClick={close}
          aria-label="收起面板"
        >
          <X size={16} />
        </button>
      </div>
      <BoardComparison data={data} row={row} />
      <NoonTrend
        key={row.instrument_id}
        history={row.noon_history}
        sessions={data.noon_sessions}
      />
      <section className="pop-activity">
        <div className="pop-between">
          <h3>
            近期异动{" "}
            {row.events.length > 0 && <small>{row.events.length} 条</small>}
          </h3>
          {period.length > 0 && (
            <small>
              {period.at(-1)!.date.slice(5).replace("-", "/")} –{" "}
              {period[0].date.slice(5).replace("-", "/")}
            </small>
          )}
        </div>
        {row.events.length ? (
          <ol className="pop-events">
            {row.events.map((e) => (
              <EventDetail event={e} key={e.date} />
            ))}
          </ol>
        ) : (
          <div className="pop-muted pop-quiet">
            <Activity size={17} aria-hidden="true" />
            {period.length === 0
              ? "暂无可核验的收盘资料"
              : missing.length === 0
                ? `近 ${period.length} 个交易日无涨停或炸板`
                : "已核验的记录中未见涨停或炸板"}
          </div>
        )}
        {missing.length > 0 && (
          <p className="pop-muted">
            缺少
            {missing
              .map(
                (d) =>
                  d.date.slice(5) +
                  (!d.limit_up && !d.broken
                    ? "两类池"
                    : !d.limit_up
                      ? "涨停池"
                      : "炸板池"),
              )
              .join("、")}
          </p>
        )}
        {period.length > 0 && row.events.length > 0 && (
          <p className="pop-source">
            最近 {period.length} 个交易日 · 本机涨停池与炸板池
          </p>
        )}
      </section>
    </aside>
  );
}

type Controller = ReturnType<typeof usePopularity>;
export function SlotPicker({
  data,
  pick,
}: {
  data: Data;
  pick: Controller["pick"];
}) {
  const [latest] = data.slots;
  if (!latest) return null;
  const missing = data.slots.some((s) => s.id === data.slot) ? null : data.slot;
  const today = data.date === data.today;
  if (data.slots.length === 1 && !missing)
    return (
      <span className="pop-only-slot">
        {today && latest.mode === "auto" ? "最新 · " : ""}
        {latest.label}
      </span>
    );
  return (
    <select
      aria-label="选择热榜档位"
      value={data.slot ?? latest.id}
      onChange={(e) => {
        const value = e.currentTarget.value;
        pick(today && value === latest.id ? null : value);
      }}
    >
      {missing && <option value={missing}>{missing} · 暂无留档</option>}
      {data.slots.map((s, i) => (
        <option key={s.id} value={s.id}>
          {today && i === 0 ? "最新 · " : ""}
          {s.label}
          {s.mode === "archive" ? " 留档" : ""}
        </option>
      ))}
    </select>
  );
}

export function Settings({
  data,
  controller: c,
  close,
}: {
  data: Data;
  controller: Controller;
  close: () => void;
}) {
  const enabled = data.plan.enabled;
  const task = c.running;
  const current = data.current_slot;
  const manual = current.startsWith("manual-");
  const next = upcomingHour(current);
  const today = data.date === data.today;
  const waiting =
    !manual && !data.job && !data.slots.some((s) => s.id === current);
  return (
    <Modal title="热榜更新时段" onClose={close}>
      <div className="modal-body ui-view pop-help">
        <div className="pop-between">
          <h3>每天整点 · 北京时间</h3>
          <span className="pop-chip">
            {enabled ? "自动采集已开启" : "自动采集已关闭"}
          </span>
        </div>
        <p>
          每天 00:00 至 23:00 共 24 档，周末和节假日照常采集。每个整点后 5
          分钟内执行一次，错过不补。零点档从 00:01 开始，给各平台留出换日时间。
        </p>
        <div className="pop-between">
          <strong>{data.date} · 整点留档</strong>
          <small>
            {!enabled || !today
              ? "点击已留档时段查看"
              : waiting
                ? current + " 档等待采集"
                : "下一档 " + next}
          </small>
        </div>
        <div className="pop-schedule" role="group" aria-label="整点热榜留档">
          {data.hours.map((hour) => {
            const saved = data.slots.find((s) => s.id === hour);
            const open = !!saved && saved.status !== "failed";
            const upcoming = today && enabled && hour === next;
            const state = saved
              ? saved.status === "failed"
                ? "未取到"
                : saved.status === "partial"
                  ? "部分留档"
                  : "已留档"
              : today && hour === current
                ? "当前档"
                : upcoming
                  ? "下一档"
                  : "";
            return (
              <button
                type="button"
                key={hour}
                disabled={!open}
                className={open ? "saved" : upcoming ? "next" : undefined}
                aria-current={data.slot === hour ? "time" : undefined}
                aria-label={hour + " " + (state || "无留档")}
                onClick={() => {
                  c.pick(hour);
                  close();
                }}
              >
                <b>{hour}</b>
                {state && <small>{state}</small>}
              </button>
            );
          })}
        </div>
        <p className="pop-muted">
          请保持本机唤醒、联网，后台持续运行。同花顺使用扶摇额度，东财和财联社读取公开榜。休市日显示最近收盘价。
        </p>
        <div className="pop-between">
          <small>00:00 为首档，涨分只比较同日相邻整点。</small>
          <button
            className={"btn " + (enabled ? "" : "gold")}
            disabled={c.busy || c.loading}
            onClick={() => void c.perform("plan")}
          >
            {enabled ? "关闭自动采集" : "开启自动采集"}
          </button>
        </div>
        <hr />
        <h3>手动采集</h3>
        {data.date !== data.today ? (
          <p>此处仅回看 {data.date}，回到今天后可采集当前榜单。</p>
        ) : (
          <>
            <p>
              {manual
                ? "整点窗口外可手动采集，每小时限一次。单独留档，不参与整点涨分。"
                : "当前位于 " +
                  current +
                  " 的采集窗口。本次结果记入当前档，已有结果不覆盖。"}
            </p>
            {data.job?.status === "failed" && (
              <p className="pop-caution">
                {data.job.error_summary || "本次未取得榜单"}。当前档不重复请求。
              </p>
            )}
            {data.job?.status === "cancelled" && (
              <p className="pop-muted">本档任务已取消，下一档可再次采集。</p>
            )}
            {data.ths_gap && (
              <p className="pop-muted">{data.ths_gap}。其余来源仍可采集。</p>
            )}
            <button
              className="btn"
              disabled={c.busy || c.loading || !!task || !data.can_capture}
              onClick={() => void c.perform("capture")}
            >
              {task
                ? task.status === "paused"
                  ? "采集已暂停"
                  : "正在采集…"
                : !data.can_capture
                  ? "当前档已留档或已有任务"
                  : manual
                    ? "采集当前热榜"
                    : "采集 " + current + " 档"}
            </button>
          </>
        )}
        {(c.notice || c.fault) && (
          <p role="status" className={c.fault ? "up" : ""}>
            {c.fault || c.notice}
          </p>
        )}
      </div>
    </Modal>
  );
}

export function Scoring({ data, close }: { data: Data; close: () => void }) {
  const example = data.items.find((row) => row.count === 3);
  return (
    <Modal title="热度分和涨分怎么算" onClose={close}>
      <div className="modal-body ui-view pop-help">
        <h3>单榜热度分</h3>
        <p>
          前 30 名按名次换算，热度分 =（31 − 名次）÷ 30 × 100。第 1 名 100
          分，第 30 名 3.3 分。三个来源都只展示前 30 名。
        </p>
        <h3>三榜分</h3>
        <p>
          同花顺、东方财富、财联社等权。各榜第 1 至 30 名对应 30 至 1
          个积分，确认在前 30 外不计积分。总积分除以 90 再乘 100，保留一位小数。
        </p>
        {full(data) && example ? (
          <p className="pop-sample">
            {example.name}本档在三家分别排{" "}
            {sources.map((k) => example.ranks[k].rank).join("、")}{" "}
            名，三榜分为（
            {sources.map((k) => 31 - example.ranks[k].rank!).join(" + ")}）÷ 90
            × 100 = {score(example.score)}。
          </p>
        ) : (
          <p className="pop-sample">
            三家前 30 均可核验时才有三榜分。缺档时保留各榜的有效名次和分数。
          </p>
        )}
        <h3>涨分</h3>
        <p>
          本档显示分减去上档显示分。只比较同一日相邻整点，连续入围才计算。首档和缺档留空，新进与退出单独标注。同花顺午评留档仅与前一交易日的午评比较。
        </p>
        <p className="pop-muted">
          分数反映关注度。原始热度来自同花顺，股价涨幅取本机已发布的收盘行情。
        </p>
      </div>
    </Modal>
  );
}
