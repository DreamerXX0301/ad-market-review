/** Every reading, drill-down and optional manual capture belongs to one view day. */
import { useContext, useMemo, useState, type ReactNode } from "react";
import { Bookmark, CircleHelp, RefreshCw } from "lucide-react";
import { ChartMarketDatesContext } from "../../components/MarketDatePicker";
import { marketPageLink } from "../../components/marketViewDate";
import { ErrorBox, Loading, Modal, Warnings } from "../../components/UI";
import { useApi, type Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { outlookRows as rows } from "../market/marketOutlookPresentation";
import { EmotionSources } from "../market/EmotionDashboard";
import MarketDataCoverage from "../market/MarketDataCoverage";
import LadderFeedback from "../market/LadderFeedback";
import BrokenBoardAnalysis from "../market/BrokenBoardAnalysis";
import {
  MoodIndex,
  MoodPlan,
  MoodGate,
  MoodTargets,
  MoodCohorts,
  MoodStage,
  MetricReading,
} from "./DeskMoodEvidence";
import { MoodBoard, MoodBrief, moodSections } from "./DeskMoodBoard";
import { MoodHistory, MoodOverview } from "./DeskMoodHistory";
import { CloseFeedback, CloseFive, BrokenStructure } from "./DeskCloseFeedback";
import { FullIndexChart } from "./DeskIndices";
import {
  BreadthBar,
  DialogFoot,
  Fold,
  Metrics,
  Note,
  Title,
} from "./Prototype";
import { boundSummary, finite, type Period } from "./deskData";
import { moodReport, type MoodReport } from "./moodCycle";
import type { OpenStock } from "./DeskRanks";
import "./DeskMarkets.css";
import "./DeskMood.css";

const observe = ["indices", "plan", "gate"] as const;
const labels = {
  ...moodSections,
  breadth: "市场广度 · 统计口径",
  definitions: "指标定义 · 沪深京与昨日涨停",
  history: "沪深广度历史",
  stage: "阶段判定",
  moreBroken: "近 7 日与昨日炸板反馈",
  moreFeedback: "连板反馈 · 逐股核验",
  five: "炸板池前五",
  snapshot: "来源与留存",
  cohorts: "短线接力 · 冻结队列",
};
type Panel = keyof typeof labels;
type Props = {
  date: string;
  data: Row | null;
  loading: boolean;
  error: string;
  reload: () => void;
  onStock: OpenStock;
};

export function SampleScope({
  date,
  emotion: e,
  breadth,
  summary,
}: {
  date: string;
  emotion: Row | null;
  breadth: Row | null;
  summary: Row;
}) {
  const b = summary.breadth;
  return (
    <>
      <div>
        <h3>{date} · 沪深京收盘</h3>
        <BreadthBar counts={b} />
        <dl className="dl">
          <dt>可比样本</dt>
          <dd>
            {integer(b.up)} + {integer(b.flat)} + {integer(b.down)} ={" "}
            {integer(b.up + b.flat + b.down)}
          </dd>
          <dt>涨跌未知</dt>
          <dd>{integer(b.unknown)} 只</dd>
          <dt>统计总数</dt>
          <dd>{integer(b.total)} 只</dd>
          <dt>对照名录缺报</dt>
          <dd>
            {finite(b.missing) ? integer(b.missing) + " 只" : "未独立核验"}
          </dd>
          <dt>停牌</dt>
          <dd>
            {finite(b.suspended) ? integer(b.suspended) + " 只" : "未独立核验"}
          </dd>
        </dl>
      </div>
      <Note>
        颜色条分母为有可比涨跌的股票。缺报和停牌没有全部解释，未知没有计入平盘。涨停、跌停与炸板使用当日独立来源池。
      </Note>
      <div>
        <h3>为什么市场情绪页有另一个读数</h3>
        <p className="sub mt8">
          情绪温度只看沪深可比样本。该日上涨 {integer(breadth?.up)} 只，分母{" "}
          {integer(e?.comparable_count)} 只，温度 {num(e?.temperature, 1)}
          。两个页面取样范围不同。
        </p>
      </div>
    </>
  );
}

function MetricDefinitions({ report: m }: { report: MoodReport }) {
  return (
    <>
      {[m.market, m.short].map((part, i) =>
        part ? (
          <section className="stack" key={i}>
            <h3>
              {part.label} · {integer(part.sample_count)} 只
            </h3>
            <Note>{part.scope}</Note>
            {rows(part.metrics).map((r) => (
              <article key={r.key}>
                <div className="spread">
                  <b>{r.label}</b>
                  <MetricReading row={r} />
                </div>
                <p className="sub mt8">
                  {r.formula || "指标公式待核"} {r.reason}
                </p>
              </article>
            ))}
            <p className="sub">{part.rules}</p>
          </section>
        ) : (
          <Note warm key={i}>
            {i ? "昨日涨停" : "沪深京"}样本待核验。
          </Note>
        ),
      )}
    </>
  );
}

function Sources({ report: m, data }: { report: MoodReport; data: Row }) {
  const s = m.sentiment;
  return (
    <>
      <Metrics
        rows={[
          ["盘面日期", m.day],
          ["沪深广度温度", num(m.today.share, 1)],
          ["可比样本", integer(m.today.valid)],
        ]}
      />
      <Note>
        手动留存保存指数、沪深京赚钱效应和昨日涨停队列的三轴证据。五日观察、条件计划和候选跟踪仅供当前回看，不写入留存。
      </Note>
      {s ? (
        <>
          <EmotionSources sentiment={s} captureLabel="保留本次读数" />
          <Fold title="规则和参考资料" meta={s.provenance?.rule_version}>
            <div className="pad stack">
              {rows(s.references)
                .filter((r) => /^https:\/\//.test(r.url))
                .map((r) => (
                  <article key={r.url}>
                    <a
                      className="link"
                      href={r.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {r.title} ↗
                    </a>
                    <p className="sub">{r.use}</p>
                  </article>
                ))}
              <p>{s.notice}</p>
            </div>
          </Fold>
        </>
      ) : (
        <Note warm>当日三轴输入版本或计算日期无法核验，不能留存。</Note>
      )}
      <MarketDataCoverage coverage={data.data_coverage} />
      <Warnings items={data.warnings} />
    </>
  );
}

export default function DeskMood({
  date,
  data,
  error,
  loading,
  reload,
  onStock,
}: Props) {
  const dates = useContext(ChartMarketDatesContext);
  const report = useMemo(
    () => (data && !error ? moodReport(data, date, dates) : null),
    [date, data, dates, error],
  );
  if (!data || !report)
    return (
      <div className="ui-view">
        <Title title="市场情绪" />
        {loading && !error ? (
          <Loading />
        ) : (
          <ErrorBox
            message={error || "所选日期的情绪样本尚未核验。"}
            retry={reload}
          />
        )}
      </div>
    );
  return (
    <MoodScreen
      key={date + "|" + report.snapshot}
      report={report}
      data={data}
      reload={reload}
      onStock={onStock}
    />
  );
}

function MoodScreen({
  report: m,
  data: d,
  reload,
  onStock,
}: {
  report: MoodReport;
  data: Row;
  reload: () => void;
  onStock: OpenStock;
}) {
  const [panels, setPanels] = useState<Panel[]>([]);
  const [which, switchFive] = useState<"broken" | "seal">("broken");
  const [selected, showIndex] = useState("");
  const [period, change] = useState<Period>("D");
  const { day: date, sentiment: s, outlook, insight, previous } = m;
  const compact = useApi<Row>(
    panels.includes("breadth")
      ? "/market/desk/summary?date=" + encodeURIComponent(date)
      : null,
  );
  const summary = boundSummary(compact.data, date);
  const ctx = { date, outlook, insight, previous },
    feedback = { data: d, date, onStock };
  function open(panel: Panel) {
    setPanels([panel]);
  }
  function drill(panel: Panel) {
    setPanels((current) => {
      const index = current.lastIndexOf(panel);
      return index === -1 ? [...current, panel] : current.slice(0, index + 1);
    });
  }
  function detail(panel: Panel) {
    switch (panel) {
      case "breadth":
        return compact.loading && !summary ? (
          <Loading />
        ) : !compact.error && summary && summary.snapshot_id === m.snapshot ? (
          <>
            <SampleScope
              summary={summary}
              date={date}
              emotion={m.legacy}
              breadth={m.breadth}
            />
            <div>
              <h3>昨日涨停与板高样本</h3>
              <p className="sub mt8">
                短线接力按 {previous || "严格前一交易日"}{" "}
                确认的涨停队列看价格，可比 {integer(m.short?.sample_count)} 只。
                连板反馈按已核板高汇总 {integer(m.feedback?.total)}{" "}
                只，昨日首板只进概览，明细从二板开始。两组分别取证，样本数可以不同。
              </p>
            </div>
          </>
        ) : (
          <ErrorBox
            message={compact.error || "收盘涨跌样本与当日情绪版本不一致。"}
            retry={compact.reload}
          />
        );
      case "stage":
        return <MoodStage report={m} />;
      case "history":
        return <MoodHistory report={m} />;
      case "indices":
        return <MoodIndex report={m} />;
      case "plan":
        return <MoodPlan {...ctx} />;
      case "gate":
        return <MoodGate {...ctx} />;
      case "targets":
        return <MoodTargets {...ctx} onStock={onStock} report={m} />;
      case "cohorts":
        return <MoodCohorts date={date} short={m.short} />;
      case "feedback":
        return m.feedback ? (
          <CloseFeedback {...feedback} />
        ) : (
          <Note warm>
            {m.coverage?.reason ||
              "昨日板高样本、前置日期或行情版本待核验，暂不合计。"}
          </Note>
        );
      case "broken":
        return <BrokenStructure data={d} date={date} />;
      case "five":
        return <CloseFive {...feedback} which={which} set={switchFive} />;
      case "moreBroken":
        return (
          <BrokenBoardAnalysis
            data={d.broken_board_analysis}
            date={date}
            snapshotId={m.snapshot}
            onStock={onStock}
          />
        );
      case "moreFeedback":
        return (
          <LadderFeedback
            rows={m.multi}
            firstBoardRows={m.first}
            firstBoardCoverage={m.coverage || {}}
            date={date}
            snapshotId={m.snapshot}
            onStock={onStock}
          />
        );
      case "definitions":
        return <MetricDefinitions report={m} />;
      case "snapshot":
        return <Sources report={m} data={d} />;
    }
  }
  // Keep parent dialogs mounted. Back/Escape restores their sort, page and regime.
  function renderDialog(index: number): ReactNode {
    const panel = panels[index];
    if (!panel) return null;
    const back = () => setPanels((current) => current.slice(0, index));
    const backLabel =
      index === 0
        ? "返回"
        : panel === "moreFeedback"
          ? "返回连板反馈"
          : panel === "five" || panel === "moreBroken"
            ? "查看炸板结构"
            : "返回上层";
    const observing = observe.some((key) => panel === key);
    const title = observing
      ? "收盘市场观察"
      : panel === "five" && which === "seal"
        ? "封单资金前五"
        : labels[panel];
    return (
      <Modal
        wide={panel !== "broken" && panel !== "breadth"}
        title={title + " · " + date}
        escapeUnderStock
        onClose={back}
      >
        <div className="modal-body ui-view ui-mood">
          {observing && (
            <div className="dialognav">
              {observe.map((k) => (
                <button
                  type="button"
                  key={k}
                  aria-pressed={panel === k}
                  className={"pill" + (panel === k ? " on" : "")}
                  onClick={() =>
                    setPanels((current) => [...current.slice(0, index), k])
                  }
                >
                  {labels[k]}
                </button>
              ))}
            </div>
          )}
          <div className="stack" key={panel}>
            {detail(panel)}
          </div>
          <DialogFoot close={back} label={backLabel}>
            {panel === "cohorts" && (
              <button
                type="button"
                className="btn"
                onClick={() => drill("feedback")}
              >
                查看按昨日高度统计的反馈
              </button>
            )}
            {panel === "feedback" && (
              <>
                <a
                  className="btn"
                  href={marketPageLink("market", date)}
                  onClick={() => setPanels([])}
                >
                  回盘面总览
                </a>
                {m.feedback && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => drill("moreFeedback")}
                  >
                    行业题材与更多明细
                  </button>
                )}
              </>
            )}
            {panel === "broken" && (
              <>
                <button
                  type="button"
                  className="btn gold"
                  onClick={() => {
                    switchFive("broken");
                    drill("five");
                  }}
                >
                  炸板池前五
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => drill("moreBroken")}
                >
                  近 7 日与分类筛选
                </button>
              </>
            )}
            {panel === "five" && (
              <a
                className="btn"
                href={marketPageLink("ladder", date)}
                onClick={() => setPanels([])}
              >
                看涨停梯队
              </a>
            )}
            {panel === "history" && (
              <button
                type="button"
                className="btn"
                onClick={() => drill("snapshot")}
              >
                来源与留存
              </button>
            )}
            {panel === "stage" && (
              <button
                type="button"
                className="btn"
                onClick={() => drill("plan")}
              >
                执行计划
              </button>
            )}
          </DialogFoot>
        </div>
        {renderDialog(index + 1)}
      </Modal>
    );
  }
  return (
    <div className="ui-view ui-mood" data-ui-page="emotion">
      <div className="detbar mood-desk">
        <Title title="市场情绪" sub={date + " · 收盘回看"}>
          <div className="wrap">
            <button
              type="button"
              className="icon small"
              title="刷新市场情绪"
              aria-label="刷新市场情绪"
              onClick={reload}
            >
              <RefreshCw size={15} />
            </button>
            <button
              type="button"
              className="btn small"
              aria-label="查看样本差异"
              onClick={() => open("breadth")}
            >
              <span className="mood-scope">查看样本差异</span>
              <CircleHelp size={14} />
            </button>
            <button
              type="button"
              className="btn small"
              onClick={() => open("snapshot")}
            >
              <Bookmark size={14} />
              复盘留存
            </button>
          </div>
        </Title>
        {(!outlook || !s || !m.calendarValid) && (
          <Note warm>
            {date} · {!outlook ? "温度与计划版本未核验。" : ""}
            {!s ? "三轴样本日期或输入版本不符。" : ""}
            {!m.calendarValid ? "交易日历待核验。" : ""}仅展示可核对的同日证据。
          </Note>
        )}
        <MoodOverview report={m} open={open}>
          <MoodBrief report={m} open={open} />
        </MoodOverview>
        <MoodBoard
          report={m}
          onStock={onStock}
          open={open}
          showIndex={(id) => {
            change("D");
            showIndex(id);
          }}
        />
        <div className="mood-foot">
          <span>
            按当前留存资料回看 · 周期仅作观察，
            {outlook?.plan?.trigger_state === "unobserved"
              ? "次日条件尚未触发"
              : "次日计划待核验"}
          </span>
          <button
            type="button"
            className="link"
            onClick={() => open("snapshot")}
          >
            来源与留存
          </button>
        </div>
      </div>
      {selected && (
        <FullIndexChart
          selected={selected}
          date={date}
          dates={m.dates}
          period={period}
          change={change}
          close={() => showIndex("")}
        />
      )}
      {renderDialog(0)}
    </div>
  );
}
