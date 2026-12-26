/** Research uses a separate quote date. Opening prices never creates a research job. */
import { useContext, useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  History,
  ListTree,
  Play,
  Search,
} from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import StockSignals from "../fuyao/StockSignals";
import DatePicker from "../../components/DatePicker";
import CopyStockCode from "../../components/CopyStockCode";
import {
  stockExtraMetrics,
  stockSummaryEndpoint,
} from "../../components/stockExtraMetrics";
import { amount, dateTime, integer, num } from "../../lib/format";
import { useApi, usePageActive, type Row } from "../../lib/api";
import { StudyAsk } from "./StudyAsk";
import type { ResearchModel } from "../research/Research";
import { researchTaskProgress } from "../research/researchProgress";
import ResearchTaskProgress from "../research/ResearchTaskProgress";
import { DeskSessionContext } from "./DeskSession";
import {
  Change,
  DataRows,
  FindInput,
  Head,
  Metrics,
  Note,
  Fold,
  Reading,
  Seg,
  Title,
} from "./Prototype";
import { Sheet, useSearchTerm } from "./DeskControls";
import {
  studyPlot,
  studyReadError,
  studyStats,
  studySymbols,
  type StudyPlot,
} from "./researchData";
import { indexNames, type Period } from "./deskData";
import IndexChart from "./IndexChart";
import { useResearchArrival } from "../research/useResearchArrival";
import { studyObservation } from "./DeskResearchObservation";
import DeskResearchOutlook from "./DeskResearchOutlook";
import { Material, ResearchReader } from "./DeskResearchReader";
import "./DeskOverview.css";
import "./DeskResearch.css";

