import { useState } from "react";
import type { Row } from "../../lib/api";
import { amount, integer, num } from "../../lib/format";
import { BriefText } from "../market/IntradayBriefCard";
import { createStockNavigation } from "../../components/stockNavigation";
import CopyStockCode from "../../components/CopyStockCode";
import { cohortPriceFeedback } from "../market/sentimentCohortPresentation";
import {
  outlookRows as rows,
  outlookLines as lines,
  outlookAxisEvidence,
  outlookChanges,
  outlookCandidateTracking,
  outlookRoutes,
  outlookAction,
} from "../market/marketOutlookPresentation";
import { sentimentMetricView } from "../market/sentimentPresentation";
import { Change, DataRows, Fold, Metrics, Note, Seg } from "./Prototype";
import type { OpenStock } from "./DeskRanks";
import {
  coverageText,
  dated,
  moodPromotion,
  moodTurnover,
  shareText,
  uniqueRow,
} from "./moodData";
import type { MoodReport } from "./moodCycle";
import { MoodCycleEvidence } from "./DeskMoodHistory";
import { finite, indexNames } from "./deskData";
import { iceRule } from "./studioBreadth";

type Context = {
  date: string;
  previous?: string;
  outlook: Row | null;
  insight: Row | null;
};
function Lines({ entries, heading }: { entries: unknown; heading?: string }) {
  const items = lines(entries);
  return (
    <div>
      {heading && <b>{heading}</b>}
      {items.length ? (
        <ul className="context-list mt8">
          {items.map((x, i) => (
            <li key={i}>
              <BriefText text={x} />
            </li>
          ))}
        </ul>
      ) : (
        <p className="sub mt8">未留存对应条目。</p>
      )}
    </div>
  );
}
export function MetricReading({ row: r }: { row: Row }) {
  if (!sentimentMetricView(r).known) return <>待核</>;
  if (r.unit === "%")
    return /ratio|rate|volatility|coverage/.test(r.key) ? (
      <>{shareText(r.value)}</>
    ) : (
      <Change value={r.value} />
    );
  return (
    <span
      className={
        r.key === "up_5pct_count"
          ? "up"
          : r.key === "down_5pct_count"
            ? "dn"
            : ""
      }
    >
      {integer(r.value)} {r.unit}
    </span>
  );
}

export function MoodIndex({ report }: { report: MoodReport }) {
  const list = report.indices.flatMap((item) =>
    item.row ? [{ ...item, row: item.row }] : [],
  );
  return list.length ? (
    <>
      {list.map(({ row: r, state, today, change, distance, volatility }, i) => {
        const values: Record<string, number | null> = {
          index_daily_return_pct: today,
          index_20d_return_pct: change,
          index_ma20_distance_pct: distance,
          index_20d_volatility_pct: volatility,
        };
        return (
          <Fold
            title={
              <>
                {r.name}　
                <span className="tag">
                  {state ? r.state_label : "窗口待核"}
                </span>
              </>
            }
            key={r.instrument_id}
            meta={
              integer(r.sample_count) +
              " / " +
              integer(r.observed_count) +
              " 日"
            }
            expanded={!i}
          >
            <Metrics
              rows={rows(r.metrics).map((x) => [
                <span title={x.formula}>{x.label}</span>,
                <MetricReading row={{ ...x, value: values[x.key] }} />,
                x.reason,
              ])}
            />
            <div className="padx pb sub">
              {r.window_begin || "起点待核"} 至 {r.window_end || "截止日待核"} ·
              严格窗口　{r.scope}
              {lines(r.missing_dates).length > 0 && (
                <p>缺失交易日　{lines(r.missing_dates).join("、")}</p>
              )}
              {lines(r.duplicate_dates).length > 0 && (
                <p>重复交易日　{lines(r.duplicate_dates).join("、")}</p>
              )}
            </div>
          </Fold>
        );
      })}
      <Note>
        {report.sentiment?.index_environment?.scope || "逐指数核验可比窗口。"}
      </Note>
    </>
  ) : (
    <Note warm>当天没有可核验的指数窗口。</Note>
  );
}

