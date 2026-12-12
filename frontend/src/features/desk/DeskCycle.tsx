/** 35-cycle — a cycle belongs to one validated day, slot and snapshot. */
import { useThemeRoute, type ThemeTarget } from "./useThemeRoute";
import ReplayLink from "./DeskReplay";
import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  ArrowRightLeft,
  ArrowUpRight,
  BookOpen,
  CalendarRange,
  ChevronRight,
  Clock,
  Focus,
  Layers,
  RefreshCw,
} from "lucide-react";
import { Modal } from "../../components/UI";
import { integer, num } from "../../lib/format";
import type { DeskFrame, Point } from "../market/IntradayMainline";
import type { Position } from "../market/ReviewFocus";
import type { CloseStocks } from "../market/ReviewStock";
import { boundHeight, type ReviewHeightData } from "../market/ReviewHeight";

import { responseLabels } from "../market/mainlineResponse";
import {
  boundDirection,
  clockValue,
  currentRisks,
  currentRoles,
  phases,
  roleText,
  samePoint,
  within,
} from "./mainlineEvidence";
import DeskBranches from "./DeskBranches";
import DeskEvolution from "./DeskEvolution";
import { boundThemes } from "../market/ReviewThemes";
import { stageLabel } from "./navigation";
import {
  CycleArchive,
  CycleHeight,
  CycleRisks,
  CycleChanges,
} from "./DeskEvidence";
import { Change, DataRows, Head, Note, DialogFoot } from "./Prototype";

const panels = {
  archive: "方向档案",
  proof: "判断依据",
  height: "市场与成员高度",
  moves: "本档变化",
  risk: "分歧与风险",
  themes: "题材与分支",
  history: "跨日演变",
  compare: "主观察与挑战者",
};
type Panel = keyof typeof panels;
type Side = "primary" | "challenger";
type Group = ReviewHeightData["market"];
type Timestamp = { date: string | null; slot: string };
const when = (point: Timestamp, day?: string) =>
  (point.date !== day ? (point.date?.slice(5) || "下一交易日") + " " : "") +
  stageLabel(point.slot);
function heightLabel(group: Group | null | undefined) {
  if (!group || group.state === "unknown") return "待核";
  return group.highest
    ? (group.state !== "available" || group.unknown_count !== 0 ? "≥ " : "") +
        group.highest +
        " 板"
    : group.sealed_count === 0 && group.unknown_count === 0
      ? "未封"
      : "待核";
}
export function FrameBadge({
  quote: q,
  closing = false,
}: {
  quote?: CloseStocks[string];
  closing?: boolean;
}) {
  const up = q?.state === "limit_up",
    down = q?.state === "limit_down";
  const tag = up
    ? (closing ? "涨停" : "暂封") +
      (q.board_count
        ? " · " + (q.board_count === 1 ? "首板" : q.board_count + " 连板")
        : "")
    : down
      ? "跌停"
      : q?.change_pct != null && q.change_pct <= -5
        ? "大跌"
        : "";
  return (
    <span className="cycle-price" title={q?.reason || undefined}>
      {tag && (
        <span
          className={"tag " + (up ? "ec-up" : down ? "ec-down" : "ec-fall")}
        >
          {tag}
        </span>
      )}
      {q?.state === "unknown" && q.change_pct != null && q.change_pct < 0 && (
        <small>涨跌停待核</small>
      )}
      <Change value={q?.change_pct} />
    </span>
  );
}

