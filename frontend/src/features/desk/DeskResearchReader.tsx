import { useEffect, useRef, useState } from "react";
import { Play, RefreshCw } from "lucide-react";
import { useApi, list, type Row } from "../../lib/api";
import { dateTime, integer, num } from "../../lib/format";
import { visibleIndicatorData } from "../../lib/indicatorVisibility";
import { Loading, ErrorBox } from "../../components/UI";
import ResearchDetails from "../research/ResearchDetails";
import ResearchTaskProgress from "../research/ResearchTaskProgress";
import { researchTaskProgress } from "../research/researchProgress";
import { researchUrl } from "../research/researchEvidencePresentation";
import { Change, DataRows, Fold, Note, Reading } from "./Prototype";
import { Sheet } from "./DeskControls";
import { StudyAsk, previewResearch } from "./StudyAsk";
import type { StudyScope } from "./DeskResearch";
import { researchFields, researchSections } from "./researchData";

export function ResearchReader({
  scope: s,
  chapter: key,
}: {
  scope: StudyScope;
  chapter: string;
}) {
  const { model: m, id, index, day, name, view, close, current, chart } = s;
  const report = m.report;
  const [runId, process] = useState("");
  const progress = useApi<Row>(
    key === "past" && runId
      ? "/tasks/" + encodeURIComponent(runId) + "?view=workbench"
      : null,
  );
  const hist = m.history;
  const tabs = useRef<HTMLDivElement>(null);
  const selected = researchSections.find(([k]) => k === key);
  const load = async (row: Row) => {
    const item = await m.load(row.report_id || row.job_id);
    if (item) {
      if (item.data_cutoff) s.chooseDay(item.data_cutoff);
      view("overview");
    }
  };
  useEffect(() => {
    if (document.activeElement?.id.startsWith("research-evidence-")) return;
    const active = tabs.current?.querySelector<HTMLButtonElement>(
      "[aria-selected=true]",
    );
    active?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [key]);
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
      {key !== "job" && (
        <button type="button" className="btn" onClick={() => view("job")}>
          {report ? "补充研究" : "运行边界"}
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
            {m.busy
              ? "正在读取"
              : m.error
                ? "立即重试"
                : report
                  ? "确认重新调研"
                  : "确认运行研究"}
          </button>
        ))}
    </>
  );
  return (
    <Sheet
      title="从报告核对证据"
      classes="ui-study-reader"
      close={close}
      actions={actions}
    >
      <div ref={tabs} className="elastic" role="tablist" aria-label="调研内容">
        {researchSections.map(([k, label], i) => (
          <button
            type="button"
            role="tab"
            id={"research-tab-" + k}
            aria-selected={key === k}
            tabIndex={key === k ? 0 : -1}
            key={k}
            className={key === k ? "pill on" : "pill"}
            onClick={() => view(k)}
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
                tabs.current?.querySelectorAll("button")[target].focus();
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="spread wrap">
        <h3>{selected?.[1]}</h3>
        {report && key !== "job" && key !== "past" && (
          <span className="sub">
            {report.instrument?.name} · 行情截止 {report.data_cutoff} · 材料查询{" "}
            {dateTime(report.research_as_of_ms)}
          </span>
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
          <div className="spread wrap">
            <span className="sub">
              共 {integer(hist.data?.total)} 份 · 自最后主动打开起保留{" "}
              {hist.data?.cache_ttl_days ?? 7} 天，刷新列表不会续期。
            </span>
            <button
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
            <ErrorBox message={hist.error} retry={hist.reload} />
          ) : !hist.data && hist.loading ? (
            <Loading />
          ) : (
            <DataRows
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
              cells={(r) => [
                <button
                  type="button"
                  className="s-name"
                  onClick={() => m.onStock(r.instrument_id, r.data_cutoff)}
                >
                  <b>{r.instrument?.name || r.name || r.instrument_id}</b>
                  <small>{r.instrument_id}</small>
                </button>,
                r.data_cutoff,
                <span title={"保留至 " + dateTime(r.expires_at_ms)}>
                  {dateTime(r.created_at_ms)}
                </span>,
                researchTaskProgress(r).statusLabel,
                <div className="row">
                  <button
                    type="button"
                    className="link"
                    disabled={m.busy}
                    onClick={() => load(r)}
                  >
                    打开报告
                  </button>
                  <button
                    type="button"
                    className="link"
                    disabled={!r.job_id}
                    onClick={() => process(runId === r.job_id ? "" : r.job_id)}
                  >
                    {runId === r.job_id ? "收起过程" : "执行过程"}
                  </button>
                </div>,
              ]}
              empty={
                <div className="empty">
                  <h3>尚无研究记录</h3>
                  <p>新研究完成后会在这里保留报告和任务记录。</p>
                </div>
              }
            />
          )}
          {runId &&
            (progress.error ? (
              <ErrorBox message={progress.error} retry={progress.reload} />
            ) : progress.data ? (
              <ResearchTaskProgress task={progress.data} />
            ) : (
              <Loading />
            ))}
          <Fold title="保留与重新调研">
            <p>
              主动打开报告只延长留存，不会重新取数。重新调研需要确认后独立发起，既有材料保持原始查询时间。
            </p>
          </Fold>
        </>
      ) : report ? (
        <>
          {report.status === "partial" && (
            <Note warm>
              已留存 · 材料有缺口。请先核对来源覆盖和待核查问题。
            </Note>
          )}
          <ResearchDetails
            key={report.report_id}
            report={report}
            onMaterial={m.setMaterial}
            chapter={key}
            onChapter={view}
          />
          {key === "overview" && report.topics?.length > 0 && (
            <Fold title="留存的题材线索">
              <p>{report.topics.join("、")}</p>
            </Fold>
          )}
          {key === "evidence" && <Materials scope={s} />}
          {key === "technical" && (
            <div className="wrap">
              <button
                type="button"
                className="btn"
                onClick={() => m.onStock(id, current)}
              >
                另看最新行情 {current}
              </button>
              <small className="sub">当前图表不会替换报告里的冻结行情。</small>
            </div>
          )}
        </>
      ) : key === "technical" ? (
        <>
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
              <Note>
                独立行情预览。尚未打开冻结报告，结构失效观察与技术评估待核验。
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
        </>
      ) : (
        <>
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
        </>
      )}
    </Sheet>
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
        <Fold title="本次查询的来源缺口" meta={r.warnings.length + " 条"}>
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