export type StudyScope = {
  model: ResearchModel;
  period: Period;
  day: string;
  current: string;
  index: boolean;
  id: string;
  name: string;
  chart: StudyPlot | null;
  outlook: React.ReactNode;
  dailyPct?: number | null;
  view: (chapter: string) => void;
  close: () => void;
  chooseDay: (v: string) => void;
  openChart: () => void;
};
export default function DeskResearch({ model: m }: { model: ResearchModel }) {
  const session = useContext(DeskSessionContext);
  const active = usePageActive();
  const dates = session?.dates || [],
    current = dates.at(-1) || "";
  const [picked, setDay] = useState(m.origin?.chartDate || "");
  const day = dates.includes(picked) ? picked : current;
  const [text, type] = useState(""),
    query = useSearchTerm(text);
  const [period, change] = useState<Period>(m.origin?.chartPeriod || "D"),
    [panel, view] = useState("");
  const area = useRef<HTMLDivElement>(null);
  const [originWarning, warn] = useState("");
  useResearchArrival(active && !!dates.length, (target) => {
    if (!target || !dates.includes(target.day)) {
      warn("问题出处缺少可核验的标的或交易日，未切换研究对象。");
      return false;
    }
    const { id: symbol, day: date, index, period, report } = target;
    warn("");
    setDay(date);
    change(period);
    type(symbol);
    if (
      !report ||
      m.report?.report_id !== report ||
      m.report?.data_cutoff !== date ||
      m.report?.instrument?.instrument_id !== symbol ||
      m.selected?.instrument_id !== symbol
    ) {
      m.selectInstrument({
        instrument_id: symbol,
        name: symbol,
        kind: index ? "index" : "stock",
      });
      if (report) void m.load(report, { id: symbol, day: date });
    }
    view(report ? "overview" : "");
    return true;
  });
  const close = () => view("");
  useEffect(() => {
    if (!active) {
      view("");
      m.setMaterial(null);
    }
  }, [active, m.setMaterial]);
  const selecting = text.trim() !== query;
  const picks = useApi<Row>(
    day && !selecting
      ? "/market/desk/research?" + new URLSearchParams({ date: day, query })
      : null,
  );
  const choices = studySymbols(picks.data, day, text);
  const id = m.selected?.instrument_id || "";
  const read = useApi<StudyPlot>(
    id && day
      ? "/market/desk/instrument-chart?" +
          new URLSearchParams({ date: day, instrument_id: id, period })
      : null,
  );
  const chart = studyPlot(read.data, id, day, period);
  const index =
    (chart?.kind ?? m.selected?.kind) === "index" ||
    Object.hasOwn(indexNames, id);
  const summary = useApi<Row>(
    id && day && !index ? stockSummaryEndpoint(id, day) : null,
  );
  const assessment = useApi<Row>(
    id && day && !index
      ? "/market/desk/research-observation?" +
          new URLSearchParams({ date: day, instrument_id: id })
      : null,
  );
  const observed =
    assessment.error || read.error
      ? null
      : studyObservation(assessment.data, chart);
  const outlook =
    !id || index ? null : observed ? (
      <DeskResearchOutlook key={id + day} data={observed} />
    ) : assessment.loading || read.loading ? (
      <p className="sub" role="status">
        正在核对完整日、周、月线…
      </p>
    ) : (
      <ErrorBox
        message={studyReadError(
          "本地观察",
          assessment.error ||
            read.error ||
            day + " 的本地行情、收盘或复权口径无法核对，分周期观察待核验。",
        )}
        retry={() => {
          assessment.reload();
          read.reload();
        }}
      />
    );
  const stats = studyStats(summary.data, chart);
  const name = chart?.name || m.selected?.name || id;
  const now = m.report && m.report.instrument?.instrument_id === id;
  const openChart = () => m.onStock(id, day);
  const chooseDay = (value: string) => {
    setDay(value);
    change("D");
  };
  const scope: StudyScope = {
    model: m,
    period,
    day,
    current,
    index,
    id,
    name,
    chart,
    outlook,
    openChart,
    view,
    close,
    chooseDay,
    dailyPct: (index ? chart?.quote : stats)?.change_pct,
  };
  const select = (r: Row) => {
    if (r.instrument_id !== id) {
      m.selectInstrument(r);
      change("D");
    }
    if (window.innerWidth <= 860)
      requestAnimationFrame(() =>
        area.current?.scrollIntoView({ block: "start" }),
      );
  };
  const top = choices?.find((r) => r.kind === "stock");
  const meta = stockExtraMetrics(stats, id, day);
  const changeOf =
    chart?.kind === "index"
      ? chart.quote?.change_pct
      : meta.daily.known
        ? stats?.change_pct
        : null;
  const items = dates.slice(-3).reverse();
  if (day && !items.includes(day)) items.push(day);
  const list =
    m.history.data?.items?.filter((r: Row) => r.instrument_id === id) ?? [];
  const completed = researchTaskProgress(m.taskSnapshot).complete;
  const progress = m.taskSnapshot && (
    <ResearchTaskProgress
      task={m.taskSnapshot}
      pollError={m.taskId ? m.task.error : undefined}
      onRetry={m.taskId ? m.task.reload : undefined}
    />
  );
  const error =
    read.error ||
    (!chart && !read.loading && id
      ? "未能核验该日的标的、时间或行情版本，请重新读取。"
      : "");
  const warnings =
    summary.error ||
    (!stats && chart && !index && !summary.loading
      ? "个股摘要与图表的日期或行情版本无法核对。"
      : "");
  const rows: [string, string, React.ReactNode][] = [
    [
      "收盘行情",
      chart?.quote?.date || "未知",
      <button type="button" className="link" onClick={openChart}>
        {index ? "查看图表" : "打开个股"}
      </button>,
    ],
    [
      "历史 K 线",
      chart
        ? integer(chart.bars.length) +
          " 根 · " +
          { D: "日 K", W: "周 K", M: "月 K" }[period]
        : "—",
      <button
        type="button"
        className="link"
        disabled={!chart?.bars.length}
        onClick={() => view("quotes")}
      >
        核对报价
      </button>,
    ],
    [
      "公告与财务",
      index ? "指数不适用" : now ? "按报告时间核对" : "需单独调研",
      !index ? (
        <button
          type="button"
          className="link"
          onClick={() => view(now ? "valuation" : "job")}
        >
          {now ? "核对来源" : "运行边界"}
        </button>
      ) : (
        "—"
      ),
    ],
    [
      "研究报告",
      index
        ? "指数不适用"
        : m.history.error || !m.history.data
          ? "待核验"
          : list.length
            ? "已留存 " + list.length + " 份"
            : "暂无记录",
      <button type="button" className="link" onClick={() => view("past")}>
        研究历史
      </button>,
    ],
  ];
  return (
    <div className="ui-view ui-study" data-ui-page="research">
      {originWarning && <ErrorBox message={originWarning} />}
      <Title
        title="个股研究"
        sub="研究日期独立于盘面。选股即可核对本地行情，查询材料需手动确认。"
      >
        <div className="wrap">
          <Seg
            label="研究截止日"
            value={day}
            onChange={chooseDay}
            items={items.map((d) => [d, d])}
          />
          <DatePicker
            ariaLabel="其他研究日期"
            value={day}
            allowedDates={dates}
            onChange={chooseDay}
            disabled={!dates.length}
            compact
          />
        </div>
      </Title>
      {m.origin && (
        <div className="ui-origin spread wrap">
          <span className="sub">
            来自{m.origin.label}
            {m.origin.observationDate
              ? " · 观察日 " + m.origin.observationDate
              : ""}
            {m.origin.chartDate ? " · 图表截止 " + m.origin.chartDate : ""}
          </span>
          <button type="button" className="link" onClick={m.onReturn}>
            <ArrowLeft size={15} />
            返回{m.origin.name}详情
          </button>
        </div>
      )}
      <div className="study-tools spread">
        <div className="wrap">
          <button type="button" className="btn" onClick={() => view("past")}>
            <History size={16} />
            研究历史
            {m.history.data && <span>{integer(m.history.data.total)}</span>}
          </button>
          {!index && (
            <button
              type="button"
              className="btn"
              onClick={() => view("overview")}
            >
              <ListTree size={16} />
              {now ? "阅读报告" : "六章目录"}
            </button>
          )}
          {now && m.report?.schema_version === 2 && (
            <>
              <button
                type="button"
                className="link"
                onClick={() => view("valuation")}
              >
                财务核对
              </button>
              <button
                type="button"
                className="link"
                onClick={() => view("technical")}
              >
                冻结行情
              </button>
              <button
                type="button"
                className="link"
                onClick={() => view("evidence")}
              >
                材料索引
              </button>
            </>
          )}
        </div>
        {!index && (
          <button
            type="button"
            className="btn solid"
            disabled={m.busy}
            onClick={() => view("job")}
          >
            <Play size={15} />
            {!id
              ? "运行说明"
              : m.busy
                ? "处理中"
                : now
                  ? "重新调研"
                  : "运行研究"}
          </button>
        )}
      </div>
      <div className="split scope-top">
        <section className="card">
          <Head
            title="选择标的"
            side={<span className="tag">股票 / 指数</span>}
          />
          <div className="padx pb">
            <FindInput
              label="搜索个股或指数"
              placeholder="名称 / 代码 / 拼音"
              value={text}
              change={type}
            />
            <div className="vlist mt">
              {picks.error ? (
                <ErrorBox message={picks.error} retry={picks.reload} />
              ) : selecting || picks.loading ? (
                <Loading />
              ) : !choices ? (
                <Note warm>无法核对当日标的与涨跌幅。</Note>
              ) : choices.length ? (
                choices.map((r) => (
                  <button
                    key={r.instrument_id}
                    type="button"
                    className={
                      "study-pick" + (id === r.instrument_id ? " on" : "")
                    }
                    aria-pressed={r.instrument_id === id}
                    onClick={() => select(r)}
                    title={r.reason || undefined}
                  >
                    <span className="s-name grow">
                      <b>
                        {r.is_suggestion ? "可能想找 · " : ""}
                        {r.name}
                      </b>
                      <small>{r.instrument_id}</small>
                    </span>
                    <Change value={r.change_pct} />
                    <ChevronRight size={14} />
                  </button>
                ))
              ) : (
                <div className="empty">
                  <Search />
                  <h3>没有匹配项</h3>
                  <p>仅查询已留存的股票和指数。</p>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() => type("")}
                  >
                    清空筛选
                  </button>
                </div>
              )}
            </div>
          </div>
        </section>
        <div ref={area} className="stack ui-study-detail">
          {m.error && <ErrorBox message={m.error} />}
          {m.busy && !m.taskSnapshot && <Loading />}
          {!completed && progress}
          {!m.selected ? (
            <section className="card">
              <div className="empty">
                <span className="symbol">
                  <BookOpen />
                </span>
                <h3>先选要研究的股票或指数</h3>
                <p>按研究截止日搜索标的。查看市场资料不会自动提交研究。</p>
                {top && (
                  <button
                    type="button"
                    className="btn solid"
                    onClick={() => select(top)}
                  >
                    {query ? "查看首个匹配项" : "查看成交额榜首"}
                    <ArrowRight size={15} />
                  </button>
                )}
              </div>
            </section>
          ) : (
            <>
              <section className="card">
                <Head
                  title={
                    <>
                      {name} <CopyStockCode instrumentId={id} variant="full" />
                    </>
                  }
                >
                  <div className="wrap">
                    <button type="button" className="link" onClick={openChart}>
                      完整 K 线<ChevronRight size={14} />
                    </button>
                    <StudyAsk
                      name={name}
                      id={id}
                      day={day}
                      index={index}
                      period={period}
                    />
                  </div>
                </Head>
                <Metrics
                  rows={[
                    [index ? "收盘点位" : "收盘价", num(chart?.quote?.close)],
                    [
                      "当日涨跌",
                      meta.suspended && !index ? (
                        "停牌"
                      ) : (
                        <Change value={changeOf} />
                      ),
                    ],
                    ["成交额", amount(chart?.quote?.amount)],
                    ...(!index
                      ? ([
                          [
                            "近 30 交易日",
                            <span title={meta.thirty.reason}>
                              <Change
                                value={
                                  meta.thirty.known
                                    ? stats?.change_30d_pct
                                    : null
                                }
                              />
                            </span>,
                          ],
                        ] as [string, React.ReactNode][])
                      : []),
                  ]}
                />
                {stats && (
                  <div className="ui-study-limits wrap">
                    <span title={meta.ytd.reason}>
                      年内涨幅{" "}
                      <Change
                        value={meta.ytd.known ? stats.return_ytd_pct : null}
                      />
                    </span>
                    <span title={meta.annual.reason}>
                      年内涨停 <b>{meta.annual.value}</b>
                    </span>
                    <span title={meta.recent.reason}>
                      最近确认 <b>{meta.recent.value}</b>
                    </span>
                  </div>
                )}
                {!index && id && day && (
                  <div className="padx">
                    <StockSignals symbol={id} date={day} quiet />
                  </div>
                )}
                <div className="footnote">
                  行情截止 {day} · {index ? "指数点位" : "未复权报价"}
                  。公告与财务需单独查询。{chart?.reason}
                </div>
                {summary.loading && !stats && (
                  <div className="padx pb sub" role="status">
                    正在核对涨幅、历史收益和涨停记录…
                  </div>
                )}
                {warnings && (
                  <div className="padx pb">
                    <ErrorBox message={warnings} retry={summary.reload} />
                  </div>
                )}
              </section>
              {now && m.report && (
                <section className="card study-retained">
                  <div className="spread">
                    <div className="wrap">
                      <BookOpen size={17} />
                      <h3>已留存研究</h3>
                      <span
                        className={
                          "tag " +
                          (m.report.status === "partial" ? "amber" : "")
                        }
                      >
                        {researchTaskProgress(m.report).statusLabel}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="link"
                      onClick={() => view("overview")}
                    >
                      阅读报告 <ArrowRight size={15} />
                    </button>
                  </div>
                  <p>
                    报告行情截至 {m.report.data_cutoff || "待核验"} · 材料查询{" "}
                    {dateTime(m.report.research_as_of_ms)} · 保留至{" "}
                    {dateTime(m.report.cache?.expires_at_ms)}
                  </p>
                  {m.report.data_cutoff !== day && (
                    <p className="study-caution">
                      与本页研究日 {day}{" "}
                      不同。下方观察只用所选日行情，报告仍用冻结资料。
                    </p>
                  )}
                  {completed && progress && (
                    <details>
                      <summary>研究已完成 · 查看执行过程</summary>
                      {progress}
                    </details>
                  )}
                </section>
              )}
              {completed && !now && progress}
              {outlook}
              <StudyChart
                scope={scope}
                period={period}
                change={change}
                error={error}
                retry={read.reload}
              />
              <Fold
                title="资料清单与来源"
                meta={index ? "指数行情" : "报价与研究范围"}
              >
                <DataRows
                  sortBy={[(r) => r[0], (r) => r[1], null]}
                  align={{ 1: "left" }}
                  caption="研究证据"
                  heads={["材料", "留存情况", "查看"]}
                  rows={rows}
                  rowKey={(row) => row[0]}
                  cells={(row) => row}
                />
                <div className="ui-study-run spread">
                  <span>
                    {index
                      ? "指数仅供行情查看"
                      : day === current
                        ? "材料按实际查询时间留存"
                        : "历史行情只供查阅，运行研究使用当前业务日"}
                  </span>
                  <button
                    type="button"
                    className="link"
                    onClick={() => view("scope")}
                  >
                    研究范围 <ChevronRight size={15} />
                  </button>
                </div>
              </Fold>
            </>
          )}
        </div>
      </div>
      {panel === "scope" ? (
        <Sheet title="研究证据需要哪些日期" close={close}>
          <Reading
            items={[
              ["研究截止日", day, "研究输入与盘面手选日互相独立"],
              ["最近业务日", current, "新研究只按本地业务日冻结"],
              [
                "公告可知时间",
                now && m.report?.research_as_of_ms
                  ? dateTime(m.report.research_as_of_ms)
                  : "见留存材料",
                "披露时间与实际取得时间分别核对",
              ],
              [
                "报告行情截止日",
                (now && m.report?.data_cutoff) || "暂无报告",
                "查阅历史报告不会替换冻结行情",
              ],
            ]}
          />
        </Sheet>
      ) : panel === "quotes" ? (
        <Sheet title={name + " · 核对报价"} close={close}>
          <Note>
            {day} · {index ? "指数点位" : "未复权价格，单位元"} ·
            成交额为人民币，* 表示周期未完成或覆盖不足。
          </Note>
          <DataRows
            sortBy={[
              (r) => r.date,
              (r) => r.open,
              (r) => r.high,
              (r) => r.low,
              (r) => r.close,
              (r) => r.change_pct,
              (r) => r.amount,
            ]}
            initialOrder={{ column: 0, direction: "desc" }}
            caption="研究行情"
            heads={["日期", "开", "高", "低", "收", "涨跌", "成交额"]}
            rows={[...(chart?.bars || [])].reverse()}
            rowKey={(b) => b.date}
            cells={(b) => [
              b.date + (b.complete === false ? " *" : ""),
              num(b.open),
              num(b.high),
              num(b.low),
              num(b.close),
              <Change value={b.change_pct} />,
              amount(b.amount),
            ]}
          />
        </Sheet>
      ) : (
        panel && <ResearchReader scope={scope} chapter={panel} />
      )}
      {m.material && (
        <Material item={m.material} close={() => m.setMaterial(null)} />
      )}
    </div>
  );
}

function StudyChart({
  scope: s,
  period,
  change,
  error,
  retry,
}: {
  scope: StudyScope;
  period: Period;
  change: (v: Period) => void;
  error: string;
  retry: () => void;
}) {
  return (
    <div className="desk-home ui-study-chart">
      <IndexChart
        name={s.name}
        stock={!s.index}
        id={s.id}
        date={s.day}
        period={period}
        change={change}
        data={s.chart}
        error={error}
        retry={retry}
        open={s.openChart}
      />
    </div>
  );
}
