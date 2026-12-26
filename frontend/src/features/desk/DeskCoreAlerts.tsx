import { useContext, useEffect, useState } from "react";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { useApi, usePageActive, api } from "../../lib/api";
import { dateTime } from "../../lib/format";
import { makeFuzzyMatcher } from "../../lib/fuzzySearch";
import { createStockNavigation } from "../../components/stockNavigation";
import { ErrorBox, Loading } from "../../components/UI";
import {
  CORE_ALERTS_CHANGED,
  coreAlertCorrectionTarget,
  coreAlertDay,
  verifiedCoreAlertResponse,
  type CoreAlert,
} from "../core-observation/coreAlertPresentation";
import { lifecycleLabels } from "../core-observation/coreObservationPresentation";
import type { ResearchInput } from "../core-observation/coreObservationApi";
import {
  CoreAlertEvidence,
  openCoreAlert,
} from "../core-observation/CoreAlertFeed";
import { SignedReadingText } from "../core-observation/ManualReadingMarks";
import type { ManualWorkspace as Model } from "../core-observation/ManualCoreObservation";
import { DeskSessionContext } from "./DeskSession";
import { FindInput, DataRows, Fold, Head, Title, Note } from "./Prototype";
import { Pills } from "./DeskControls";

type Saved = CoreAlert & { candidate_id?: string | null };
type Revision = {
  revision: number;
  recorded_at_ms: number;
  candidate_id: string;
  knowledge_date: string;
  effective_date: string;
  research: ResearchInput;
};
const labels = {
  risk: "风险线索",
  watch: "观察线索",
  info: "名单与状态",
  data: "数据状态",
};
function badge(e: CoreAlert) {
  return (
    <span
      className={
        "tag " +
        (e.severity === "risk" ? "d" : e.severity === "watch" ? "amber" : "")
      }
    >
      {labels[e.severity]}
    </span>
  );
}

function Archive({ event, day }: { event: Saved; day: string }) {
  const id =
    typeof event.candidate_id === "string" &&
    /^core_[\da-z_-]+$/i.test(event.candidate_id)
      ? event.candidate_id
      : null;
  const read = useApi<{ candidate_id: string; items: Revision[] }>(
    id
      ? "/core-observation/pool/" +
          encodeURIComponent(id) +
          "/history?limit=500"
      : null,
  );
  if (!id) return <Note>原提醒未绑定研究档案，保留当时的证据。</Note>;
  if (read.error) return <ErrorBox message={read.error} retry={read.reload} />;
  if (read.loading && !read.data) return <Loading />;
  const revisions =
    read.data?.candidate_id === id
      ? read.data.items
          .filter(
            (r) =>
              r.candidate_id === id &&
              r.research &&
              coreAlertDay(r.effective_date) &&
              r.effective_date <= day &&
              coreAlertDay(r.knowledge_date) &&
              r.knowledge_date <= event.trade_date &&
              r.recorded_at_ms <= event.created_at_ms,
          )
          .sort((a, b) => b.revision - a.revision)
      : [];
  if (!revisions.length)
    return <Note>缺少提醒形成时已经可知的档案，保留原提醒。</Note>;
  return (
    <section className="card pad stack">
      <h2>观察档案 · {day}</h2>
      {revisions.map(
        ({ research: r, revision, recorded_at_ms, effective_date }, index) => (
          <Fold
            key={revision}
            expanded={!index}
            title={r.name + " · " + r.direction}
            meta={effective_date + " · 版本 " + revision}
          >
            <div className="ui-links">
              {r.batch} · {lifecycleLabels[r.lifecycle] || "原阶段待核验"} ·
              留档于 {dateTime(recorded_at_ms)}
            </div>
            <p>
              <SignedReadingText text={r.reason} />
            </p>
            {r.evidence
              ?.filter((e) => e.date <= day)
              .map((e, i) => (
                <p key={i}>
                  <b>
                    {e.date} · {e.title}
                  </b>{" "}
                  <SignedReadingText text={e.detail} />
                </p>
              ))}
            {r.falsification?.map((rule, i) => (
              <p className="sub" key={i}>
                证伪条件 · {rule}
              </p>
            ))}
          </Fold>
        ),
      )}
    </section>
  );
}