function Conditions({ row: r }: { row: Row }) {
  return (
    <div className="pad stack">
      {r.reason && (
        <p>
          <BriefText text={r.reason} />
        </p>
      )}
      {lines(r.missing_conditions).length > 0 && (
        <Lines heading="仍需确认" entries={r.missing_conditions} />
      )}
      <Lines heading="触发条件" entries={r.triggers} />
      {lines(r.actions).length > 0 && (
        <Lines heading="应对" entries={r.actions} />
      )}
      <Lines heading="失效条件" entries={r.invalidations} />
    </div>
  );
}
export function MoodPlan({ date, previous, outlook: o, insight: i }: Context) {
  const plan = o?.plan;
  if (!plan || plan.trigger_state !== "unobserved")
    return <Note warm>选定日期与已留存计划不一致，或当日缺少执行计划。</Note>;
  const next = o?.next_session?.date;
  return (
    <>
      <Note>
        下一交易日 {dated(next) && next > date ? next : ""} ·
        条件尚未触发，须人工核对。{o?.next_session?.calendar_reason}
      </Note>
      <h3>
        <BriefText text={plan.summary || "摘要待核"} />
      </h3>
      {rows(plan.actions).map((a) => (
        <Fold
          title={a.label}
          meta={
            <span className={"mood-action " + outlookAction(a).status}>
              {outlookAction(a).label}
            </span>
          }
          key={a.id}
        >
          <Conditions row={a} />
        </Fold>
      ))}
      <h3>下一交易日情景</h3>
      {rows(plan.scenarios).map((a) => (
        <Fold title={a.label} meta="观察、应对与放弃条件" key={a.id}>
          <Conditions row={a} />
        </Fold>
      ))}
      {i ? (
        <>
          <Fold title="今日变化与参与线索" meta={i.headline?.label}>
            <div className="pad stack">
              {i.headline?.summary && <p>{i.headline.summary}</p>}
              {outlookChanges(i.changes, date)
                .filter((r) => !r.previous_date || r.previous_date === previous)
                .map((r) => (
                  <article key={r.id}>
                    <b>
                      {r.label}　
                      {r.previous_date ? r.previous_date + " → " : ""}
                      {date}
                    </b>
                    <p>
                      <BriefText
                        text={[r.evidence, r.interpretation, r.reason]
                          .filter(Boolean)
                          .join(" ")}
                      />
                    </p>
                    <small className="sub">{r.scope}</small>
                  </article>
                ))}
            </div>
          </Fold>
          {[
            ["opportunities", "机会"],
            ["risks", "风险"],
            ["gaps", "缺档与待核"],
          ].map(([key, label]) => (
            <Fold key={key} title={label} meta={lines(i[key]).length + " 项"}>
              <div className="pad">
                <Lines entries={i[key]} />
              </div>
            </Fold>
          ))}
        </>
      ) : (
        <Note warm>当日机会线索的来源版本待核验。</Note>
      )}
      {plan.notice && <Note>{plan.notice}</Note>}
    </>
  );
}
function ReferencePrices({
  source,
  day,
  candidate,
  caption,
}: {
  source: unknown;
  day: string;
  candidate?: string;
  caption: string;
}) {
  if (!dated(candidate) || candidate > day) return null;
  const data = rows(source).filter(
    (r) =>
      r.date === candidate &&
      Object.hasOwn(indexNames, r.instrument_id) &&
      r.price_basis === "none" &&
      finite(r.low) &&
      finite(r.close) &&
      r.low > 0 &&
      r.close >= r.low,
  );
  const lows = data.filter((r) =>
    uniqueRow(data, "instrument_id", r.instrument_id),
  );
  if (!lows.length) return <Note warm>候选日未留存可核对的指数低点。</Note>;
  return (
    <>
      <h3>{caption}</h3>
      <DataRows
        caption={caption}
        heads={["指数", "日期", "最低", "收盘"]}
        sortBy={[(r) => r.name, (r) => r.date, (r) => r.low, (r) => r.close]}
        align={{ 0: "left", 1: "center" }}
        rows={lows}
        rowKey={(r) => r.instrument_id}
        cells={(r) => [r.name, r.date, num(r.low), num(r.close)]}
      />
      <small>
        候选日指数原始点位，仅作风险参照。{lows.length < 4 && "指数参照未齐。"}
      </small>
    </>
  );
}

