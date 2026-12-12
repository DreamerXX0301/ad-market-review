import DeskQuickReview from "./DeskQuickReview";
import { useReviewMode } from "./reviewMode";
import DeskTimeDetails, { dayViews, type TimeSheet } from "./DeskTimeDetails";
/** The 07-replay time panel shows the whole session scale, but binds only known observations. */
import { useId, useMemo, useState, type ReactNode } from "react";
import { CircleHelp, ChevronRight } from "lucide-react";
import { Modal } from "../../components/UI";
import type { Row } from "../../lib/api";
import { compactQuantity, integer, num } from "../../lib/format";
import { conceptLeaders } from "./pulseData";
import { finite, indexNames, pathFor, signedAmount } from "./deskData";
import { pulseAt, sampleIndex } from "./pulseData";
import { stageLabel, stages } from "./navigation";
import DeskQuotes from "./DeskQuotes";
import DeskCycle, { type CycleTools } from "./DeskCycle";
import DeskBranches from "./DeskBranches";
import DeskEvolution from "./DeskEvolution";
import { boundThemes } from "../market/ReviewThemes";
import { noonLines } from "../market/noonPresentation";
import type { DeskFrame } from "../market/IntradayMainline";
import {
  BreadthBar,
  Change,
  DataRows,
  Head,
  Note,
  Paths,
  Seg,
  DialogFoot,
} from "./Prototype";
import "./DeskOverview.css";
import "./DeskObservation.css";

type Pulse = NonNullable<ReturnType<typeof pulseAt>>;
type Readout = "readings" | "coverage" | "source";
const readoutTitles = {
  readings: "各档明细",
  coverage: "分时覆盖",
  source: "样本成交额 · 来源与范围",
};

function sampleCount(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}
const stocks = (n: number | null) => (n == null ? "—" : integer(n) + " 只");