function AlertObject({ event: e, model: m }: { event: Saved; model: Model }) {
  const desk = useContext(DeskSessionContext);
  const basis = coreAlertDay(e.evidence.basis_date);
  const day =
    e.evidence.basis_date == null
      ? e.trade_date
      : basis && basis <= e.trade_date
        ? basis
        : "";
  const correction = coreAlertCorrectionTarget(e);
  const ticker = e.instrument_id;
  function openChart(date: string) {
    if (!ticker || !date || !desk || !m.dates.includes(date)) return;
    desk.onChart(
      ticker,
      date,
      createStockNavigation([{ instrument_id: ticker, name: e.name }], {
        source: "market",
        label: "历史原提醒 · " + date,
        scopeKey: e.event_id,
        asOf: date,
        maxChartDate: date,
        initialPriceBasis: "forward",
      }),
    );
  }
  return (
    <>
      <section className="card pad stack">
        <div className="spread wrap">
          <h2>{e.title}</h2>
          {badge(e)}
        </div>
        {correction && (
          <div className="stack">
            <Note warm>
              已更正 · {e.superseded_by?.title} · {e.superseded_by?.detail}
            </Note>
            <div className="elastic">
              <button
                type="button"
                className="link"
                onClick={() => openCoreAlert(correction)}
              >
                查看 {correction.trade_date} 更正记录
              </button>
            </div>
          </div>
        )}
        <div className="spread wrap">
          <span className="sub">
            {e.name} {ticker} · 留档 {dateTime(e.created_at_ms)} · 依据日{" "}
            {day || "待核验"}
          </span>
          {ticker && (
            <div className="elastic">
              <button
                type="button"
                className="btn gold"
                disabled={!day || !m.dates.includes(day) || !desk}
                onClick={() => openChart(day)}
              >
                依据日 K 线
              </button>
              {day !== e.trade_date && (
                <button
                  type="button"
                  className="btn"
                  disabled={!m.dates.includes(e.trade_date) || !desk}
                  onClick={() => openChart(e.trade_date)}
                >
                  原日 K 线
                </button>
              )}
            </div>
          )}
        </div>
        <p>
          <b>当时可知</b> <SignedReadingText text={e.detail} />
        </p>
        {e.watch_next.map((line, i) => (
          <p key={i} className="sub">
            接下来观察 · {line}
          </p>
        ))}
        <Fold
          title="详情与依据"
          expanded
          meta={
            e.evidence_strength === "batch_time_only"
              ? "仅批次时间"
              : "原始留档"
          }
        >
          {typeof e.evidence.notice === "string" && (
            <Note warm>{e.evidence.notice}</Note>
          )}
          <CoreAlertEvidence event={e} inline />
          {typeof e.evidence.capture_context === "string" && (
            <small className="sub">
              采样范围指纹 {e.evidence.capture_context}
            </small>
          )}
          <small className="sub">原提醒 {e.event_id}</small>
        </Fold>
      </section>
      {day && <Archive event={e} day={day} />}
    </>
  );
}

