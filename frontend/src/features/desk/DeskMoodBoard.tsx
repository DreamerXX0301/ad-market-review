import type { ReactNode } from "react";
import { ChevronRight, CircleHelp } from "lucide-react";
import { createStockNavigation } from "../../components/stockNavigation";
import { amount, integer } from "../../lib/format";
import {
  outlookAction,
  outlookLines,
} from "../market/marketOutlookPresentation";
import { Change, DataRows } from "./Prototype";
import type { OpenStock } from "./DeskRanks";
import {
  count,
  dated,
  moodMetric,
  moodPromotion,
  shareText,
  signed,
  uniqueRow,
} from "./moodData";
import type { MoodReport } from "./moodCycle";
import type { Row } from "../../lib/api";

export const moodSections = {
  indices: "指数环境",
  plan: "执行计划",
  gate: "开仓与量能",
  targets: "核心方向",
  cohorts: "短线接力",
  snapshot: "复盘留存",
  feedback: "连板反馈",
  broken: "炸板结构",
} as const;
type Section = keyof typeof moodSections;
type BoardProps = {
  report: MoodReport;
  onStock: OpenStock;
  showIndex: (id: string) => void;
  open: (key: Section | "definitions") => void;
};

function Heading({
  section,
  open,
  children,
}: {
  section: Section;
  open: BoardProps["open"];
  children?: ReactNode;
}) {
  return (
    <div className="mood-heading">
      <h2>
        <button
          type="button"
          className="mood-more"
          onClick={() => open(section)}
        >
          {moodSections[section]} <ChevronRight size={15} />
        </button>
      </h2>
      {children}
    </div>
  );
}
function Line({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="mood-line">
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

/** At phone widths the full tables stack below the chart. Keep the critical
 * comparisons next to the observation, with the same dated drill-downs. */
export function MoodBrief({
  report: m,
  open,
}: Pick<BoardProps, "report" | "open">) {
  const daily = m.indices.flatMap((r) => (r.today == null ? [] : [r.today]));
  const rise = daily.filter((v) => v > 0).length,
    fall = daily.filter((v) => v < 0).length;
  const gate = m.outlook?.entry_gate;
  const items: [Section | "definitions", string, ReactNode][] = [
    [
      "indices",
      "四指数",
      daily.length === 4 ? (
        <>
          <span className="up">{rise} 涨</span> · {4 - rise - fall} 平 ·{" "}
          <span className="dn">{fall} 跌</span>
        </>
      ) : (
        "当日涨跌待核"
      ),
    ],
    [
      "definitions",
      "沪深京",
      <>
        上涨 {shareText(moodMetric(m.market, "up_ratio_pct"))} · 中位{" "}
        <Change value={moodMetric(m.market, "median_return_pct")} />
      </>,
    ],
    [
      "cohorts",
      "短线",
      <>
        昨板中位{" "}
        <Change
          value={moodMetric(m.short, "previous_limit_up_median_return_pct")}
        />{" "}
        · 炸板 {shareText(m.broken.rate, 1)}
      </>,
    ],
    [
      "gate",
      "成交额",
      <>
        {amount(m.turnover.amount)} · <Change value={m.turnover.delta} /> ·{" "}
        {gate?.trigger_state === "unobserved" ? gate.label : "待核验"}
      </>,
    ],
    [
      "targets",
      "方向",
      m.directions.map((r) => r.name).join(" · ") || "当日归属待核验",
    ],
  ];
  return (
    <section className="card mood-brief" data-desk-section="收盘对照">
      {items.map(([key, label, value]) => (
        <button type="button" key={key} onClick={() => open(key)}>
          <span>{label}</span>
          <b>{value}</b>
          <ChevronRight size={13} />
        </button>
      ))}
    </section>
  );
}

function Indices({
  report: m,
  open,
  showIndex,
}: Pick<BoardProps, "report" | "open" | "showIndex">) {
  return (
    <section className="card mood-indices" data-desk-section="指数环境">
      <Heading section="indices" open={open}>
        <small>{m.indexAxis?.state_label || "窗口待核验"}</small>
      </Heading>
      <DataRows
        caption="四指数涨幅对照"
        heads={["指数", "当日", "20 日", "距 MA20"]}
        sortBy={[
          (r) => r.name,
          (r) => r.today,
          (r) => r.change,
          (r) => r.distance,
        ]}
        align={{ 0: "left", 1: "right", 2: "right", 3: "right" }}
        rows={m.indices}
        rowKey={(r) => r.id}
        cells={(r) => [
          <button
            type="button"
            title={"查看" + r.name + "日 K"}
            className="mood-name"
            onClick={() => showIndex(r.id)}
          >
            {r.name}
          </button>,
          <Change value={r.today} />,
          <Change value={r.change} />,
          <Change value={r.distance} />,
        ]}
      />
    </section>
  );
}

function Market({ report: m, open }: Pick<BoardProps, "report" | "open">) {
  const part = m.market;
  const metric = (key: string) => moodMetric(part, key);
  return (
    <section className="card mood-market" data-desk-section="市场赚钱效应">
      <div className="mood-heading">
        <h2>市场赚钱效应</h2>
        <button
          type="button"
          className="link"
          onClick={() => open("definitions")}
        >
          指标定义 <CircleHelp size={14} />
        </button>
      </div>
      {part && part.sample_count > 0 ? (
        <>
          <div className="mood-feature">
            <strong>{shareText(metric("up_ratio_pct"))}</strong>
            <span>上涨占比</span>
          </div>
          <Line label="等权涨幅">
            <Change value={metric("equal_weight_return_pct")} />
          </Line>
          <Line label="涨幅中位数">
            <Change value={metric("median_return_pct")} />
          </Line>
          <Line label="涨 / 跌 ≥5%">
            <span className="up">{integer(metric("up_5pct_count"))}</span> /{" "}
            <span className="dn">{integer(metric("down_5pct_count"))}</span> 家
          </Line>
          <p className="mood-note">
            沪深京可比 {integer(part.sample_count)} 只 · {part.state_label}
          </p>
        </>
      ) : (
        <p className="mood-gap">沪深京当日可比样本不足或版本待核验。</p>
      )}
    </section>
  );
}

function ShortTerm({ report: m, open }: Pick<BoardProps, "report" | "open">) {
  const s = m.short;
  const ordinary = uniqueRow(s?.groups, "id", "ordinary_10");
  const ordinaryKnown = ordinary && ordinary.previous_date === m.previous;
  const bounds = ordinaryKnown ? moodPromotion(ordinary) : null;
  const state = m.shortAxis?.state;
  const metric = (key: string) => moodMetric(s, key);
  return (
    <section className="card mood-short" data-desk-section="短线情绪与接力">
      <Heading section="cohorts" open={open}>
        <small>
          短线情绪 ·{" "}
          {state === "strong"
            ? "偏强"
            : state === "weak"
              ? "偏弱"
              : state === "mixed"
                ? "分化"
                : "待核"}
        </small>
      </Heading>
      {s && s.sample_count > 0 ? (
        <>
          <div className="mood-feature">
            <strong>
              <Change value={metric("previous_limit_up_median_return_pct")} />
            </strong>
            <span>昨板今中位数</span>
          </div>
          <Line label="昨板今均幅">
            <Change value={metric("previous_limit_up_avg_return_pct")} />
          </Line>
          <Line label="正反馈占比">
            {shareText(metric("positive_ratio_pct"))}
          </Line>
          <Line label="昨板可比 / 确认">
            {integer(s.sample_count)} / {integer(s.observed_count)} 只
          </Line>
          <p className="mood-note">
            {s.cohort_source_complete !== true ? "昨板来源未齐 · " : ""}
            普通 10% 晋级
            {ordinaryKnown &&
            count(ordinary.promotion_unknown_count) &&
            ordinary.promotion_unknown_count > 0
              ? "待核 " + integer(ordinary.promotion_unknown_count) + " 只"
              : bounds
                ? " " + bounds
                : "待核验"}
          </p>
        </>
      ) : (
        <p className="mood-gap">前一交易日的涨停队列或当日可比收盘不足。</p>
      )}
    </section>
  );
}

function Plan({ report: m, open }: Pick<BoardProps, "report" | "open">) {
  const { outlook, turnover } = m;
  const plan =
    outlook?.plan?.trigger_state === "unobserved" ? outlook.plan : null;
  const next = outlook?.next_session?.date;
  const label = dated(next) && next > m.day ? next : "下一交易日";
  const actions = [
    ["open", "开仓"],
    ["add", "加仓"],
    ["bottom", "抄底"],
  ].map(([id, name]) => {
    const a = outlookAction(uniqueRow(plan?.actions, "id", id) || {});
    return (
      <span key={id} className={"mood-action " + a.status}>
        {a.label.includes(name) ? a.label : name + " " + a.label}
      </span>
    );
  });
  return (
    <section className="card mood-plan" data-desk-section="开仓与量能">
      <Heading section="gate" open={open}>
        <small>沪深京成交额</small>
      </Heading>
      <div className="mood-feature">
        <strong>{amount(turnover.amount)}</strong>
      </div>
      <Line label="较前日 / 前 5 日均值">
        <Change value={turnover.delta} /> /{" "}
        <Change value={turnover.versusFive} />
      </Line>
      <div className="mood-plan-detail" data-desk-section="执行计划">
        <Heading section="plan" open={open}>
          <small>
            {label} · {plan ? "未触发" : "待核验"}
          </small>
        </Heading>
        <div className="mood-actions">{actions}</div>
      </div>
    </section>
  );
}

function Directions({
  report: m,
  open,
  onStock,
}: Pick<BoardProps, "report" | "open" | "onStock">) {
  const groups = m.directions;
  const direct = m.direct;
  const observed = new Set(groups.map((g) => g.membership_observed_date));
  function stock(r: Row, list: Row[], label: string) {
    return (
      <button
        type="button"
        key={r.instrument_id}
        className="mood-name"
        title={r.instrument_id + " · " + r.name}
        onClick={() =>
          onStock(
            r.instrument_id,
            createStockNavigation(list, {
              source: "market",
              entry: "profile",
              asOf: m.day,
              label,
              scopeKey: ["emotion", m.day, m.snapshot, label].join("|"),
            }),
          )
        }
      >
        {r.name || r.instrument_id}
      </button>
    );
  }
  return (
    <section className="card mood-directions" data-desk-section="核心方向">
      <Heading section="targets" open={open}>
        <small>涨停样本 · 方向可重叠</small>
      </Heading>
      {groups.length ? (
        <>
          <div className="mood-topics">
            {groups.map((r) => (
              <div key={r.id} className="mood-topic">
                <b>{r.name}</b>
                <span className="mood-topic-count">
                  {r.observed == null
                    ? "待核"
                    : (r.exact ? "" : "≥") + integer(r.observed) + " 只"}
                </span>
                <span className="mood-stocks">
                  {r.members.length
                    ? r.members.map((s) =>
                        stock(s, r.members, r.name + " · 方向观察名单"),
                      )
                    : "个股待核"}
                </span>
              </div>
            ))}
          </div>
          <p className="mood-note">
            成员采集 {observed.size === 1 ? [...observed][0] : "见各方向"} · ≥
            表示已核验下界
          </p>
        </>
      ) : (
        <>
          <p className="mood-gap">
            {m.outlook?.watchlist?.topics_empty_reason ||
              "没有当日可核验的方向归属。"}
          </p>
          {direct.length > 0 && (
            <div className="mood-stocks">
              独立候选 {direct.map((r) => stock(r, direct, "情绪计划观察名单"))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function Ladder({ report: m, open }: Pick<BoardProps, "report" | "open">) {
  const f = m.feedback;
  const firstKnown =
    m.coverage?.source_available === true &&
    m.coverage.previous_date === m.previous &&
    m.coverage.confirmed_count === m.first.length;
  return (
    <section className="card mood-ladder" data-desk-section="连板反馈">
      <Heading section="feedback" open={open}>
        <small>
          {f ? "板高样本 " + integer(f.total) + " 只" : "板高样本待核"}
        </small>
      </Heading>
      {f ? (
        <>
          <Line label="昨日首板 / 连板">
            {firstKnown ? integer(m.first.length) : "待核"} /{" "}
            {integer(m.multi.length)} 只
          </Line>
          <Line label="今均幅 / 中位数">
            <Change value={f.average} /> / <Change value={f.median} />
          </Line>
          <Line label="今涨 / 平 / 跌">
            {f.known ? (
              <>
                <span className="up">{f.up}</span> / {f.flat} /{" "}
                <span className="dn">{f.down}</span> 只
              </>
            ) : (
              "待核"
            )}
          </Line>
          <p className="mood-note">
            可比 {f.known} 只 · 首板仅计概览
            {firstKnown && m.coverage?.state === "ready" ? "" : " · 首板未齐"}
          </p>
        </>
      ) : (
        <p className="mood-gap">
          {m.coverage?.reason || "前日首板或连板样本未核验，不按零只统计。"}
        </p>
      )}
    </section>
  );
}

function Broken({ report: m, open }: Pick<BoardProps, "report" | "open">) {
  const { broken: b, priorBroken: prior } = m;
  const lower = (n: number | null) =>
    n != null && n > 0 ? "≥" + integer(n) : "待核";
  return (
    <section className="card mood-broken" data-desk-section="炸板结构">
      <Heading section="broken" open={open}>
        <small>{b.label}</small>
      </Heading>
      {b.rate == null ? (
        <>
          {b.state === "complete" ? (
            <Line label="涨停 / 炸板">
              {integer(b.up)} / {integer(b.broken)} 只
            </Line>
          ) : b.observedUp || b.observedBroken ? (
            <Line label="已核涨停 / 炸板">
              {lower(b.observedUp)} / {lower(b.observedBroken)} 只
            </Line>
          ) : null}
          <p className="mood-gap">{b.reason || "当日触板样本不足"}</p>
        </>
      ) : (
        <>
          <Line label="炸板率">
            <span className="mood-amber">{shareText(b.rate)}</span>
          </Line>
          <Line label="涨停 / 炸板 / 触板">
            <span className="up">{integer(b.up)}</span> /{" "}
            <span className="mood-amber">{integer(b.broken)}</span> /{" "}
            {integer(b.touch)} 只
          </Line>
          <Line label="昨炸板今均幅">
            <Change
              value={prior.previousDate === m.previous ? prior.average : null}
            />
          </Line>
          <p className="mood-note">
            {m.boardDelta == null
              ? "相邻炸板率变化待核"
              : "炸板率较前日 " + signed(m.boardDelta, 2) + " 个百分点"}
          </p>
        </>
      )}
    </section>
  );
}

export function MoodBoard({ report, onStock, open, showIndex }: BoardProps) {
  const props = { report, open };
  return (
    <>
      <div className="mood-axes">
        <Indices {...props} showIndex={showIndex} />
        <Market {...props} />
        <ShortTerm {...props} />
        <Plan {...props} />
      </div>
      <div className="mood-structure">
        <Directions {...props} onStock={onStock} />
        <Ladder {...props} />
        <Broken {...props} />
      </div>
      <section
        className="card mood-insights"
        data-desk-section="机会、风险与缺口"
      >
        {[
          ["opportunities", "机会"],
          ["risks", "风险"],
          ["gaps", "缺口"],
        ].map(([key, title]) => {
          const lines = outlookLines(report.insight?.[key]);
          return (
            <div key={key}>
              <b>{title}</b>
              <span>
                {lines[0] || (report.insight ? "暂无已列条目" : "同日依据待核")}
              </span>
              {lines.length > 1 && (
                <details>
                  <summary>另 {lines.length - 1} 项</summary>
                  {lines.slice(1).map((text, i) => (
                    <p key={i}>{text}</p>
                  ))}
                </details>
              )}
            </div>
          );
        })}
      </section>
    </>
  );
}