function CandidateReplay({
  tracking: t,
  date,
}: {
  tracking: Row | null;
  date: string;
}) {
  if (!t) return <Note warm>本响应未提供可核验的20交易日候选回放。</Note>;
  const observations = rows(t.observations);
  const reason = (r: Row) =>
    [
      r.reason,
      lines(r.broken_indices).length
        ? "跌破参照 " + lines(r.broken_indices).join("、")
        : "",
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <Fold title="近20交易日候选跟踪" meta={t.label || "待核验"}>
      <div className="pad stack">
        <p>{t.reason || "候选后续证据待核验"}</p>
        <p>
          截至 {date}
          {t.candidate_date && " · 候选日 " + t.candidate_date}
          {t.last_observed_date && " · 最近观察 " + t.last_observed_date}
        </p>
        <small>
          {t.window_begin || "窗口起点待核验"} 至 {t.window_end || date} ·
          最多20个市场交易日
          {!t.history_complete && " · 窗口资料有缺口，缺失不视为延续或失效"}
        </small>
        <ReferencePrices
          source={t.index_references}
          day={date}
          candidate={t.candidate_date}
          caption="回放候选日低点参照"
        />
        {observations.length ? (
          <DataRows
            caption="候选之后的逐日证据"
            heads={["交易日", "观察状态", "广度温度", "依据与缺口"]}
            rows={observations}
            size={20}
            sortBy={[
              (r) => r.date,
              (r) => r.label,
              (r) => r.temperature,
              reason,
            ]}
            align={{ 0: "left", 1: "left", 3: "left" }}
            initialOrder={{ column: 0, direction: "asc" }}
            rowKey={(r) => r.date}
            cells={(r) => [
              r.date,
              r.label,
              num(r.temperature, 1),
              <div className="ui-wrap">{reason(r)}</div>,
            ]}
          />
        ) : (
          <p>窗口内尚无可展示的后续观察。</p>
        )}
        <Lines entries={t.conditions} />
        <p>{t.notice || "仅使用候选日至所选观察日的留存证据，不确认底部。"}</p>
      </div>
    </Fold>
  );
}
function BottomWatch({ date, outlook: o, insight: i }: Context) {
  const stage = o?.bottom_watch;
  if (
    !stage ||
    stage.confirmed !== false ||
    (stage.candidate_date && stage.candidate_date !== date)
  )
    return <Note warm>没有可核验的短底观察。</Note>;
  const ice = (value: unknown, complete: boolean, unit: string) =>
    Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 5
      ? (complete ? "" : "至少 ") + integer(value) + " " + unit
      : "待核验";
  return (
    <>
      <h3>{stage.label || "状态待核"}</h3>
      <p>
        <BriefText text={stage.reason || "缺少当日判断依据。"} />
      </p>
      <Note>{stage.scope || "短底观察仅作复核。"}</Note>
      {stage.lookback_sessions === 5 && (
        <dl className="dl">
          <dt>前 5 日冰点次数</dt>
          <dd>
            {ice(stage.recent_ice_count, stage.recent_ice_count_complete, "次")}
          </dd>
          <dt>截至前日连续冰点</dt>
          <dd>
            {ice(stage.prior_ice_streak, stage.prior_ice_streak_complete, "日")}
          </dd>
        </dl>
      )}
      <ReferencePrices
        source={stage.index_references}
        day={date}
        candidate={stage.candidate_date}
        caption="候选日低点参照"
      />
      <Lines heading="后续确认条件" entries={stage.confirmation_conditions} />
      <Lines heading="失效条件" entries={stage.invalidations} />
      <CandidateReplay
        tracking={outlookCandidateTracking(i?.candidate_tracking, date)}
        date={date}
      />
    </>
  );
}
export function MoodGate(props: Context) {
  const { outlook: o, insight: i } = props;
  const s = o?.turnover,
    g = o?.entry_gate;
  if (!g || !s) return <Note warm>当日限制条件与量能未能核验。</Note>;
  const t = moodTurnover(o, props.previous);
  return (
    <>
      <div className="card">
        <Metrics
          rows={[
            ["成交额", amount(t.amount)],
            ["前一日", amount(t.prior)],
            ["较前日", <Change value={t.delta} />],
            ["较前五日均值", <Change value={t.versusFive} />],
          ]}
        />
      </div>
      <h3>{g.label || "限制状态待核"}</h3>
      {["reasons", "release_conditions", "blocked_conditions"].map((k, j) => (
        <Fold
          key={k}
          title={["当前依据", "解除限制的条件", "重新限制的条件"][j]}
          meta={lines(g[k]).length + " 项"}
          expanded={!j}
        >
          <div className="pad">
            <Lines entries={g[k]} />
          </div>
        </Fold>
      ))}
      <Note>
        查看收盘留存的量能和条件，前一交易日 {props.previous || "待核"}
        。缺少严格相邻样本时不补值。{s.scope} {s.reason}
      </Note>
      <h3>分路径条件</h3>
      {outlookRoutes(i?.routes ?? g.routes).map((r) => (
        <Fold title={r.label} key={r.id} meta={outlookAction(r).label}>
          <Conditions row={r} />
        </Fold>
      ))}
      <Fold title="候选低点与后续确认" meta="近 20 日跟踪">
        <div className="pad stack">
          <BottomWatch {...props} />
        </div>
      </Fold>
    </>
  );
}