export default function CoreOriginals({ model: m }: { model: Model }) {
  const active = usePageActive(),
    { date, alertPage } = m;
  const [query, search] = useState(""),
    [scope, setScope] = useState("all"),
    [busy, saving] = useState(false),
    [error, report] = useState("");
  const id = alertPage?.event,
    ticker = alertPage?.symbol;
  const params = new URLSearchParams({ date, limit: id ? "1" : "200" });
  if (id) params.set("event_id", id);
  if (ticker) params.set("instrument_id", ticker);
  const read = useApi<unknown>("/core-observation/alerts?" + params);
  const result = verifiedCoreAlertResponse(read.data, date);
  const data =
    !read.error &&
    result?.items.every(
      (e) =>
        (!id || e.event_id === id) && (!ticker || e.instrument_id === ticker),
    )
      ? result
      : null;
  const match = makeFuzzyMatcher(query);
  const rows = (data?.items || []).filter(
    (e) =>
      id ||
      ((scope === "all" ||
        scope === e.severity ||
        (scope === "unread" && e.unread)) &&
        match(e.title, e.instrument_id || "", e.name, e.detail)),
  );
  const entry = id ? rows[0] : null;
  const unread = rows.filter((e) => e.unread).map((e) => e.event_id);
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState === "visible") read.reload();
    };
    const timer = window.setInterval(refresh, 30000);
    window.addEventListener(CORE_ALERTS_CHANGED, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener(CORE_ALERTS_CHANGED, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [active, read.reload]);
  async function mark(ids: string[]) {
    if (!ids.length || busy) return;
    saving(true);
    report("");
    try {
      await api("/core-observation/alerts/read", {
        method: "POST",
        body: JSON.stringify({ event_ids: ids }),
      });
      window.dispatchEvent(new Event(CORE_ALERTS_CHANGED));
    } catch (e) {
      report(e instanceof Error ? e.message : "保存失败，请重新读取。");
    } finally {
      saving(false);
    }
  }
  const fromList = m.location.previous.kind === "alerts";
  return (
    <>
      <Title
        title="历史原提醒"
        sub={date + " · 按原日留存的对象与研究依据查看"}
      >
        <div className="elastic">
          {id && (
            <button
              className="btn"
              type="button"
              onClick={() =>
                fromList
                  ? m.back({ kind: "alerts" })
                  : m.go({ kind: "alerts" }, undefined, true)
              }
            >
              返回提醒列表
            </button>
          )}
          <button
            className="btn"
            type="button"
            onClick={() =>
              fromList
                ? m.go({ kind: "work" }, undefined, true)
                : m.back({ kind: "work" })
            }
          >
            <ArrowLeft size={14} />
            回到观察名单
          </button>
        </div>
      </Title>
      <div className="stack">
        <div className="spread wrap">
          <h2 tabIndex={-1} data-core-reading-heading>
            {entry
              ? entry.name || "原提醒"
              : data
                ? data.total + " 条 · " + data.unread_count + " 条未读"
                : "核验提醒"}
          </h2>
          <div className="elastic">
            <button type="button" className="btn" onClick={read.reload}>
              <RefreshCw size={14} />
              重新读取
            </button>
            {!!unread.length && (
              <button
                type="button"
                className="btn solid"
                disabled={busy}
                onClick={() => void mark(unread)}
              >
                {id ? "标为已读" : "筛选结果标为已读 " + unread.length}
              </button>
            )}
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
        {read.error ? (
          <ErrorBox message={read.error} retry={read.reload} />
        ) : !data && read.loading ? (
          <Loading />
        ) : !data ? (
          <Note warm>该日提醒与标的未能核验，请重新读取。</Note>
        ) : entry ? (
          <AlertObject key={entry.event_id} event={entry} model={m} />
        ) : id ? (
          <Note>没有可核验的原提醒。</Note>
        ) : (
          <>
            <Pills
              label="提醒类别"
              items={[
                ["all", "全部"],
                ["unread", "未读"],
                ["watch", "观察线索"],
                ["risk", "风险线索"],
                ["info", "名单与状态"],
                ["data", "数据状态"],
              ]}
              value={scope}
              change={setScope}
            />
            <section className="card">
              <Head
                title="留档记录"
                side={<span className="tag">{rows.length} 条</span>}
              >
                <FindInput
                  label="检索原提醒"
                  value={query}
                  change={search}
                  placeholder="股票、代码、提醒内容"
                />
              </Head>
              <DataRows
                key={scope + query}
                caption="历史原提醒"
                sortBy={[
                  (e) => e.name || "全局",
                  (e) => e.created_at_ms,
                  (e) => labels[e.severity],
                  (e) => e.title,
                  (e) =>
                    e.superseded_by ? "已更正" : e.unread ? "未读" : "已读",
                  null,
                ]}
                heads={["股票", "留存时间", "分类", "原提醒", "状态", "详情"]}
                rows={rows}
                rowKey={(e) => e.event_id}
                cells={(e) => [
                  e.name || "全局",
                  dateTime(e.created_at_ms),
                  badge(e),
                  <span className="ui-core-message">{e.title}</span>,
                  e.superseded_by ? (
                    "已更正"
                  ) : e.unread ? (
                    <button
                      type="button"
                      className="link"
                      disabled={busy}
                      onClick={() => void mark([e.event_id])}
                    >
                      标为已读
                    </button>
                  ) : (
                    "已读"
                  ),
                  <button
                    id={"core-event-" + e.event_id}
                    type="button"
                    className="link"
                    onClick={() =>
                      m.go(
                        {
                          kind: "alerts",
                          symbol: e.instrument_id || undefined,
                          event: e.event_id,
                        },
                        "core-event-" + e.event_id,
                      )
                    }
                  >
                    打开原提醒
                  </button>,
                ]}
                empty="该范围没有留存的提醒。"
              />
              {data.total > data.items.length && (
                <div className="footnote">
                  按最近 {data.items.length} 条展示与筛选，共 {data.total} 条。
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </>
  );
}
