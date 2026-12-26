import "./AnswerSources.css";
import { useState } from "react";
import { ChevronRight, Table2, X } from "lucide-react";
import type { AIMessage } from "../ai/aiTypes";
import {
  nativeWebSources,
  archivedNewsSources,
  plainText,
  safeHttpUrl,
} from "../ai/aiState";
import AIReceipt from "../ai/AIReceipt";
import {
  benchmark,
  deltaY,
  factList,
  integer,
  records,
  signed,
  yi,
  type Series,
  type Measure,
  type Point,
} from "./answerEvidence";
import { ChartDialog, Chart, type ShowPoint } from "./AnswerChart";
import { Drawer } from "./DeskControls";
import { stageLabel } from "./navigation";

const sources = ["涨跌家数", "成交额对比", "指数涨跌幅"] as const;
const order = [0, 2, 1] as const;
function amounts(p: Point) {
  const c = p.frame?.comparison,
    t = p.frame?.turnover;
  return [
    ["全部有效样本", t ? yi(t.yuan) + " 亿元" : "—"],
    ["当日可比样本", c ? yi(c.today) + " 亿元" : "—"],
    ["前日同档可比样本", c ? yi(c.yesterday) + " 亿元" : "—"],
    ["较前日同档", c ? deltaY(c.delta) + " 亿元" : "—"],
  ];
}
function SourceValues({
  p,
  tab,
  date,
}: {
  p: Point;
  tab: Measure;
  date: string;
}) {
  const f = p.frame;
  if (!f)
    return (
      <p className="src-note">
        {p.label} {p.reason}，不能用其他档位代替。
      </p>
    );
  const b = f.breadth,
    c = f.comparison,
    t = f.turnover;
  const cells =
    tab === 2
      ? amounts(p)
      : tab === 0
        ? ["上涨", "下跌", "平盘", "有效样本"].map((v, i) => [
            v,
            b ? integer([b.up, b.down, b.flat, b.valid][i]) + " 家" : "—",
          ])
        : benchmark.map(([, label], i) => [
            label,
            f.indices[i] == null ? "—" : signed(f.indices[i]!) + "%",
          ]);
  return (
    <>
      <dl>
        {cells.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {tab === 0 ? (
        <p className="src-note">
          {b
            ? `上涨、下跌和平盘合计 ${integer(b.valid)} 家，仅包含本档有效报价。${b.down ? `其中 ${((b.down / b.valid) * 100).toFixed(1)}% 下跌。` : ""}`
            : "本档没有可核对的家数和分母。"}
        </p>
      ) : tab === 1 ? (
        <p className="src-note">
          按该档实际留存的指数报价展示涨跌幅。未留存的指数显示「—」，不从收盘价回填。
        </p>
      ) : (
        <p className="src-note">
          {c && t
            ? `${c.previousDate} 与 ${date} 同档可比较 ${integer(c.n)} 家。两天可比成交额相减得到 ${deltaY(c.delta)} 亿元。全样本合计包括 ${integer(t.valid)} 家。`
            : "两日同档可比样本不足或金额无法核对，不计算差额。"}
        </p>
      )}
      <p className="src-origin">
        盘中观察 · {f.time.slice(11, 19)} 采集完毕
        {f.partial ? " · 覆盖不全" : ""}
      </p>
    </>
  );
}

function Compare({
  series,
  initial,
  slot,
}: {
  series: Series;
  initial: Measure;
  slot?: string;
}) {
  const [tab, choose] = useState<Measure>(initial);
  const [at, go] = useState(slot ?? series.target);
  const [zoom, setZoom] = useState(false);
  const p = series.points.find((x) => x.slot === at) ?? series.points.at(-1)!;
  const f = p.frame;
  const counts = [
    f?.breadth ? integer(f.breadth.valid) + " 家" : "—",
    f?.comparison ? integer(f.comparison.n) + " 家可比" : "—",
    f?.indices.some((v) => v != null)
      ? f.indices.filter((x) => x != null).length + " 个指数"
      : "—",
  ];
  return (
    <>
      <p className="src-date">
        {series.date} · 截至 {stageLabel(series.target)}
      </p>
      <div className="src-cats">
        {order.map((x, i) => (
          <button
            key={x}
            type="button"
            aria-pressed={x === tab}
            onClick={() => choose(x)}
          >
            <b>{i + 1}</b>
            {sources[i]}
            <span>{counts[i]}</span>
            <ChevronRight size={14} />
          </button>
        ))}
      </div>
      <div className="src-label">
        <b>盘中快照</b>
        <span>
          本轮 {series.available} / {series.points.length} 档
        </span>
      </div>
      <div className="src-grid">
        {series.points.map((v) => (
          <button
            type="button"
            key={v.slot}
            className={v.frame ? "" : "absent"}
            title={v.reason || v.label}
            aria-label={v.label + " " + v.reason}
            aria-pressed={v.slot === p.slot}
            onClick={() => go(v.slot)}
          >
            {v.label}
          </button>
        ))}
      </div>
      <div className="src-label">
        <b>{sources[order.indexOf(tab)]}</b>
        <span>{p.label}</span>
      </div>
      <SourceValues p={p} tab={tab} date={series.date} />
      <button className="src-table" type="button" onClick={() => setZoom(true)}>
        <Table2 size={16} />
        查看分档数据
      </button>
      {zoom && (
        <ChartDialog
          series={series}
          tab={tab}
          slot={at}
          close={() => setZoom(false)}
          show={(v, s) => {
            choose(v);
            go(s);
          }}
        />
      )}
    </>
  );
}
export function AnswerSources({
  message,
  series,
  close,
  initial,
  slot,
  ids,
  overlay,
}: {
  message: AIMessage;
  series: Series | null;
  close: () => void;
  initial?: Measure;
  slot?: string;
  ids?: string[];
  overlay: boolean;
}) {
  const facts = factList(message).filter((r) => ids?.includes(r.id));
  const web = nativeWebSources(message),
    news = archivedNewsSources(message),
    ctx = message.source_context;
  const content = (
    <div className="studio-skin src-body" tabIndex={-1}>
      {facts.length > 0 && (
        <section className="source-matches">
          <h4>本轮引用</h4>
          {facts.map((r, i) => (
            <div key={i}>
              <strong>
                {r.id} · {plainText(r.label)}
              </strong>
              <p>{plainText(r.value)}</p>
              <small>
                {[r.date, r.stage]
                  .filter((x) => typeof x === "string" && x.trim())
                  .join(" · ")}
              </small>
            </div>
          ))}
          <small>编号只定位本轮资料，不能证明整段推断成立。</small>
        </section>
      )}
      {series && <Compare initial={initial ?? 0} slot={slot} series={series} />}
      {!!(web.length || news.length) && (
        <div className="src-links">
          <b>原文链接</b>
          {[...web, ...news].map((link, i) => {
            const url = safeHttpUrl(link.url);
            return url ? (
              <a key={i} href={url} target="_blank" rel="noreferrer noopener">
                {i < web.length ? "网页" : "站内归档"} · {plainText(link.title)}
              </a>
            ) : null;
          })}
        </div>
      )}
      {message.receipt ||
      ctx?.answer_review ||
      records(ctx?.tool_results).length ? (
        <div className="src-receipt">
          <h4>核对记录与费用</h4>
          <AIReceipt message={message} />
        </div>
      ) : (
        !web.length &&
        !news.length && (
          <p className="src-note">
            这轮回答没有可展开的查询回执。回答内的原始资料可在对应段落核对。
          </p>
        )
      )}
    </div>
  );
  return overlay ? (
    <Drawer
      title="资料来源"
      close={close}
      classes="studio-sources"
      actions={
        <button type="button" className="btn" onClick={close}>
          返回对话
        </button>
      }
    >
      {content}
    </Drawer>
  ) : (
    <aside className="source-pane" aria-label="资料来源">
      <div className="src-top">
        <b>资料来源</b>
        <button
          type="button"
          className="ia-icon"
          title="关闭资料来源"
          aria-label="关闭资料来源"
          onClick={close}
        >
          <X size={17} />
        </button>
      </div>
      {content}
    </aside>
  );
}

function labelChange(diff: number, up: string, down: string) {
  return diff === 0
    ? "持平"
    : (diff > 0 ? up : down) + " " + integer(Math.abs(diff)) + " 家";
}
export function RoundSummary({
  series,
  show,
}: {
  series: Series;
  show: ShowPoint;
}) {
  const { points } = series,
    last = points.at(-1)!,
    prev = points.at(-2);
  const f = last.frame!,
    b = f.breadth,
    c = f.comparison,
    old = prev?.frame?.breadth;
  const compare = old && b && old.valid === b.valid ? old : null;
  const cite = (tab: Measure) => (
    <button
      type="button"
      className="src-id"
      title={"核对" + sources[order.indexOf(tab)]}
      aria-label={"核对" + sources[order.indexOf(tab)]}
      onClick={() => show(tab, last.slot)}
    >
      {order.indexOf(tab) + 1}
    </button>
  );
  const headline =
    compare && b
      ? "上涨家数" +
        (b.up > compare.up ? "回升" : b.up === compare.up ? "持平" : "减少")
      : "截至 " + last.label + " 的盘中快照";
  const direction = c
    ? c.delta === 0
      ? "与前日同档持平"
      : c.delta < 0
        ? "低于前日同档"
        : "高于前日同档"
    : "";
  const indexNames = benchmark
    .map(([, name], i) =>
      f.indices[i] === null ? null : name + " " + signed(f.indices[i]!) + "%",
    )
    .filter(Boolean);
  return (
    <section className="round-summary" aria-label="本轮留存数据摘要">
      <h2>
        {headline}
        {compare && c && <span>，成交额{direction}</span>}
      </h2>
      {b && (
        <p>
          {compare ? (
            <>
              从 {prev!.label} 到 {last.label}，上涨家数
              <strong>{labelChange(b.up - compare.up, "增加", "减少")}</strong>
              ，下跌家数
              <strong>
                {labelChange(b.down - compare.down, "增加", "减少")}
              </strong>
              。
            </>
          ) : (
            <>
              上涨 <strong>{integer(b.up)} 家</strong>，下跌{" "}
              <strong>{integer(b.down)} 家</strong>。
            </>
          )}
          有效样本中有 {((b.down / b.valid) * 100).toFixed(1)}% 下跌。{cite(0)}
        </p>
      )}
      <Chart series={series} show={show} initial={b ? 0 : f.turnover ? 2 : 1} />
      {f.turnover && (
        <p>
          <b>成交额</b>累计 {yi(f.turnover.yuan)} 亿元。
          {c && (
            <>
              按可比样本计算，较前日同档
              <strong>
                {c.delta === 0
                  ? "持平"
                  : (c.delta < 0 ? "少 " : "多 ") +
                    yi(Math.abs(c.delta)) +
                    " 亿元"}
              </strong>
              。
            </>
          )}
          {cite(2)}
        </p>
      )}
      {!!indexNames.length && (
        <p>
          <b>指数</b>
          {indexNames.join("，")}。{cite(1)}
        </p>
      )}
    </section>
  );
}