export function MoodTargets(
  props: Context & { onStock: OpenStock; report: MoodReport },
) {
  const { outlook: o, date, onStock } = props;
  const [view, set] = useState("directions");
  const w = o?.watchlist,
    info = w?.coverage;
  if (!w) return <Note warm>当日观察名单尚未核验。</Note>;
  const { directions: groups, direct } = props.report;
  function stocks(list: Row[], scope: string) {
    return list.map((r, j) => (
      <Fold
        key={r.instrument_id}
        title={
          <>
            {r.name}　<Change value={r.change_pct} />
          </>
        }
        meta={r.role}
        expanded={!j}
      >
        <div className="read-card stack">
          <div className="spread">
            <div className="wrap">
              <CopyStockCode instrumentId={r.instrument_id} variant="full" />
              <b>{num(r.close)} 元</b>
            </div>
            <button
              type="button"
              className="btn small"
              onClick={() =>
                onStock(
                  r.instrument_id,
                  createStockNavigation(list, {
                    source: "market",
                    entry: "profile",
                    label: scope,
                    scopeKey: ["emotion", date, o?.snapshot_id, scope].join(
                      "|",
                    ),
                    asOf: date,
                  }),
                )
              }
            >
              个股详情
            </button>
          </div>
          <p>{r.reason || "入选依据待核"}</p>
          <b>下一步核对</b>
          <p>{r.trigger || "触发条件待核"}</p>
          <Lines heading="失效条件" entries={r.invalidations} />
        </div>
      </Fold>
    ));
  }
  return (
    <>
      <Seg
        label="核心方向"
        items={[
          ["directions", "按方向"],
          ["stocks", "按个股"],
          ["gate", "短底观察"],
        ]}
        value={view}
        onChange={set}
      />
      {view === "gate" ? (
        <BottomWatch {...props} />
      ) : view === "stocks" ? (
        direct.length ? (
          stocks(direct, "情绪计划观察名单")
        ) : (
          <Note warm>{w.empty_reason || "没有已核验的观察股票。"}</Note>
        )
      ) : groups.length ? (
        groups.map((t, i) => {
          const members = t.members;
          return (
            <Fold
              title={t.name}
              meta={members.length + " 只"}
              key={t.id}
              expanded={!i}
            >
              <div className="read-card stack">
                <p>{t.reason}</p>
                <span className="meta">
                  采集日 {t.membership_observed_date || "未提供"} · 观察日{" "}
                  {t.evidence_date}
                </span>
                {members.length ? (
                  stocks(members, t.name + " · 方向观察名单")
                ) : (
                  <Note warm>方向下没有当日可核验的个股。</Note>
                )}
              </div>
            </Fold>
          );
        })
      ) : (
        <Note warm>{w.topics_empty_reason || "当日缺少方向档案。"}</Note>
      )}
      <Fold title="核对候选范围" meta="口径与档案">
        <div className="pad stack">
          <Lines
            entries={[
              info?.scope,
              info?.selection_basis,
              info?.membership_reason,
            ]}
          />
          <dl className="dl">
            <dt>方向候选 / 个股候选</dt>
            <dd>
              {integer(info?.topic_candidate_count)} /{" "}
              {integer(info?.stock_candidate_count)}
            </dd>
            <dt>最多方向 / 每组股票</dt>
            <dd>
              {integer(info?.topic_limit)} /{" "}
              {integer(info?.per_topic_stock_limit)}
            </dd>
          </dl>
        </div>
      </Fold>
    </>
  );
}
function CohortReadings({ title, s }: { title: string; s: Row | null }) {
  if (!s) return <Note warm>缺少该日与原制度组相匹配的独立价格反馈。</Note>;
  return (
    <div className="report-chunk stack">
      <div className="spread">
        <h3>{title}</h3>
        <span className="tag">{s.state_label || "状态待核"}</span>
      </div>
      <Metrics
        rows={[
          ["队列", integer(s.observed_count)],
          ["可比", integer(s.sample_count)],
          ["待核", integer(s.unknown_count)],
        ]}
      />
      <p className="sub">{s.scope}</p>
      {rows(s.metrics).map((m) => (
        <Fold key={m.key} title={m.label} meta={<MetricReading row={m} />}>
          <div className="pad">
            <Lines entries={[m.formula, m.reason]} />
          </div>
        </Fold>
      ))}
    </div>
  );
}
export function MoodCohorts({
  date,
  short,
}: {
  date: string;
  short: Row | null;
}) {
  const groups = rows(short?.groups).filter(
    (g) =>
      g.previous_date === short?.previous_date &&
      uniqueRow(short?.groups, "id", g.id),
  );
  const [key, set] = useState("ordinary_10");
  const group = groups.find((r) => r.id === key) || groups[0];
  if (!group) return <Note warm>当日未提供同制度核验队列。</Note>;
  const bounds = moodPromotion(group);
  return (
    <>
      <Seg
        label="制度分组"
        items={groups.map((r) => [r.id, r.label])}
        value={group.id}
        onChange={set}
      />
      <Note>
        {group.previous_date || "前日待核"} 到 {date}
        。昨日冻结组与今日同制度核验组的分母可以不同，请分别查看依据。
      </Note>
      <div key={group.id} className="two scope-top">
        <CohortReadings
          title="前日队列价格反馈"
          s={cohortPriceFeedback(group, date)}
        />
        <CohortReadings title="同制度严格核验" s={group} />
      </div>
      <dl className="dl">
        <dt>核验身份待定</dt>
        <dd>{integer(group.current_identity_unknown_count)}</dd>
        <dt>已晋级 / 未晋级</dt>
        <dd>
          {integer(group.promoted_count)} / {integer(group.failed_count)}
        </dd>
        <dt>晋级未知</dt>
        <dd>{integer(group.promotion_unknown_count)}</dd>
        <dt>晋级比例边界</dt>
        <dd>{bounds || "待核验"}</dd>
      </dl>
      {bounds && group.promotion_unknown_count > 0 && (
        <Note>
          区间下界只计已晋级，上界假设所有待核股票都晋级。仍有未知时无法确认实际晋级率。
        </Note>
      )}
      {group.promotion_bounds_reason && (
        <Note warm>{group.promotion_bounds_reason}</Note>
      )}
    </>
  );
}
export function MoodStage({ report: m }: { report: MoodReport }) {
  const { outlook: o, stage, today, prior } = m;
  return (
    <>
      <div className="spread">
        <h3>单日观察 · {stage?.label || "待核验"}</h3>
        <span className="tag">{m.day}</span>
      </div>
      <p>
        <BriefText
          text={stage?.summary || today.gap || "当日阶段依据待核验。"}
        />
      </p>
      <Metrics
        rows={[
          ["沪深温度", num(today.share), m.day],
          [
            "上一交易日",
            num(m.delta == null ? null : prior?.share),
            prior?.date,
          ],
          ["可比样本", integer(today.valid), o?.temperature?.scope],
          [
            "可比率",
            coverageText(today.coverage),
            o?.temperature?.universe_expected_known
              ? "应有范围"
              : "按留存主表上界核验",
          ],
        ]}
      />
      <MoodCycleEvidence report={m} />
      <Note>
        温度为上涨家数 ÷（上涨＋下跌＋平盘）×100。{iceRule}{" "}
        {o?.temperature?.universe_upper_bound_scope}
      </Note>
      <Lines heading="判定依据" entries={stage?.reasons} />
      <Lines heading="单日判定的分歧与缺口" entries={o?.stage?.limitations} />
      {rows(o?.axes).map((a) => (
        <Fold key={a.id} title={a.label} meta={a.state_label}>
          <div className="pad stack">
            <p>{a.scope}</p>
            <p>
              <BriefText text={outlookAxisEvidence(a) || "样本证据待核"} />
            </p>
          </div>
        </Fold>
      ))}
      <Fold title="单日阶段规则" meta={o?.version || "待核验"}>
        <div className="pad stack">
          {rows(o?.rules).map((x) => (
            <p key={x.id}>
              <b>{x.label}　</b>
              {x.rule}
            </p>
          ))}
        </div>
      </Fold>
      {o?.notice && <Note>{o.notice}</Note>}
    </>
  );
}