export function CycleColumn({
  side,
  row,
  height,
  point,
  quotes,
  topic,
  onHeight,
  inspect,
}: {
  side: Side;
  row?: Position | null;
  height?: Group | null;
  point: Point;
  quotes?: CloseStocks;
  topic: DeskFrame["topic"];
  onHeight: () => void;
  inspect?: (id: string) => void;
}) {
  const second = side === "challenger";
  const valid =
    height?.state !== "unknown"
      ? boundDirection(height, row, point.date)
      : null;
  const flag = (
    <span className="ec-flag">
      {second ? <ArrowRightLeft size={15} /> : <Focus size={15} />}
      {second ? "挑战者" : "主观察"}
    </span>
  );
  if (!row)
    return (
      <article className={"ec-card " + side}>
        {flag}
        <div className="empty">
          <h3>本档空缺</h3>
          <p>没有足够的独立响应，暂不补位。</p>
        </div>
      </article>
    );
  const events = [
    when(row.confirmed_at, point.date) + " 确认",
    row.core_change_at && when(row.core_change_at, point.date) + " 跟踪股更替",
    row.repair_at && when(row.repair_at, point.date) + " 方向修复",
  ].filter(Boolean);
  const stock = (id: string, name: string) =>
    inspect ? (
      <button
        type="button"
        className="link ink"
        title={
          id + (point.slot === "close" ? " · 查看收盘资料" : " · 查看所选档")
        }
        onClick={() => inspect(id)}
      >
        {name}
        <ArrowUpRight size={13} />
      </button>
    ) : (
      name
    );
  return (
    <article className={"ec-card " + side}>
      <div className="spread">
        <div className="wrap">
          {flag}
          {topic(
            row,
            point,
            <>
              {row.topic.name}
              <ChevronRight size={16} />
            </>,
            "ec-name",
          )}
        </div>
        <span className="ec-state">
          {phases[row.phase] || "待核对"}
          {row.second_wave ? " · 二次启动" : ""}
        </span>
      </div>
      <div className="ec-points meta">{events.join("　·　")}</div>
      <div className="ec-metrics">
        <div>
          <small>独立响应</small>
          <b>{integer(row.independent_count)}</b> 只
          {second && <i>扣重后 {integer(row.net_count)} 只</i>}
        </div>
        <div>
          <small>中位超额</small>
          <b
            className={
              row.median_excess > 0 ? "up" : row.median_excess < 0 ? "dn" : ""
            }
          >
            {row.median_excess > 0 ? "+" : ""}
            {num(row.median_excess)}
          </b>{" "}
          <span>百分点</span>
        </div>
        <button type="button" className="ec-stat-btn" onClick={onHeight}>
          <small>{point.slot === "close" ? "涨停" : "暂封"} / 最高</small>
          <strong>
            {valid?.sealed_count != null && valid.unknown_count === null
              ? "≥"
              : ""}
            {integer(valid?.sealed_count)} 只 · {heightLabel(valid)}{" "}
            <ChevronRight size={13} />
          </strong>
        </button>
      </div>
      <div className="ec-rows">
        {currentRoles(row, point).map((r) => (
          <div className="ec-line" key={r.instrument_id}>
            <div className="wrap">
              {stock(r.instrument_id, r.name)}
              <small className="ec-role">
                {r.replacement_at
                  ? "接替跟踪"
                  : r.core
                    ? "跟踪股"
                    : responseLabels[r.role] || "待核"}
              </small>
              {r.core && r.role === "leader" && <small>曾居前二</small>}
            </div>
            <FrameBadge
              closing={point.slot === "close"}
              quote={quotes?.[r.instrument_id]}
            />
          </div>
        ))}
      </div>
      {row.role_gap && <small>{row.role_gap}</small>}
      {row.core_risk_at?.date === point.date &&
        within(row.core_risk_at, point) && (
          <small
            className={
              samePoint(row.core_risk_at, point) ? "ec-risk current" : "ec-risk"
            }
          >
            {samePoint(row.core_risk_at, point)
              ? "本档跟踪股负反馈"
              : "日内回看"}{" "}
            · {when(row.core_risk_at, point.date)}
          </small>
        )}
      {currentRisks(row, point).map((r) => (
        <div className="ec-line" key={r.instrument_id + r.at.snapshot_id}>
          <span className="meta">
            {samePoint(r.at, point) ? "本档" : "日内回看"} ·{" "}
            {when(r.at, point.date)} {stock(r.instrument_id, r.name)} {r.cause}
          </span>
          <FrameBadge
            closing={point.slot === "close"}
            quote={quotes?.[r.instrument_id]}
          />
        </div>
      ))}
      <div className="ec-more">
        <span className="meta">
          {row.selection === "retained"
            ? "昨日首位延续"
            : row.rank
              ? "本档第 " + row.rank + " 位"
              : "前三外"}{" "}
          · {row.coverage.join(" / ")} 可比
        </span>
        {topic(
          row,
          point,
          <>
            原档与轮次
            <ChevronRight size={14} />
          </>,
          "link",
        )}
      </div>
    </article>
  );
}
export type CycleTools = {
  directory: ReactNode;
  open: (key: Panel, theme?: string) => void;
};
export default function DeskCycle({
  frame,
  date,
  slot,
  children,
  onStock,
  canClose,
  compact,
}: {
  frame: DeskFrame;
  date: string;
  slot: string;
  compact?: (tools: CycleTools) => ReactNode;
  children: (tools: CycleTools) => ReactNode;
  onStock?: (id: string) => void;
  canClose: boolean;
}) {
  const [history, setHistory] = useState<Panel[]>([]);
  const panel = history.at(-1);
  const [target, setTarget] = useState<ThemeTarget>();
  const writeRoute = useThemeRoute(date, slot, true, (at) => {
    setTarget(at ?? undefined);
    if (at) {
      setHistory(["history"]);
      setTheme(at.key);
    } else setHistory((v) => (v.includes("history") ? [] : v));
  });
  const back = () => {
    if (panel === "history") {
      writeRoute(false);
      setTarget(undefined);
    }
    setHistory((v) => v.slice(0, -1));
  };
  const setPanel = (key: Panel | null) =>
    setHistory((v) =>
      key === null
        ? []
        : v.includes(key)
          ? v.slice(0, v.indexOf(key) + 1)
          : [...v, key],
    );
  const archive = () => open("archive");
  const [theme, setTheme] = useState<string>();
  const [side, select] = useState<Side | "market">("market");
  const [selected, setSelected] = useState<{
    id: string;
    point: Point;
    quote?: CloseStocks[string];
  }>();
  const { data, point, topic, loading, error, reload } = frame;
  const focus = data?.focus;
  const code =
    selected && point && samePoint(selected.point, point) ? selected.id : "";
  function inspect(id: string, quote?: CloseStocks[string]) {
    setSelected(point && id ? { id, point, quote } : undefined);
  }
  const { primary, challenger, previous } = focus || {};
  const next = primary?.next_check;
  const themes = point ? boundThemes(data?.themes, point) : undefined;
  const heights = point ? boundHeight(data?.height, point) : undefined;
  function open(key: Panel, initial?: string) {
    if (key === "history") {
      setTarget(undefined);
      writeRoute(true, initial);
    } else if (panel === "history" && history.includes(key)) {
      writeRoute(false);
      setTarget(undefined);
    }
    setPanel(key);
    setTheme(initial);
    if (key === "height") select("market");
  }
  function tier(key: Side | "market") {
    select(key);
    setPanel("height");
  }
  const time = point?.available_at?.slice(11, 19);
  const heading = (
    <div className="wrap">
      <h2 tabIndex={-1} ref={frame.headingRef}>
        本档主线
      </h2>
      <small className="meta">
        {date}　{stageLabel(slot)}
        {time ? "　·　" + time + " 可知" : ""}
      </small>
    </div>
  );
  const unavailable = (
    <Note warm={!!error}>
      {error ||
        data?.reason ||
        focus?.reason ||
        (loading ? "正在核对本档留档…" : "本档暂无可核对的主线证据。")}{" "}
      <button className="link" disabled={loading} onClick={reload}>
        重新读取
      </button>{" "}
      <button className="link" onClick={archive}>
        查看档案
      </button>
    </Note>
  );
  const pair =
    point && focus && data?.state === "available" ? (
      <div className="ec-pair">
        {(["primary", "challenger"] as const).map((key) => (
          <CycleColumn
            key={key}
            side={key}
            row={focus[key]}
            height={heights?.[key]}
            point={point}
            quotes={data.slot_stocks}
            topic={topic}
            inspect={inspect}
            onHeight={() => tier(key)}
          />
        ))}
      </div>
    ) : null;
  const directory = (
    <section className="card">
      <Head title="方向原档">
        <button type="button" className="link" onClick={archive}>
          全部留存
          <ChevronRight size={14} />
        </button>
      </Head>
      <div className="padx ec-dir">
        {point && data?.items.length ? (
          data.items.map((item) => (
            <div key={item.topic.key + item.round_id}>
              {topic(
                item,
                point,
                <>
                  <span>
                    {item.topic.name}{" "}
                    <small className="meta">
                      {phases[item.phase] || "阶段待核"}
                    </small>
                  </span>
                  <span>
                    独立响应 {integer(item.observation?.independent?.length)}{" "}
                    只　
                    <ChevronRight size={14} />
                  </span>
                </>,
                "link ink",
              )}
            </div>
          ))
        ) : (
          <p className="sub">{data?.reason || "当前档位未留存方向。"}</p>
        )}
      </div>
      <div className="footnote">
        本档独立响应和本轮累计名单分开核对，同一股票可以属于多个方向。
      </div>
    </section>
  );
  const nav = (key: Panel) => (
    <button className="link" type="button" onClick={() => open(key)}>
      {panels[key]}
      <ChevronRight size={14} />
    </button>
  );
  const roles = [primary, challenger].flatMap((item) =>
    item && point
      ? currentRoles(item, point)
          .filter((r) => r.instrument_id === code)
          .map((r) => ({ ...r, topic: item.topic.name, key: item.topic.key }))
      : [],
  );
  const quote = data?.slot_stocks?.[code] ?? selected?.quote;

  const coverage = data?.coverage;
  return (
    <>
      {compact ? (
        compact({ directory, open })
      ) : (
        <>
          <div className="ui-view" data-ui-page="cycle">
            <section className="ec-stage" data-desk-section="本档主线">
              <div className="spread">
                {heading}
                <div className="wrap">
                  <button
                    type="button"
                    className="link ink"
                    onClick={() => tier("market")}
                  >
                    市场最高 {heightLabel(heights?.market)}
                    <ChevronRight size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => open("proof")}
                  >
                    <BookOpen size={16} />
                    判断依据
                  </button>
                  {slot === "noon" && (
                    <>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() => open("themes")}
                      >
                        题材与分支
                      </button>
                      <button
                        type="button"
                        className="btn small warm"
                        onClick={() => open("history")}
                      >
                        <CalendarRange size={15} />
                        跨日演变
                      </button>
                    </>
                  )}
                </div>
              </div>
              {pair || unavailable}
              {pair && (
                <div className="ec-baseline">
                  {previous && (
                    <span>
                      昨日首位　<b>{previous.topic.name}</b>　
                      {integer(previous.independent_count)} →{" "}
                      {integer(previous.current_count)} 只独立响应 · 其中{" "}
                      {integer(previous.repeated_count)} 只重合
                    </span>
                  )}
                  <div className="spread">
                    <span>
                      <Clock size={14} /> 下次核验　
                      <b>{next ? when(next) : "待核"}</b>　
                      {next?.reason || "不补设条件"}
                    </span>
                    <span className="wrap">
                      {nav("moves")}
                      {nav("risk")}
                      <button className="link" type="button" onClick={archive}>
                        查看档案
                        <ChevronRight size={14} />
                      </button>
                    </span>
                  </div>
                </div>
              )}
              <div className="ec-strip card">
                <button
                  type="button"
                  className="link ink"
                  onClick={() => open("compare")}
                >
                  <Layers size={17} />
                  主线对照
                </button>
                <div className="ec-topic">
                  {!!themes?.items.length && <small>本档暂封</small>}
                  {themes?.items.length ? (
                    themes.items.map((t) => (
                      <button
                        type="button"
                        className="ec-item"
                        onClick={() => open("themes", t.key)}
                        key={t.key}
                        title={t.status}
                      >
                        {t.name} <b>{integer(t.sealed)} 只</b>
                      </button>
                    ))
                  ) : (
                    <small>{themes?.reason || "题材证据待核"}</small>
                  )}
                </div>
                {slot !== "noon" && (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => open("history")}
                  >
                    <CalendarRange size={15} />
                    跨日演变
                    <ArrowRight size={14} />
                  </button>
                )}
              </div>
            </section>
          </div>
          {children({ directory, open })}
        </>
      )}
      {panel && (
        <Modal
          title={panels[panel] + " · " + date + " " + stageLabel(slot)}
          onClose={back}
          wide
          escapeUnderStock
        >
          <div
            key={panel}
            className={"modal-body desk-cycle-panel desk-cycle-" + panel}
          >
            {point && data ? (
              panel === "themes" ? (
                <DeskBranches
                  data={themes}
                  selected={theme}
                  change={setTheme}
                  history={(key) => open("history", key)}
                  replay={data.replay}
                  onStock={canClose ? onStock : undefined}
                  alternatives={
                    <div className="wrap">
                      {frame.slotOptions
                        .filter((o) => o.key !== slot)
                        .map((o) => (
                          <button
                            key={o.key}
                            className="btn small"
                            onClick={() => {
                              setPanel(null);
                              frame.selectSlot(o.key);
                            }}
                          >
                            {o.label}
                          </button>
                        ))}
                    </div>
                  }
                />
              ) : panel === "history" ? (
                <DeskEvolution
                  linked
                  data={themes}
                  initialPanel={target?.panel}
                  initialTheme={theme}
                  quotes={data.slot_stocks}
                  branches={(key) => open("themes", key)}
                />
              ) : (
                <div className="ui-view" key={panel}>
                  <div className="stack">
                    <div className="spread">
                      <b>
                        {point.date}　·　{stageLabel(point.slot)}
                      </b>
                      <span className="meta">
                        可知于 {time || "待核"}　·　
                        {data.replay ? "事后回放" : "原档留存"}
                      </span>
                    </div>
                    {panel === "archive" ? (
                      <CycleArchive
                        data={data}
                        point={point}
                        topic={topic}
                        inspect={inspect}
                        all={frame.archive}
                      />
                    ) : panel === "height" ? (
                      <CycleHeight
                        focus={focus}
                        point={point}
                        inspect={inspect}
                        heights={heights}
                        side={side}
                        select={select}
                      />
                    ) : panel === "moves" ? (
                      <CycleChanges
                        data={data}
                        point={point}
                        topic={topic}
                        inspect={inspect}
                        show={open}
                      />
                    ) : panel === "risk" ? (
                      <CycleRisks
                        data={data}
                        point={point}
                        topic={topic}
                        inspect={inspect}
                      />
                    ) : (
                      <>
                        {panel === "compare" ? (
                          pair
                        ) : (
                          <>
                            <Note>
                              独立响应使用同档报价。挑战者另列与主观察扣重后的样本。盘中暂封仍可能打开，涨幅、板高和响应顺序不能单独证明带动。
                            </Note>
                            {frame.slotOptions.length > 1 && (
                              <label className="field">
                                切换主线观察档位
                                <select
                                  aria-label="切换主线观察档位"
                                  value={slot}
                                  onChange={(e) => {
                                    setPanel(null);
                                    frame.selectSlot(e.target.value);
                                  }}
                                >
                                  {frame.slotOptions.map((option) => (
                                    <option key={option.key} value={option.key}>
                                      {option.label}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                            {coverage && (
                              <dl className="dl">
                                <dt>市场可比</dt>
                                <dd>
                                  {integer(coverage.comparable_count)} /{" "}
                                  {integer(coverage.market_declared)} 只
                                </dd>
                                <dt>同档量能</dt>
                                <dd>{integer(coverage.same_slot_count)} 只</dd>
                                <dt>可比方向</dt>
                                <dd>
                                  {integer(coverage.topics_comparable)} /{" "}
                                  {integer(coverage.topics_scanned)}
                                </dd>
                              </dl>
                            )}
                            {[primary, challenger].map((row) =>
                              row ? (
                                <article
                                  className="card pad"
                                  key={row.round_id}
                                >
                                  <h3>{row.topic.name}</h3>
                                  <p className="sub">
                                    首次观察 {when(row.started_at)} · 确认{" "}
                                    {when(row.confirmed_at)} · 轮次{" "}
                                    {row.round_id}
                                  </p>
                                  <p>
                                    独立响应 {integer(row.independent_count)} 只
                                    · 扣重后 {integer(row.net_count)} 只 ·
                                    中位超额 {num(row.median_excess)} 个百分点
                                  </p>
                                  {row.core_risks
                                    ?.filter((r) => within(r.at, point))
                                    .map((r) => (
                                      <p
                                        key={r.instrument_id + r.at.snapshot_id}
                                      >
                                        {when(r.at)}　{r.name}　{r.cause}
                                      </p>
                                    ))}
                                </article>
                              ) : null,
                            )}
                            {focus?.excluded?.map((x) => (
                              <p className="sub" key={x.topic.key}>
                                {x.topic.name}　独立响应 {x.independent_count}{" "}
                                只，扣重后 {x.net_count} 只。{x.reason}
                              </p>
                            ))}
                            {focus?.reason && <Note>{focus.reason}</Note>}
                          </>
                        )}
                        <div className="wrap">
                          <button
                            type="button"
                            className="btn"
                            onClick={() => open("themes")}
                          >
                            题材与分支
                          </button>
                          {nav("history")}
                          {nav("height")}
                          {nav("moves")}
                          {nav("risk")}
                          <button
                            type="button"
                            className="btn small"
                            onClick={reload}
                            disabled={loading}
                          >
                            <RefreshCw size={14} />
                            重新读取
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                </div>
              )
            ) : (
              <div className="ui-view">{unavailable}</div>
            )}
            <div className="ui-view">
              <DialogFoot
                close={back}
                label={
                  history.length > 1
                    ? "返回" + panels[history[history.length - 2]]
                    : "返回上层"
                }
              />
            </div>
          </div>
        </Modal>
      )}
      {code && (
        <Modal
          title={
            (quote?.name || roles[0]?.name || code) + " · " + stageLabel(slot)
          }
          onClose={() => inspect("")}
          escapeUnderStock
        >
          <div className="modal-body ui-view">
            <div className="stack">
              <div className="spread">
                <span className="mono muted">{code}</span>
                <FrameBadge quote={quote} />
              </div>
              <dl className="dl">
                <dt>观察日期</dt>
                <dd>{date}</dd>
                <dt>可知时间</dt>
                <dd>{time || "待核"}</dd>
                <dt>涨跌停状态</dt>
                <dd>
                  {quote?.state === "limit_up"
                    ? "暂封"
                    : quote?.state === "limit_down"
                      ? "跌停"
                      : quote?.state === "normal"
                        ? "未触及本档涨跌停价"
                        : "待核"}
                </dd>
                <dt>板高</dt>
                <dd>{quote?.board_count ? quote.board_count + " 板" : "—"}</dd>
              </dl>
              {roles.length > 0 && (
                <DataRows
                  caption="角色与时点"
                  heads={["方向", "角色", "首次角色", "最后留档", "留档涨幅"]}
                  rows={roles}
                  align={{
                    0: "left",
                    1: "left",
                    2: "right",
                    3: "right",
                    4: "right",
                  }}
                  sortBy={[
                    (r) => r.topic,
                    roleText,
                    (r) => clockValue(r.role_at),
                    (r) => clockValue(r.last_at),
                    (r) => r.change_pct,
                  ]}
                  cells={(r) => [
                    r.topic,
                    roleText(r),
                    when(r.role_at),
                    when(r.last_at),
                    <Change value={r.change_pct} />,
                  ]}
                  rowKey={(r) => r.key}
                />
              )}
              <Note>
                {quote?.reason ||
                  "涨跌停状态只取同档已核原件，大跌按本档跌幅达到 5% 标注。"}
              </Note>
              {point && point.slot !== "close" ? (
                <ReplayLink
                  id={code}
                  name={quote?.name || roles[0]?.name || code}
                  point={point}
                />
              ) : onStock && canClose ? (
                <button
                  type="button"
                  className="btn solid"
                  onClick={() => onStock(code)}
                >
                  另看 {date.slice(5)} 收盘资料 <ArrowRight size={15} />
                </button>
              ) : (
                <small>该日尚无可核验的收盘资料。</small>
              )}
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}