function CoverageReadout({
  date,
  pulse,
  sample,
}: {
  date: string;
  pulse: Pulse;
  sample?: Row;
}) {
  const observed = sampleCount(pulse.market.breadth?.observed);
  const valid = sampleCount(pulse.market.breadth?.valid);
  const unknown =
    observed != null && valid != null && observed >= valid
      ? observed - valid
      : null;
  const quality =
    sample?.quality === "partial"
      ? "部分覆盖"
      : sample?.quality === "complete"
        ? "完整留存"
        : "待核验";
  const gaps = noonLines(sample?.summary?.gaps);
  return (
    <>
      <dl className="dl">
        <dt>交易日</dt>
        <dd>{date}</dd>
        <dt>采集截至</dt>
        <dd>{pulse.cutoff.slice(11, 19)}</dd>
        <dt>有可比涨跌</dt>
        <dd>{stocks(valid)}</dd>
        <dt>留存样本</dt>
        <dd>{stocks(observed)}</dd>
        <dt>不可比</dt>
        <dd>{stocks(unknown)}</dd>
        <dt>档位状态</dt>
        <dd>{quality}</dd>
      </dl>
      <Note>
        只有可比样本计入涨跌比例。档位状态同时反映事件池等独立来源的覆盖情况。
      </Note>
      {gaps.length > 0 && (
        <div>
          <h3>本档缺口</h3>
          <ul className="context-list">
            {gaps.map((gap, index) => (
              <li key={index}>{gap}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

function AmountReading({
  date,
  slot,
  pulse,
}: {
  date: string;
  slot: string;
  pulse: Pulse;
}) {
  const { comparison, cutoff, market, overview } = pulse;
  return (
    <>
      <dl className="dl">
        <dt>观察时点</dt>
        <dd>
          {date} {stageLabel(slot)}
        </dd>
        <dt>采集截至</dt>
        <dd>{cutoff.slice(11, 19)}</dd>
        <dt>累计成交额</dt>
        <dd>{compactQuantity(market.turnover?.amount, "元")}</dd>
        <dt>金额有效样本</dt>
        <dd>{stocks(sampleCount(market.turnover?.valid))}</dd>
      </dl>
      <Note>
        成交额来自该档已留存的股票有效报价。不同指数的成分可能重叠，指数金额单列。
      </Note>
      <h3>较昨日同档</h3>
      {comparison ? (
        <dl className="dl">
          <dt>前一交易日</dt>
          <dd>{comparison.previous_date}</dd>
          <dt>共同样本</dt>
          <dd>{stocks(sampleCount(comparison.comparable_count))}</dd>
          <dt>本档可比金额</dt>
          <dd>{compactQuantity(comparison.comparison_amount, "元")}</dd>
          <dt>昨日同档金额</dt>
          <dd>{compactQuantity(comparison.previous_amount, "元")}</dd>
          <dt>差额</dt>
          <dd
            className={
              comparison.change_from_previous > 0
                ? "up"
                : comparison.change_from_previous < 0
                  ? "dn"
                  : ""
            }
          >
            {signedAmount(comparison.change_from_previous)}
          </dd>
        </dl>
      ) : (
        <p>{overview.amount_change_reason}</p>
      )}
    </>
  );
}

function SampleLines({
  data,
  id,
  explain,
  compare,
}: {
  data: Pulse;
  id: string;
  explain: () => void;
  compare?: boolean;
}) {
  const [kind, setKind] = useState("quote");
  const [cursor, setCursor] = useState<number | null>(null);
  const grad = useId();
  const { series, cutoff } = data;
  const breadth = kind === "count",
    amount = kind === "cash";
  const values = series.map(({ point }) =>
    breadth
      ? point?.breadth?.up
      : amount
        ? finite(point?.turnover?.amount)
          ? point.turnover.amount / 1e8
          : null
        : sampleIndex(point, id)?.latest_price,
  );
  const known = values.filter(finite);
  const hi = Math.max(...known),
    lo = Math.min(...known),
    delta = hi - lo || 1,
    top = hi + 0.15 * delta,
    bottom = lo - 0.14 * delta;
  const x = (i: number) => 30 + i * 67;
  const y = (v: number) => 12 + ((top - v) / (top - bottom)) * 202;
  const label = (v: unknown) => num(v, kind === "quote" ? 2 : 0);
  const selected = series.length - 1;
  const picked = cursor === null ? selected : Math.min(cursor, selected);
  const color =
    kind === "quote"
      ? "var(--desk-sky)"
      : breadth
        ? "var(--upMark)"
        : "var(--desk-purple)";
  const name = breadth ? "上涨家数" : amount ? "累计成交额" : indexNames[id];
  const read = (i: number) => setCursor(Math.min(selected, Math.max(0, i)));
  const path = pathFor(values, x, y);
  return (
    <section
      className="card livechart desk-samples"
      data-desk-section="快照连线"
    >
      <Head title={name} side={<span className="tag">快照连线</span>}>
        <Seg
          label="回放指标"
          items={[
            ["quote", "指数"],
            ["count", "上涨"],
            ["cash", "成交额"],
          ]}
          value={kind}
          onChange={(key) => {
            setKind(key);
            setCursor(null);
          }}
          micro
        />
      </Head>
      <div className="padx spread">
        <div className="row">
          <strong className="num current-fig">
            {label(values[picked])}{" "}
            <small>{breadth ? "只" : amount ? "亿元" : "点"}</small>
          </strong>
          {!amount && !breadth && (
            <Change
              value={sampleIndex(series[picked]?.point, id)?.change_pct}
            />
          )}
        </div>
        <span className="meta">
          {cursor === null
            ? known.length +
              " 个实采时点 · " +
              (compare ? "含收盘" : "截至 " + cutoff.slice(11, 19))
            : stageLabel(series[picked].slot) +
              " · " +
              (series[picked].time || "该档缺报")}
        </span>
      </div>
      <div className="time-wrap">
        {known.length ? (
          <svg
            className="time-plot"
            viewBox="-5 0 735 258"
            role="img"
            aria-label={
              name +
              "，" +
              known.length +
              " 个实采时点，采集截至 " +
              cutoff.slice(11, 19)
            }
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                read(picked + (e.key === "ArrowRight" ? 1 : -1));
              } else if (e.key === "Escape") setCursor(null);
            }}
            onPointerMove={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              read(
                Math.round(
                  (((e.clientX - box.left) * 735) / box.width - 35) / 67,
                ),
              );
            }}
            onPointerLeave={() => setCursor(null)}
            onBlur={() => setCursor(null)}
          >
            <defs>
              <linearGradient id={grad} x1="0" x2="0" y1="0" y2="1">
                <stop stopColor={color} stopOpacity=".20" />
                <stop offset="1" stopColor={color} stopOpacity=".015" />
              </linearGradient>
            </defs>
            {[0, 0.25, 0.5, 0.75, 1].map((v) => {
              const value = bottom + (top - bottom) * v;
              return (
                <g key={v}>
                  <path
                    d={"M15 " + y(value) + "H637"}
                    stroke="var(--grid)"
                    fill="none"
                    strokeDasharray="5 4"
                  />
                  <text x="729" y={y(value) + 4} textAnchor="end">
                    {label(value)}
                  </text>
                </g>
              );
            })}
            {known.length > 1 && (
              <>
                {known.length === values.length && (
                  <path
                    fill={"url(#" + grad + ")"}
                    d={path + "L" + x(selected) + " 217H30Z"}
                  />
                )}
                <path
                  d={path}
                  stroke={color}
                  fill="none"
                  strokeWidth="2.6"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                />
              </>
            )}
            {stages.slice(1).map((s, i) => (
              <text
                key={s}
                className={
                  "xmark " +
                  (i === selected
                    ? "now"
                    : i % 2 === 0 && Math.abs(i - selected) > 1
                      ? "m-tick"
                      : "")
                }
                x={x(i)}
                y="244"
                textAnchor="middle"
                fontWeight={i === selected ? 650 : 430}
              >
                {stageLabel(s)}
              </text>
            ))}
            {values.map((v, i) =>
              finite(v) ? (
                <g key={i}>
                  {i === picked && (
                    <>
                      <path
                        d={"M" + x(i) + " " + y(v) + "V217"}
                        stroke="var(--dim2)"
                        strokeDasharray="3 3"
                      />
                      <circle cx={x(i)} cy={y(v)} r="9" fill="var(--accent)" />
                    </>
                  )}
                  <circle
                    cx={x(i)}
                    cy={y(v)}
                    r="4"
                    fill={i === picked ? "#232323" : color}
                    stroke="var(--surface)"
                    strokeWidth="1.7"
                  >
                    <title>
                      {stageLabel(series[i].slot)} · {label(v)}
                    </title>
                  </circle>
                </g>
              ) : null,
            )}
          </svg>
        ) : (
          <Note warm>该指标暂无实采点位。</Note>
        )}
      </div>
      <div className="table-more">
        <span>档位等距展示，连线只为便于比较</span>
        <button className="link" type="button" onClick={explain}>
          逐档读数
          <ChevronRight size={14} />
        </button>
      </div>
    </section>
  );
}

function SessionBreadth({
  data,
  explain,
  frame,
  extra,
  partial,
}: {
  data: Pulse;
  explain: () => void;
  frame: DeskFrame;
  extra?: ReactNode;
  partial: boolean;
}) {
  const b = data.market.breadth || {};
  const values = [b.up, b.flat, b.down];
  const valid =
    values.every((n) => Number.isSafeInteger(n) && n >= 0) &&
    b.valid > 0 &&
    b.valid === values.reduce((a, b) => a + b, 0);
  const change = data.overview.amount_change;
  return (
    <section className="card readout" data-desk-section="市场广度">
      <Head title="市场广度">
        <button type="button" className="link warn" onClick={explain}>
          <CircleHelp size={15} />{" "}
          {partial || b.observed > b.valid ? "部分覆盖" : "本档样本"}
        </button>
      </Head>
      <div className="padx">
        <BreadthBar counts={b} />
        <div className="spread mb">
          <span className="meta">可比 {integer(b.valid)} 只</span>
          <span className="meta">已留存 {integer(b.observed)} 只</span>
        </div>
      </div>
      <hr className="divider" style={{ margin: 0 }} />
      <div className="pad">
        <dl className="dl">
          <dt>上涨占比</dt>
          <dd>{valid ? num((b.up / b.valid) * 100) + "%" : "—"}</dd>
          <dt>采集截至</dt>
          <dd>{data.cutoff.slice(11, 19)}</dd>
          <dt>主线可知于</dt>
          <dd>{frame.point?.available_at?.slice(11, 19) || "—"}</dd>
          {extra ?? (
            <>
              <dt>较昨日同档成交额</dt>
              <dd className={change > 0 ? "up" : change < 0 ? "dn" : ""}>
                {signedAmount(change)}
              </dd>
            </>
          )}
        </dl>
      </div>
    </section>
  );
}

export function SnapshotSectors({ snapshot }: { snapshot?: Row | null }) {
  const list = conceptLeaders(snapshot, 5);
  return (
    <section className="card" data-desk-section="概念指数">
      <Head title="概念指数 · 当档涨幅">
        <span className="tag">
          {list.length &&
          list.every((row) => /^\d{6}\.TI$/.test(row.instrument_id))
            ? "同花顺"
            : "留存样本"}
        </span>
      </Head>
      <DataRows
        rows={list}
        sortBy={[
          (r) => r.name,
          (r) => r.instrument_id,
          (r) => r.latest_price,
          (r) => r.change_pct,
        ]}
        caption="当档涨幅前列"
        heads={["名称", "指数代码", "当档点位", "涨跌幅"]}
        cells={(r) => [
          r.name,
          r.instrument_id,
          num(r.latest_price),
          <Change value={r.change_pct} />,
        ]}
        rowKey={(r) => r.instrument_id}
        empty={<Note>没有可核验的本档概念指数报价。</Note>}
      />
      <div className="footnote">
        当档已核验的板块报价，与主线成员响应分别计算。
      </div>
    </section>
  );
}

export type DetailItem = readonly [string, string, ReactNode?];
export const timeItems: DetailItem[] = [
  ...dayViews,
  ["themes", "题材与分支"],
  ["height", "市场与成员高度"],
  ["moves", "本档变化"],
  ["risk", "分歧与风险"],
];

export default function DeskObservation({
  samples,
  snapshot,
  evidence,
  evidenceError,
  highlights,
  date,
  slot,
  frame,
  onStock,
  canClose,
  items = timeItems,
  detail,
  extra,
  comparison,
  warning,
  sheet,
}: {
  samples: Map<string, Row>;
  snapshot?: Row | null;
  evidence?: Row | null;
  evidenceError?: string;
  highlights?: ReactNode;
  date: string;
  slot: string;
  frame: DeskFrame;
  onStock?: (code: string) => void;
  canClose: boolean;
  items?: DetailItem[];
  detail: (key: string) => void;
  extra?: ReactNode;
  comparison?: { header: ReactNode; right: ReactNode; lower: ReactNode };
  warning?: string;
  sheet?: TimeSheet;
}) {
  const { quick } = useReviewMode();
  const [selected, setSelected] = useState("000001.SH");
  const [readout, showReadout] = useState<Readout | null>(null);
  const [topics, setTopics] = useState(false);
  const [history, setHistory] = useState(false);
  const [theme, selectTheme] = useState<string>();
  const themes = frame.point
    ? boundThemes(frame.data?.themes, frame.point)
    : null;
  const themeBack = () => (history ? setHistory(false) : setTopics(false));
  const target = comparison ? "close" : slot;
  const pulse = useMemo(
    () => pulseAt(date, target, samples),
    [date, target, samples],
  );
  const explain = () => showReadout("readings");
  const timeDetail = (tools: CycleTools) =>
    sheet ? (
      <DeskTimeDetails
        frame={frame}
        sheet={sheet}
        samples={samples}
        date={date}
        slot={slot}
        explain={explain}
        history={() => tools.open("archive")}
        onStock={onStock}
        canClose={canClose}
      />
    ) : null;
  if (!pulse)
    return (
      <div className="ui-view">
        <Note warm>
          所选档位没有可核验的市场快照，不能用其他时点补齐。{warning}
        </Note>
        {!comparison && (
          <DeskCycle
            frame={frame}
            date={date}
            slot={slot}
            onStock={onStock}
            canClose={canClose}
          >
            {(tools) => (
              <>
                <Paths
                  label="本档明细"
                  items={items}
                  open={(k) => select(k, tools)}
                />
                {timeDetail(tools)}
              </>
            )}
          </DeskCycle>
        )}
      </div>
    );
  const { cutoff, market } = pulse;
  function select(k: string, tools: CycleTools) {
    if (k === "height" || k === "moves" || k === "risk" || k === "themes") {
      tools.open(k);
      return;
    }
    detail(k);
  }
  const charts = (
    <div className="leadgrid">
      <SampleLines
        key={date + target}
        data={pulse}
        id={selected}
        explain={explain}
        compare={!!comparison}
      />
      {comparison ? (
        comparison.right
      ) : (
        <SessionBreadth
          data={pulse}
          frame={frame}
          explain={() => showReadout("coverage")}
          extra={extra}
          partial={snapshot?.quality === "partial"}
        />
      )}
    </div>
  );
  const quotes = (
    <div className="desk-home">
      <DeskQuotes
        intraday
        quotes={pulse.quotes}
        selected={selected}
        onSelect={setSelected}
        overview={pulse.overview}
        explain={() => showReadout("source")}
      />
    </div>
  );
  const condensed = (tools: CycleTools) => (
    <>
      <DeskQuickReview
        pulse={pulse}
        frame={frame}
        tools={tools}
        samples={samples}
        evidence={evidence}
        error={evidenceError}
        noon={highlights}
        slot={slot}
        date={date}
        items={items}
        open={(k) => select(k, tools)}
        explain={explain}
        coverage={() => showReadout("coverage")}
        charts={
          <div className="stack">
            {quotes}
            {charts}
            <div className="two">
              {tools.directory}
              <SnapshotSectors snapshot={snapshot} />
            </div>
          </div>
        }
      />
      {timeDetail(tools)}
    </>
  );
  return (
    <div
      className="desk-pulse"
      data-ui-page={slot === "noon" ? "noon" : "intraday"}
    >
      {comparison ? (
        <>
          {comparison.header}
          <div className="ui-view">
            <div className="stack">
              {charts}
              <Paths
                label="午间证据"
                items={items}
                open={(k) => (k === "themes" ? setTopics(true) : detail(k))}
              />
              <div className="two">
                {comparison.lower}
                <SnapshotSectors snapshot={snapshot} />
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          {!quick && quotes}
          <DeskCycle
            key={date + slot}
            compact={quick ? condensed : undefined}
            frame={frame}
            date={date}
            slot={slot}
            onStock={onStock}
            canClose={canClose}
          >
            {(tools) => (
              <>
                <div className="ui-view">
                  <div className="stack">
                    {charts}
                    <Paths
                      label={slot === "noon" ? "午间证据" : "本档明细"}
                      items={items}
                      open={(k) => select(k, tools)}
                    />
                    <div className="two">
                      {tools.directory}
                      <SnapshotSectors snapshot={snapshot} />
                    </div>
                  </div>
                </div>
                {timeDetail(tools)}
              </>
            )}
          </DeskCycle>
        </>
      )}
      {topics && (
        <Modal
          title={
            (history ? "跨日演变" : "题材与分支") +
            " · " +
            date +
            " " +
            stageLabel(slot)
          }
          onClose={themeBack}
          wide
          escapeUnderStock
        >
          <div className="modal-body desk-cycle-panel" key={String(history)}>
            {history && themes ? (
              <DeskEvolution
                data={themes}
                initialTheme={theme}
                quotes={frame.data?.slot_stocks}
                branches={(k) => {
                  selectTheme(k);
                  themeBack();
                }}
              />
            ) : (
              <DeskBranches
                data={themes}
                selected={theme}
                change={selectTheme}
                history={(k) => {
                  selectTheme(k);
                  setHistory(true);
                }}
                replay={frame.data?.replay}
                onStock={canClose ? onStock : undefined}
              />
            )}
            <div className="ui-view">
              <DialogFoot
                close={themeBack}
                label={history ? "返回题材与分支" : "返回午评"}
              />
            </div>
          </div>
        </Modal>
      )}
      {readout && (
        <Modal
          title={
            readoutTitles[readout] + " · " + date + " " + stageLabel(target)
          }
          onClose={() => showReadout(null)}
          wide={readout === "readings"}
        >
          <div className="modal-body ui-view">
            <div className="stack">
              {readout === "coverage" ? (
                <CoverageReadout
                  date={date}
                  pulse={pulse}
                  sample={samples.get(target)}
                />
              ) : readout === "source" ? (
                <AmountReading date={date} slot={target} pulse={pulse} />
              ) : (
                <>
                  <DataRows
                    rows={pulse.series}
                    rowKey={(row) => row.slot}
                    sortBy={[
                      (r) => r.slot,
                      (r) => r.time,
                      (r) => sampleIndex(r.point, selected)?.latest_price,
                      (r) => r.point?.breadth?.valid,
                      (r) => r.point?.breadth?.up,
                      (r) => r.point?.breadth?.down,
                      (r) => r.point?.breadth?.flat,
                      (r) => r.point?.turnover?.amount,
                    ]}
                    caption="分档据实比较"
                    heads={[
                      "交易档位",
                      "实采截至",
                      indexNames[selected],
                      "可比",
                      "上涨",
                      "下跌",
                      "平盘",
                      "成交额",
                    ]}
                    cells={(r) => [
                      stageLabel(r.slot),
                      r.time || "未留存",
                      num(sampleIndex(r.point, selected)?.latest_price),
                      integer(r.point?.breadth?.valid),
                      integer(r.point?.breadth?.up),
                      integer(r.point?.breadth?.down),
                      integer(r.point?.breadth?.flat),
                      compactQuantity(r.point?.turnover?.amount),
                    ]}
                  />
                  <Note>
                    采集截至 {cutoff.slice(11, 19)} · 累计成交额{" "}
                    {compactQuantity(market.turnover?.amount)} · 金额有效{" "}
                    {integer(market.turnover?.valid)}{" "}
                    只。各档独立留存，连线仅连接相邻实采点。竞价为冻结样本，另行核对。
                  </Note>
                  {pulse.comparison ? (
                    <p>
                      共同样本 {integer(pulse.comparison.comparable_count)} 只 ·
                      本档 {compactQuantity(pulse.comparison.comparison_amount)}{" "}
                      · {pulse.comparison.previous_date} 同档{" "}
                      {compactQuantity(pulse.comparison.previous_amount)}。
                    </p>
                  ) : (
                    <p>{pulse.overview.amount_change_reason}</p>
                  )}
                </>
              )}
              {warning && <Note warm>{warning}</Note>}
            </div>
            <DialogFoot close={() => showReadout(null)} label="返回上层" />
          </div>
        </Modal>
      )}
    </div>
  );
}
