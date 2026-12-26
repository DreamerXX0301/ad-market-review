/** Only describe the chosen frame. No evidence text is silently appended to a request. */
import { ArrowUpRight } from "lucide-react";
import { useApi, type Row } from "../../lib/api";
import { amount, num } from "../../lib/format";
import { ErrorBox } from "../../components/UI";
import type { AILaunchContext } from "../ai/aiNavigation";
import { BriefText } from "../market/IntradayBriefCard";
import { Change, Note } from "./Prototype";
import { questionSource, questionTitle } from "./aiQuestions";
import { studyPlot } from "./researchData";
import { boundSummary } from "./deskData";

export function evidencePath(c: AILaunchContext) {
  const day = c.asOf;
  if (!day || c.newsContext) return null;
  if (c.kind === "stock" || c.indexId)
    return c.instrumentId || c.indexId
      ? "/market/desk/instrument-chart?" +
          new URLSearchParams({
            instrument_id: (c.instrumentId || c.indexId)!,
            date: day,
            period: c.indexPeriod || c.origin?.period || "D",
          })
      : null;
  if (c.marketStage === "auction") return "/market/auction?date=" + day;
  if (c.marketStage === "noon")
    return "/market/noon?date=" + day + "&view=overview";
  if (c.marketStage && c.marketStage !== "close")
    return "/market/intraday?date=" + day + "&view=timeline";
  return "/market/desk/summary?date=" + day;
}

export function aiFacts(c: AILaunchContext, d: Row | null): React.ReactNode[] {
  const day = c.asOf,
    s = d?.snapshot,
    slot = c.marketStage;
  if (!d || !day || d.date !== day || c.newsContext) return [];
  if (c.kind === "stock" || c.indexId) {
    const chart = studyPlot(
      d as Parameters<typeof studyPlot>[0],
      c.instrumentId || c.indexId || "",
      day,
      c.indexPeriod || c.origin?.period || "D",
    );
    const quote = chart?.quote;
    return quote
      ? [
          <>
            {chart?.name} · {c.instrumentId || c.indexId}　收盘{" "}
            {num(quote.close)} {c.indexId ? "点" : "元"}
            {Number.isFinite(quote.amount) &&
              "　成交额 " + amount(quote.amount)}
          </>,
        ]
      : [];
  }
  if (slot === "auction" || slot === "noon") {
    if (!s?.snapshot_id || s.date !== day || s.payload?.date !== day) return [];
    if (slot === "auction")
      return Array.isArray(s.payload.analysis)
        ? s.payload.analysis
            .slice(0, 2)
            .filter((v: unknown) => typeof v === "string")
            .map((v: string) => <BriefText text={v} />)
        : [];
  }
  const frame =
    slot && slot !== "close" && slot !== "noon" && Array.isArray(d.snapshots)
      ? d.snapshots.filter(
          (v: Row) => v?.date === day && v.slot === slot && v.id,
        )
      : [];
  const view =
    slot === "noon"
      ? s.payload.summary
      : !slot || slot === "close"
        ? boundSummary(d, day)
        : frame.length === 1
          ? frame[0].market_pulse
          : null;
  const b = view?.breadth;
  const facts = [];
  const entries: Row[] = Array.isArray(view?.indices) ? view.indices : [];
  for (const v of entries.slice(0, 2)) {
    if (v.name && Number.isFinite(v.change_pct) && (!v.date || v.date === day))
      facts.push(
        <>
          {v.name} <Change value={v.change_pct} />
        </>,
      );
  }
  if (
    b &&
    [b.up, b.down, b.flat].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    b.up + b.down + b.flat === (b.valid ?? b.total - b.unknown)
  ) {
    facts.push(
      <>
        样本上涨 <b className="up">{b.up}</b> 只、下跌{" "}
        <b className="dn">{b.down}</b> 只、平盘 {b.flat} 只
      </>,
    );
  }
  return facts;
}

export function EvidenceLink({ context: c }: { context: AILaunchContext }) {
  return c.asOf || c.instrumentId || c.reportId ? (
    <a className="btn small" href={questionSource(c)}>
      <ArrowUpRight size={14} />
      返回原位置
    </a>
  ) : (
    <a className="link" href="#market">
      从复盘台带入资料 <ArrowUpRight size={14} />
    </a>
  );
}
export function QuestionEvidence({ context: c }: { context: AILaunchContext }) {
  const path = evidencePath(c);
  const read = useApi<Row>(path);
  if (!c.asOf && !c.instrumentId && !c.reportId)
    return (
      <Note>
        可以直接起草问题，也可以在复盘台或个股研究里选择「准备问题」，带上日期与当时证据。
      </Note>
    );
  const facts = aiFacts(c, read.data);
  return (
    <div className="evidence">
      <div className="spread">
        <b>
          {c.asOf || "未指定日期"} · {questionTitle(c)}
        </b>
        <span className="tag amber">引用范围</span>
      </div>
      {c.newsContext && (
        <p className="sub">
          {c.newsContext.kind === "day"
            ? "使用该观察日的消息档案。"
            : "按 " +
              c.newsContext.source +
              " 已留存的条目定位，原文以对应存档为准。"}
        </p>
      )}
      {c.reportId && <p className="sub">引用指定研究报告的留存版本。</p>}
      {read.error ? (
        <ErrorBox message={read.error} retry={read.reload} />
      ) : path && read.loading && !read.data ? (
        <span className="sub">正在核对留存资料…</span>
      ) : facts.length ? (
        facts.map((v, i) => (
          <div className="row" key={i}>
            <span className="dot" />
            <span>{v}</span>
          </div>
        ))
      ) : path ? (
        <p className="sub">缺少可核验的同日资料，未引用其他时点的数据。</p>
      ) : null}
      {c.marketStage && (
        <p className="sub">
          上方读数只供你核对。查询绑定所选时点，后续时段不会带入。要换时点，请返回原位置重新发起。
        </p>
      )}
    </div>
  );
}
