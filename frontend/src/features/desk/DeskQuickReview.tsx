/** One screen for a dated observation. All drill-downs share the full view's
 * retained frame and actions, including cases with no comparable predecessor. */
import { type ReactNode } from "react";
import { ArrowRight, ChevronDown, ChevronRight } from "lucide-react";
import type { Row } from "../../lib/api";
import { compactQuantity, integer, num } from "../../lib/format";
import type { DeskFrame } from "../market/IntradayMainline";
import { FocusMembership } from "../market/ReviewFocus";
import { isCalendarDate } from "../../components/marketDate";
import { Change, Head, Note } from "./Prototype";
import ReplayLink from "./DeskReplay";
import type { CycleTools } from "./DeskCycle";
import { boardName, boardCount, boardWindow, type pulseAt } from "./pulseData";
import { stageHref, stageLabel, stages, type Stage } from "./navigation";
import { finite } from "./deskData";

type Details = readonly [string, string, ReactNode?];
type Open = (key: string) => void;
type Args = {
  pulse: NonNullable<ReturnType<typeof pulseAt>>;
  date: string;
  slot: string;
  samples: Map<string, Row>;
  frame: DeskFrame;
  tools: CycleTools;
  evidence?: Row | null;
  error?: string;
  noon?: ReactNode;
  items: Details[];
  open: Open;
  charts: ReactNode;
  overview: ReactNode;
  explain: () => void;
  coverage: () => void;
};
function KeyChanges({
  date,
  slot,
  samples,
  evidence,
  error,
  open,
}: Pick<Args, "date" | "slot" | "samples" | "evidence" | "error" | "open">) {
  const sample = samples.get(slot);
  const s =
    evidence &&
    sample?.id &&
    evidence.id === sample.id &&
    evidence.slot === slot &&
    evidence.date === date &&
    evidence.collected_end_at === sample.collected_end_at
      ? evidence
      : null;
  const change = boardWindow(s, samples);
  const groups = change?.groups;
  const relay = s?.relay_feedback?.prior_session;
  const prior =
    isCalendarDate(relay?.date) &&
    relay.date < date &&
    ["observed", "partial"].includes(relay.state) &&
    relay.priced > 0 &&
    [relay.up, relay.flat, relay.down].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) &&
    relay.up + relay.flat + relay.down === relay.priced;
  const levels = s?.ladder;
  const changes = [
    ["new_sealed", "新封"],
    ["opened", "开板"],
    ["new_limit_down", "新跌停"],
  ] as const;
  return (
    <section data-desk-section="板况变化" className="card desk-key-card">
      <Head
        title={
          change
            ? "较 " + stageLabel(change.baseline_slot) + " 变化"
            : "当档板况"
        }
      >
        <button
          type="button"
          className="link"
          onClick={() => open(change ? "change" : "ladder")}
        >
          {change ? "本段板况" : "封板梯队"} <ChevronRight size={14} />
        </button>
      </Head>
      {!s ? (
        <div className="padx">
          <Note warm={!!(error || evidence)}>
            {error ||
              (evidence
                ? "快照与本档不一致，请重新读取。"
                : "正在读取本档板况…")}
          </Note>
        </div>
      ) : change ? (
        <div className="desk-key-list">
          {changes.map(([key, label]) => {
            const group = groups?.[key],
              count = boardCount(group);
            const rows: Row[] =
              count !== "—" && Array.isArray(group.items)
                ? group.items
                    .filter((r: Row) => {
                      const q = r?.quote_context;
                      return (
                        r?.instrument_id &&
                        (!q ||
                          (q.snapshot_id === s.id &&
                            q.date === date &&
                            q.slot === slot))
                      );
                    })
                    .slice(0, Math.min(group.count, 3))
                : [];
            return (
              <div key={key}>
                <span>{label}</span>
                <b>{count}</b>
                <div>
                  {rows.map((r) => (
                    <span className="key-replay" key={r.instrument_id}>
                      <ReplayLink
                        compact
                        id={r.instrument_id}
                        name={r.name || r.instrument_id}
                        point={{
                          date,
                          slot,
                          snapshot_id: s.id,
                          observed_at: s.collected_end_at,
                        }}
                      />
                      {key === "new_sealed" &&
                        r.limit_up_state === "sealed" &&
                        boardName(r.board_count) !== "—" && (
                          <small className="tag">
                            {boardName(r.board_count)}
                          </small>
                        )}
                    </span>
                  ))}
                  {!rows.length && (
                    <small>
                      {count === "—"
                        ? "缺少可比证据"
                        : count === "0"
                          ? "暂无新增"
                          : "仅有数量"}
                    </small>
                  )}
                  {rows.length > 0 && group.count > rows.length && (
                    <button className="link" onClick={() => open("change")}>
                      另 {group.count - rows.length} 只
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="padx">
          <div className="desk-key-empty">
            {levels && (
              <>
                <b>暂封 {integer(levels.sealed_count)} 只</b>　首板{" "}
                {integer(levels.first_board_count)} 只　多板{" "}
                {integer(levels.multi_board_count)} 只
              </>
            )}
          </div>
          <p className="sub">
            {slot === "0935"
              ? "当日首档，竞价与盘中名单分开看。"
              : "缺少可比前档，仅显示当前留存的板况。"}
          </p>
        </div>
      )}
      {s && (
        <div className="footnote spread">
          <span>
            {prior
              ? "昨日涨停股 · " +
                relay.up +
                " 涨 / " +
                relay.down +
                " 跌" +
                (relay.flat ? " / " + relay.flat + " 平" : "")
              : "昨日涨停反馈待核"}
            {change &&
            changes.some(
              ([k]) => groups?.[k]?.state === "partial" && groups[k].count > 0,
            )
              ? "　≥ 为已知下限"
              : ""}
          </span>
          <button type="button" className="link" onClick={() => open("relay")}>
            昨日反馈 <ChevronRight size={13} />
          </button>
        </div>
      )}
    </section>
  );
}
function KeyDirections({
  frame,
  tools,
}: {
  frame: DeskFrame;
  tools: CycleTools;
}) {
  const { point, data, topic, error, loading, reload } = frame;
  const focus = data?.focus;
  return (
    <section data-desk-section="本档主线" className="card desk-key-card">
      <Head
        title={
          <span
            tabIndex={-1}
            ref={(node) => frame.headingRef(node?.closest("h2") ?? null)}
          >
            本档主线
          </span>
        }
      >
        <button
          type="button"
          className="link"
          onClick={() => tools.open("compare")}
        >
          主线对照 <ChevronRight size={14} />
        </button>
      </Head>
      {point && focus && data.state === "available" ? (
        <div className="desk-key-focus">
          <FocusMembership data={focus} point={point} />
          {(["primary", "challenger"] as const).map((side) => {
            const row = focus[side];
            return (
              <div key={side}>
                <div className="wrap">
                  <span
                    className={"tag " + (side === "primary" ? "amber" : "")}
                  >
                    {side === "primary" ? "主观察" : "挑战者"}
                  </span>
                  {row ? (
                    topic(
                      row,
                      point,
                      <>
                        {row.topic.name}
                        <ChevronRight size={14} />
                      </>,
                      "link ink",
                    )
                  ) : (
                    <span className="sub">暂无符合条件的方向</span>
                  )}
                </div>
                {row && (
                  <span>
                    独立响应 <b>{integer(row.independent_count)}</b> 只
                    {side === "challenger"
                      ? " · 扣重 " + integer(row.net_count) + " 只"
                      : ""}{" "}
                    <span title="相对市场的中位超额，单位为百分点">
                      中位超额{" "}
                      <b>
                        {row.median_excess > 0 ? "+" : ""}
                        {num(row.median_excess)}
                      </b>
                    </span>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      ) : (
        <div className="padx">
          <Note warm={!!error}>
            {error ||
              data?.reason ||
              focus?.reason ||
              (loading ? "正在核对本档主线…" : "暂无可核验的主线。")}{" "}
            <button
              className="link"
              type="button"
              disabled={loading}
              onClick={reload}
            >
              重新读取
            </button>
          </Note>
        </div>
      )}
      <div className="footnote spread">
        <span>
          {point?.available_at
            ? "可知于 " + point.available_at.slice(11, 19)
            : "主线资料待核"}
          {data?.replay ? " · 事后回放" : ""}
        </span>
        <button
          type="button"
          className="link"
          onClick={() => tools.open("risk")}
        >
          分歧与风险 <ChevronRight size={13} />
        </button>
      </div>
    </section>
  );
}
export default function DeskQuickReview(args: Args) {
  const {
    frame,
    tools,
    pulse,
    date,
    slot,
    items,
    open,
    charts,
    overview,
    noon,
    explain,
    coverage,
  } = args;
  const b = pulse.market.breadth || {};
  const index = pulse.quotes.find((row) => row.instrument_id === "000001.SH");
  const next = stages[stages.indexOf(slot as Stage) + 1];
  const direct = noon
    ? ["brief", "heightList", "next", "themes"]
    : ["brief", "ladder", "broken", "themes"];
  const extra = items.filter(
    ([k]) =>
      !direct.includes(k) &&
      !(
        noon ? ["review", "score", "prior"] : ["change", "relay", "risk"]
      ).includes(k),
  );
  const chips = (list: Details[]) => (
    <>
      {list.map(([k, t]) => (
        <button
          type="button"
          className="btn small"
          key={k}
          onClick={() => open(k)}
        >
          {t}
        </button>
      ))}
    </>
  );
  return (
    <div className="ui-view" data-ui-page="quick-review">
      <div className="stack">
        <section className="card desk-quick-line" data-desk-section="当档行情">
          {!noon && (
            <strong>
              {stageLabel(slot)}
              <small className="meta">
                {" "}
                · 实采至 {pulse.cutoff.slice(11, 19)}
              </small>
            </strong>
          )}
          <span>
            上证指数 <b>{num(index?.close)}</b>
            <Change value={index?.change_pct} />
          </span>
          <span>
            上涨 <b className="up">{integer(b.up)}</b>
          </span>
          <span>
            下跌 <b className="dn">{integer(b.down)}</b>
          </span>
          <span>
            成交额 <b>{compactQuantity(pulse.overview.total_amount)}</b>
          </span>
          <button type="button" className="link" onClick={coverage}>
            {finite(b.valid) && b.observed > b.valid
              ? "可比 " + integer(b.valid) + " / " + integer(b.observed)
              : "本档口径"}
          </button>
        </section>
        <div className="desk-key-grid">
          {noon || <KeyChanges {...args} />}
          <KeyDirections frame={frame} tools={tools} />
        </div>
        <nav className="desk-quick-actions" aria-label="本档核对">
          {chips(items.filter(([k]) => direct.includes(k)))}
          <button
            type="button"
            className="btn small"
            onClick={() => tools.open("history")}
          >
            跨日演变
          </button>
          <details className="desk-review-fold">
            <summary>
              更多明细 <ChevronDown size={14} />
            </summary>
            <div className="wrap">
              {chips(extra)}
              <button
                type="button"
                className="btn small"
                onClick={() => tools.open("proof")}
              >
                判断依据
              </button>
              <button type="button" className="btn small" onClick={explain}>
                逐档读数
              </button>
            </div>
          </details>
          {next && (
            <a className="btn small desk-advance" href={stageHref(date, next)}>
              继续至{stageLabel(next)} <ArrowRight size={14} />
            </a>
          )}
        </nav>
        <details className="desk-review-fold desk-quick-charts">
          <summary>
            指数走势与市场广度 <ChevronDown size={15} />
          </summary>
          {charts}
        </details>
        {overview}
      </div>
    </div>
  );
}
