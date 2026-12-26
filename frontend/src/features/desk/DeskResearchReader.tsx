import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Play, RefreshCw } from "lucide-react";
import { useApi, list, type Row } from "../../lib/api";
import { dateTime, integer, num } from "../../lib/format";
import { visibleIndicatorData } from "../../lib/indicatorVisibility";
import { Badge, Loading, ErrorBox } from "../../components/UI";
import ResearchDetails from "../research/ResearchDetails";
import ResearchTaskProgress from "../research/ResearchTaskProgress";
import { researchTaskProgress } from "../research/researchProgress";
import { researchUrl } from "../research/researchEvidencePresentation";
import { Change, DataRows, Fold, Note, Reading } from "./Prototype";
import { Sheet } from "./DeskControls";
import { StudyAsk, previewResearch } from "./StudyAsk";
import type { StudyScope } from "./DeskResearch";
import {
  researchFields,
  researchSections,
  studyReadError,
} from "./researchData";
import { frozenObservation, frozenTechnical } from "./DeskResearchObservation";
import DeskResearchOutlook from "./DeskResearchOutlook";
import DeskResearchFinance, { checkedStatements } from "./DeskResearchFinance";

export function ResearchReader({
  scope: s,
  chapter: key,
}: {
  scope: StudyScope;
  chapter: string;
}) {
  const { model: m, id, index, day, name, view, close, current, chart } = s;
  const report =
    id && m.report?.instrument?.instrument_id === id ? m.report : null;
  const legacy = !!report && report.schema_version !== 2;
  const reading = key !== "job" && key !== "past";
  const [runId, setRunId] = useState("");
  const [inlineProgress, setInlineProgress] = useState(false);
  const progress = useApi<Row>(
    key === "past" && runId
      ? "/tasks/" + encodeURIComponent(runId) + "?view=workbench"
      : null,
  );
  const hist = m.history;
  const processId = useId();
  const refreshHistory = useRef<HTMLButtonElement>(null);
  const tabs = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (key !== "past") return;
    // Match the history card layout. Moving the panel never reloads its task.
    const narrow = window.matchMedia("(max-width: 920px)");
    const sync = () => setInlineProgress(narrow.matches);
    sync();
    narrow.addEventListener("change", sync);
    return () => narrow.removeEventListener("change", sync);
  }, [key]);
  const processPanel = runId && (
    <div id={processId} className="study-history-progress">
      {progress.error ? (
        <ErrorBox message={progress.error} retry={progress.reload} />
      ) : progress.data ? (
        <ResearchTaskProgress task={progress.data} />
      ) : (
        <Loading />
      )}
    </div>
  );
  const load = async (row: Row) => {
    const item = await m.load(row.report_id || row.job_id, {
      id: row.instrument_id,
      day: row.data_cutoff,
    });
    if (item && body.current) {
      if (item.data_cutoff) s.chooseDay(item.data_cutoff);
      view("overview");
      requestAnimationFrame(() =>
        tabs.current
          ?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
          ?.focus({ preventScroll: true }),
      );
    }
  };
  useEffect(() => {
    if (document.activeElement?.id.startsWith("research-evidence-")) return;
    const container = body.current?.closest(".modal-body");
    if (container) container.scrollTop = 0;
  }, [key, report?.report_id]);
  useEffect(() => {
    // Returning from the reader removes its history button. A reload also
    // temporarily disables the refresh button. Respect any focus the user moved.
    if (
      key === "past" &&
      !hist.loading &&
      document.activeElement === document.body
    )
      refreshHistory.current?.focus({ preventScroll: true });
  }, [key, hist.loading]);
  const launch = () => {
    if (
      !id ||
      m.busy ||
      index ||
      previewResearch ||
      day !== current ||
      !chart?.bars.length
    )
      return;
    close();
    void m.run();
  };
  const actions = (
    <>
      {key !== "past" && (
        <button type="button" className="link" onClick={() => view("past")}>
          研究历史
        </button>
      )}
      {!reading && report && (
        <button type="button" className="btn" onClick={() => view("overview")}>
          返回报告
        </button>
      )}
      {key !== "job" && !index && (
        <button type="button" className="btn" onClick={() => view("job")}>
          {report ? "重新调研" : "运行说明"}
        </button>
      )}
      {key === "job" &&
        !index &&
        id &&
        (current !== day ? (
          <button
            type="button"
            className="btn"
            onClick={() => s.chooseDay(current)}
          >
            回到业务日 {current}
          </button>
        ) : (
          <button
            type="button"
            className="btn gold"
            onClick={launch}
            disabled={m.busy || previewResearch || !chart?.bars.length}
          >
            <Play size={15} />
            {m.busy ? "正在读取" : report ? "确认重新调研" : "确认运行研究"}
          </button>
        ))}
    </>
  );
  return (
    <Sheet
      title={
        key === "job"
          ? "确认研究范围"
          : key === "past"
            ? "研究历史"
            : report
              ? (report.instrument?.name || name) +
                " · " +
                id +
                (legacy ? " · 旧版研究" : " · 研究报告")
              : "研究目录 · 尚未打开报告"
      }
      classes="ui-study-reader"
      close={close}
      actions={actions}
    >
      <div ref={body} className="study-reader-top">
        {reading && report && (
          <div className="study-report-info spread">
            <div>
              <p>
                报告行情截至 <b>{report.data_cutoff || "待核验"}</b> · 材料查询{" "}
                <b>{dateTime(report.research_as_of_ms)}</b>
              </p>
              <small>
                保留至 {dateTime(report.cache?.expires_at_ms)} ·
                材料按实际取得时间核对，不回填历史。
              </small>
              {report.data_cutoff !== day && (
                <p className="study-caution">
                  当前研究日 {day}，以下仅展示报告冻结内容。
                </p>
              )}
            </div>
            <div className="wrap">
              {report.status === "partial" && !legacy && (
                <button
                  type="button"
                  className="study-gap-link"
                  onClick={() => view("evidence")}
                >
                  材料有缺口
                  {report.gaps?.length
                    ? " · " + report.gaps.length + " 项"
                    : ""}
                </button>
              )}
              {report.data_cutoff && (
                <StudyAsk
                  period={s.period}
                  id={id}
                  name={report.instrument.name || name}
                  day={report.data_cutoff}
                  index={false}
                  reportId={report.report_id}
                />
              )}
            </div>
          </div>
        )}
        {reading && !legacy && (
          <div
            ref={tabs}
            className="study-chapters"
            role="tablist"
            aria-label="调研内容"
          >
            {researchSections.map(([k, label], i) => (
              <button
                type="button"
                role="tab"
                id={"research-tab-" + k}
                aria-controls={
                  report
                    ? "research-v2-" + k
                    : key === k
                      ? "study-unopened"
                      : undefined
                }
                aria-selected={key === k}
                tabIndex={key === k ? 0 : -1}
                key={k}
                onClick={() => {
                  if (key === k)
                    body.current?.closest(".modal-body")?.scrollTo(0, 0);
                  else view(k);
                }}
                onKeyDown={(e) => {
                  const total = researchSections.length;
                  const target =
                    e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? total - 1
                        : ["ArrowRight", "ArrowDown"].includes(e.key)
                          ? (i + 1) % total
                          : ["ArrowLeft", "ArrowUp"].includes(e.key)
                            ? (i + total - 1) % total
                            : -1;
                  if (target >= 0) {
                    e.preventDefault();
                    view(researchSections[target][0]);
                    tabs.current
                      ?.querySelectorAll("button")
                      [target].focus({ preventScroll: true });
                  }
                }}
              >
                <span>0{i + 1}</span>
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {m.error && <ErrorBox message={m.error} />}
      {key === "job" ? (
        <>
          <Reading
            items={[
              ["研究标的", name || "未选", id],
              ["资料截止", day || "—", "运行使用 " + current],
              [
                "运行状态",
                m.taskSnapshot
                  ? researchTaskProgress(m.taskSnapshot).statusLabel
                  : report
                    ? "已留存"
                    : "未提交",
              ],
            ]}
          />
          {m.taskSnapshot && (
            <ResearchTaskProgress
              task={m.taskSnapshot}
              onRetry={m.taskId ? m.task.reload : undefined}
              pollError={m.taskId ? m.task.error : undefined}
            />
          )}
          <Note warm={previewResearch || index || current !== day}>
            {index
              ? "指数仅支持行情查看，个股研究任务需要选择股票。"
              : !id
                ? "先返回选择研究标的。"
                : current !== day
                  ? "当前选择为历史行情。新资料不能回填至该日，请先切换到当前业务日。"
                  : previewResearch
                    ? "当前仅可查看已有报告，未开放外部材料采集和研究任务。"
                    : "确认后查询已配置的材料来源，按实际取得时间记录，不自动调用 AI。"}
            {report && " 重新调研会单独生成新报告，原报告仍按访问期限保留。"}
          </Note>
          <ol className="ui-study-guide">
            <li>核对研究标的、行情截止日和可用材料。</li>
            <li>
              进入队列后查看收集资料、核对证据与保存报告的进度和失败原因。
            </li>
            <li>仅把取得的资料列为证据，缺少来源的判断保留待核查。</li>
          </ol>
          {id && (
            <div className="wrap">
              <StudyAsk
                period={s.period}
                id={id}
                name={name}
                day={day}
                index={index}
                reportId={
                  report?.data_cutoff === day ? report?.report_id : undefined
                }
              />
              <button
                type="button"
                className="link"
                onClick={() => view("overview")}
              >
                打开六章目录
              </button>
            </div>
          )}
        </>
      ) : key === "past" ? (
        <>
          <div className="spread wrap study-history-head">
            <span className="sub">
              {!hist.error && hist.data && (
                <>共 {integer(hist.data.total)} 份 · </>
              )}
              主动打开后保留 {hist.data?.cache_ttl_days ?? 7} 天，刷新不续期。
            </span>
            <button
              ref={refreshHistory}
              type="button"
              className="btn small"
              onClick={hist.reload}
              disabled={hist.loading}
            >
              <RefreshCw size={15} />
              刷新研究历史
            </button>
          </div>
          {hist.error ? (
            <ErrorBox
              message={studyReadError("研究历史", hist.error)}
              retry={hist.reload}
            />
          ) : !hist.data && hist.loading ? (
            <Loading />
          ) : (
            <DataRows
              classes="table-pinned study-history"
              sortBy={[
                (r) => r.instrument?.name || r.name || r.instrument_id,
                (r) => r.data_cutoff,
                (r) => r.created_at_ms,
                (r) => researchTaskProgress(r).statusLabel,
                null,
              ]}
              align={{ 4: "left" }}
              caption="研究历史"
              heads={["名称", "行情截止", "创建时间", "状态", "操作"]}
              rows={list(hist.data)}
              rowKey={(r) => r.report_id || r.job_id}
              cells={(r) => {
                const task = researchTaskProgress(r);
                const name = r.instrument?.name || r.name || r.instrument_id;
                const context =
                  name + "，" + (r.data_cutoff || "行情截止待核验");
                const expanded = !!r.job_id && runId === r.job_id;
                const toggle = expanded ? "收起过程" : "执行过程";
                return [
                  <button
                    type="button"
                    className="s-name"
                    onClick={() => m.onStock(r.instrument_id, r.data_cutoff)}
                  >
                    <b>{name}</b>
                    <small>{r.instrument_id}</small>
                  </button>,
                  <>
                    <span className="study-history-label" aria-hidden="true">
                      行情截止
                    </span>
                    {r.data_cutoff || "—"}
                  </>,
                  <>
                    <span className="study-history-label" aria-hidden="true">
                      创建时间
                    </span>
                    <span title={"保留至 " + dateTime(r.expires_at_ms)}>
                      {dateTime(r.created_at_ms)}
                    </span>
                  </>,
                  <Badge tone={task.tone}>{task.statusLabel}</Badge>,
                  <>
                    <div className="row">
                      <button
                        type="button"
                        className="btn"
                        aria-label={"打开报告，" + context}
                        disabled={
                          m.busy ||
                          !(r.report_id || (task.complete && r.job_id))
                        }
                        onClick={() => load(r)}
                      >
                        打开报告
                      </button>
                      <button
                        type="button"
                        className="link"
                        aria-label={toggle + "，" + context}
                        aria-expanded={expanded}
                        aria-controls={expanded ? processId : undefined}
                        disabled={!r.job_id}
                        onClick={() => setRunId(expanded ? "" : r.job_id)}
                      >
                        {toggle}
                      </button>
                    </div>
                    {inlineProgress && expanded && processPanel}
                  </>,
                ];
              }}
              empty={
                <div className="empty">
                  <h3>尚无研究记录</h3>
                  <p>新研究完成后会在这里保留报告和任务记录。</p>
                </div>
              }
            />
          )}
          {!inlineProgress && processPanel}
          <Fold title="保留与重新调研">
            <p>
              主动打开报告只延长留存，不会重新取数。重新调研需要确认后独立发起，既有材料保持原始查询时间。
            </p>
          </Fold>
        </>
      ) : report ? (
        <ReportContent
          key={report.report_id || report.job_id}
          report={report}
          scope={s}
          chapter={key}
        />
      ) : key === "technical" ? (
        <div
          id="study-unopened"
          className="stack"
          role="tabpanel"
          aria-labelledby="research-tab-technical"
        >
          {!id ? (
            <Note>请先从个股研究页选择标的。</Note>
          ) : (
            <>
              <Reading
                items={[
                  ["标的", name, id],
                  ["收盘基准", num(chart?.quote?.close)],
                  ["当日涨跌", <Change value={s.dailyPct} />],
                  ["报价日", chart?.quote?.date],
                ]}
              />
              {s.outlook}
              <Note>
                仅查看本地已发布行情。尚未打开报告，未读取财务和公告。
              </Note>
              <div className="wrap">
                <button
                  type="button"
                  className="btn solid"
                  onClick={s.openChart}
                >
                  打开完整 K 线
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={!chart?.bars.length}
                  onClick={() => view("quotes")}
                >
                  核对报价
                </button>
              </div>
            </>
          )}
        </div>
      ) : (
        <div
          id="study-unopened"
          className="stack"
          role="tabpanel"
          aria-labelledby={"research-tab-" + key}
        >
          {id && key === "overview" && (
            <Reading
              items={[
                ["名称", name],
                ["代码", id],
                ["日期", day],
              ]}
            />
          )}
          <Note>
            {index ? "指数仅查看行情。" : "未打开留存报告，以下项目待核验。"}
            查看目录不会生成新研究。
          </Note>
          {researchFields[key]?.map(([title, help], i) => (
            <Fold title={title} key={title} meta="待核验" expanded={i === 0}>
              <p className="sub">{help}</p>
            </Fold>
          ))}
          <button
            type="button"
            className="link"
            onClick={() => view(key === "evidence" ? "overview" : "evidence")}
          >
            {key === "evidence" ? "查看调研总览" : "去材料索引"}
          </button>
        </div>
      )}
    </Sheet>
  );
}

function ReportContent({
  report,
  scope: s,
  chapter,
}: {
  report: Row;
  scope: StudyScope;
  chapter: string;
}) {
  const { model: m } = s;
  const legacy = report.schema_version !== 2;
  const jump = (selector: string) => {
    const target = document.querySelector<HTMLElement>(
      ".ui-study-reader " + selector,
    );
    if (!target) return;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "start" });
  };
  const { observed, financials, display } = useMemo(() => {
    const observed = frozenObservation(report);
    const financials = checkedStatements(report);
    // The overview and the detailed chapter must agree with the checked
    // periods. Keep the original receipt intact, including its evidence IDs.
    const display = legacy
      ? report
      : {
          ...report,
          financials: {
            ...report.financials,
            statements: financials.statements,
          },
          technical_assessment: frozenTechnical(report, observed),
        };
    return { observed, financials, display };
  }, [report, legacy]);
  return (
    <>
      {legacy && (
        <Note>
          原版报告按留存内容阅读，缺少的六章证据和周期判断不从现有行情补写。
        </Note>
      )}
      {!legacy && chapter === "valuation" && (
        <DeskResearchFinance
          data={financials}
          onMaterial={m.setMaterial}
          onDetails={() => jump("#research-v2-valuation")}
        />
      )}
      {!legacy &&
        chapter === "technical" &&
        (observed ? (
          <DeskResearchOutlook
            data={observed}
            frozen
            onChart={() =>
              jump("#research-v2-technical .research-frozen-chart")
            }
          />
        ) : (
          <Note warm>
            冻结标的、日期、价格口径或行情版本待核验，不使用本页行情补算。
          </Note>
        ))}
      <ResearchDetails
        report={display}
        onMaterial={m.setMaterial}
        chapter={chapter}
        onChapter={s.view}
      />
      {chapter === "overview" && report.topics?.length > 0 && (
        <Fold title="留存的题材线索">
          <p>{report.topics.join("、")}</p>
        </Fold>
      )}
      {(chapter === "evidence" || legacy) && <Materials scope={s} />}
      {chapter === "technical" && (
        <div className="wrap">
          <button
            type="button"
            className="btn"
            onClick={() => m.onStock(s.id, s.current)}
          >
            另看最新行情 {s.current}
          </button>
          <small className="sub">当前图表不会替换报告里的冻结行情。</small>
        </div>
      )}
    </>
  );
}

function Materials({ scope: s }: { scope: StudyScope }) {
  const { report: r, setMaterial } = s.model;
  if (!r) return null;
  const rows: Row[] = r.materials || [];
  return (
    <>
      {!!rows.length && (
        <Fold title="留存补充材料与原始字段" meta={rows.length + " 项"}>
          <DataRows
            sortBy={[
              (r) => r.title,
              (r) => r.source,
              (r) => r.report_period,
              (r) => r.fetched_at_ms,
              null,
            ]}
            align={{ 1: "left" }}
            caption="补充材料"
            heads={["材料", "来源", "报告期", "取得时间", "详情"]}
            rows={rows}
            rowKey={(row, i) => row.material_id || String(i)}
            cells={(row) => [
              row.title,
              row.source,
              row.report_period,
              dateTime(row.fetched_at_ms),
              <button
                type="button"
                className="link"
                onClick={() => setMaterial(row)}
              >
                原始字段
              </button>,
            ]}
          />
        </Fold>
      )}
      {r?.warnings?.length > 0 && (
        <Fold
          title="来源缺口与说明"
          meta={
            Array.isArray(r.gaps) &&
            Array.isArray(r.source_notes) &&
            r.gaps.length + r.source_notes.length === r.warnings.length
              ? r.gaps.length + " 项缺口 · " + r.source_notes.length + " 条说明"
              : r.warnings.length + " 条记录"
          }
        >
          <ul className="ui-study-guide">
            {r.warnings.map((w: string, i: number) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </Fold>
      )}
    </>
  );
}
export function Material({ item: r, close }: { item: Row; close: () => void }) {
  const url = researchUrl(r.url),
    pdf = researchUrl(r.document_url);
  return (
    <Sheet title={r.title || "来源材料"} close={close}>
      <Note>
        核对时请区分披露日、报告期和资料取得时间。公告正文以官方详情与 PDF
        为准。
      </Note>
      <div className="wrap">
        {url && (
          <a className="link" href={url} target="_blank" rel="noreferrer">
            打开材料原文 ↗
          </a>
        )}
        {pdf && (
          <a className="link" href={pdf} target="_blank" rel="noreferrer">
            打开公告 PDF ↗
          </a>
        )}
      </div>
      <pre className="material-json">
        {JSON.stringify(visibleIndicatorData(r.data || r), null, 2)}
      </pre>
    </Sheet>
  );
}
