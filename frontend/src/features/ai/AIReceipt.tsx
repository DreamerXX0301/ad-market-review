import { dateTime } from "../../lib/format";
import { aiMarketStage } from "./aiNavigation";
import {
  nativeWebSources,
  rejectedCitations,
  skippedSearch,
  readLabel,
  readState,
  requestPhase,
  answerReview,
  reviewWarning,
  plainText,
} from "./aiState";
import type { AIItem, AIMessage } from "./aiTypes";

function day(value: unknown) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value))
    return "";
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.valueOf()) &&
    date.toISOString().slice(0, 10) === value
    ? value
    : "";
}
export function observationCutoff(raw: unknown, through: string) {
  if (typeof raw !== "string") return "";
  // Only abbreviate an explicitly Beijing-stamped instant on its own day.
  const parts =
    /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d(?:\.\d+)?)\+08:00$/.exec(
      raw,
    );
  if (!parts || !day(parts[1])) return plainText(raw, "");
  const clock = parts.slice(2).join(":");
  return (parts[1] === through ? "" : parts[1] + " ") + clock + "（北京时间）";
}

export function proofLink(tool: AIItem, anchor: AIItem) {
  const date = day(tool.date);
  if (!date || !["available", "partial"].includes(tool.state)) return;
  const p = new URLSearchParams({ date });
  const name = tool.tool_name;
  if (name === "read_news_events") {
    const news = anchor.news_context;
    if (
      anchor.as_of === date &&
      (news?.kind === "news" || news?.kind === "event") &&
      typeof news.source === "string" &&
      news.source &&
      typeof news.id === "string" &&
      news.id
    ) {
      p.set("ai_news", news.kind);
      p.set("ai_source", news.source);
      p.set("ai_item", news.id);
      if (news.kind === "event") p.set("ai_days", String(news.days));
    }
    return "#news-events?" + p;
  }
  if (
    [
      "read_stock_quote",
      "read_stock_trend",
      "read_stock_research",
      "read_index_trend",
    ].includes(name)
  ) {
    const id =
      tool.summary?.instrument_id ||
      tool.summary?.instrument?.instrument_id ||
      tool.evidence?.[0]?.data?.instrument_id;
    if (typeof id !== "string" || !/^\d{6}\.(SH|SZ|BJ)$/.test(id)) return;
    const params = new URLSearchParams({ instrument_id: id, as_of: date });
    if (name === "read_index_trend") params.set("index", "1");
    const period = tool.summary?.period ?? tool.proof?.period;
    if (["D", "W", "M"].includes(period)) params.set("period", period);
    if (
      name === "read_stock_research" &&
      anchor.instrument_id === id &&
      anchor.as_of === date &&
      /^[\w-]{1,200}$/.test(anchor.report_id || "")
    )
      params.set("report_id", anchor.report_id);
    return "#research?" + params;
  }
  if (name === "read_intraday_data") {
    // Even a single request for "all" can contain gaps. Link to the last
    // retained frame, never to a later slot inferred from the entry page.
    const slots = (Array.isArray(tool.evidence) ? tool.evidence : [])
      .flatMap((e: AIItem) => {
        const id = /^intraday:(\d{4})$/.exec(e.kind ?? e.evidence_id ?? "");
        const slot = id && aiMarketStage(id[1]);
        return slot && (!e.dates?.trade_date || e.dates.trade_date === date)
          ? [slot]
          : [];
      })
      .sort();
    const requested = tool.proof?.slot;
    const slot =
      requested && requested !== "all"
        ? slots.includes(requested)
          ? requested
          : undefined
        : slots.at(-1);
    if (!slot) return;
    p.set("slot", slot);
    return "#intraday?" + p;
  }
  if (name === "read_market_data" || name === "read_market_detail") {
    const section =
      tool.proof?.section || tool.summary?.section || tool.section;
    if (
      [
        "indices",
        "sectors",
        "emotion",
        "gainers",
        "abnormal",
        "auction",
        "noon",
      ].includes(section)
    )
      return "#" + section + "?" + p;
    if (["gainers_topic", "gainers_related"].includes(section))
      return "#gainers?" + p;
    if (section === "dragon_tiger") return "#dragon-tiger?" + p;
    if (section === "broken_boards") return "#ladder?" + p;
    if (section === "mainline") return "#market?" + p + "&panel=focus";
    if (["overview", "fund_flow", "close", "availability"].includes(section))
      return "#market?" + p;
    return;
  }
  if (name === "read_node_replay") return "#ladder?" + p + "&view=nodes";
  if (name === "read_limit_up_data") return "#ladder?" + p;
  if (name === "read_market_overview" || name === "check_data_availability")
    return "#market?" + p;
}

function SourceRow({ item, anchor }: { item: AIItem; anchor: AIItem }) {
  const evidence: AIItem[] = Array.isArray(item.evidence) ? item.evidence : [];
  const reasons: string[] = (item.gaps || [])
    .map((g: AIItem) => plainText(g?.reason || g?.message, ""))
    .filter(Boolean);
  const summary = plainText(item.summary, "");
  const link = proofLink(item, anchor);
  return (
    <li>
      <div className="ai-receipt-row">
        <b>{readLabel(item.tool_name)}</b>
        <span>
          {skippedSearch(item)
            ? "本轮未检索"
            : `${day(item.date) || "日期待核"} · ${readState(item)}`}
        </span>
        {link && (
          <a className="link" href={link}>
            查看证据日
          </a>
        )}
      </div>
      {summary && <p>{summary}</p>}
      {evidence.length > 0 && (
        <details>
          <summary>{evidence.length} 条依据</summary>
          <ul>
            {evidence.map((entry, i) => (
              <li key={i}>
                {[
                  plainText(entry.title, ""),
                  plainText(entry.evidence_id, ""),
                  plainText(entry.source, ""),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </li>
            ))}
          </ul>
        </details>
      )}
      {[...new Set(reasons)].map((reason, i) => (
        <p className="ai-source-gap" key={i}>
          {reason}
        </p>
      ))}
    </li>
  );
}

function FactList({
  rows,
  highlight,
}: {
  rows: AIItem[];
  highlight: Set<string>;
}) {
  return (
    <ol className="ai-checked-facts">
      {rows.map((f) => (
        <li key={f.id} className={highlight.has(f.id) ? "is-highlighted" : ""}>
          <span>{f.id}</span>
          <div>
            <b>
              {plainText(f.label)}　{plainText(f.value)}
            </b>
            <small>
              {[
                day(f.date),
                plainText(f.stage, ""),
                readLabel(f.tool),
                plainText(f.evidence_id, ""),
              ]
                .filter(Boolean)
                .join(" · ")}
            </small>
            {f.kind === "amount" && f.raw != null && (
              <small>原值 {plainText(f.raw)} 元 ÷ 100,000,000</small>
            )}
            {f.coverage &&
              !["available", "complete", "verified"].includes(f.coverage) && (
                <small>覆盖有限，请核对样本范围</small>
              )}
          </div>
        </li>
      ))}
    </ol>
  );
}

function Billing({ receipt, cost }: { receipt: AIItem; cost?: AIItem }) {
  const requests: AIItem[] = receipt.requests || [];
  const summary =
    cost?.state === "not_sent" && receipt.sent_count === 0
      ? "未发送到模型"
      : cost?.state === "estimated" && cost.amount != null
        ? "估算 " + cost.amount + " USD"
        : "费用待核" +
          (receipt.pending_count ? ` · ${receipt.pending_count} 笔待核` : "");
  if (!requests.length) return <span>{summary}</span>;
  return (
    <details className="ai-billing">
      <summary>
        已发 {requests.length} 次 · {summary}
      </summary>
      <ol>
        {requests.map((r, i) => (
          <li key={i}>
            <div className="ai-receipt-row">
              <b>
                第 {r.ordinal} 笔 · {requestPhase(r.stage)}
              </b>
              <span>
                {r.estimated_usd != null
                  ? `估算 ${r.estimated_usd} USD`
                  : r.usage?.input_tokens != null &&
                      r.usage?.output_tokens != null
                    ? "金额待核"
                    : "用量或金额待核"}
              </span>
            </div>
            <small>
              {r.sent_at_ms ? dateTime(r.sent_at_ms) + " 发出" : ""}
              {r.finished_at_ms
                ? " · " + dateTime(r.finished_at_ms) + " 结束"
                : ""}
            </small>
            <small>
              {r.usage?.input_tokens != null && r.usage?.output_tokens != null
                ? `输入 ${r.usage.input_tokens} · 输出 ${r.usage.output_tokens} tokens`
                : "缺少完整用量"}
              {r.usage?.cached_tokens != null &&
                ` · 缓存命中 ${r.usage.cached_tokens}`}
              {r.reserved_usd != null && ` · 预留 ${r.reserved_usd} USD`}
            </small>
          </li>
        ))}
      </ol>
      <p>
        按模型返回用量与请求时单价估算。预留用于预算控制，实扣尚未与供应商账单核对。
      </p>
    </details>
  );
}

export default function AIReceipt({ message: m }: { message: AIMessage }) {
  const receipt = m.receipt;
  const source = m.source_context || {},
    review = answerReview(m),
    request = source.materials || {};
  const anchor = source.page_anchor || {},
    clock = source.request_time || {};
  const tools: AIItem[] = source.tool_results || [],
    rows: AIItem[] = review.facts || [],
    issues: AIItem[] = review.issues || [];
  const checks: AIItem[] = source.input_checks || [];
  const selected = new Set<string>(issues.flatMap((r) => r.fact_ids || []));
  const important = rows.filter((r) => selected.has(r.id));
  const rest = rows.filter((r) => !selected.has(r.id));
  const warning = reviewWarning(m);
  const stats = receipt?.materials;
  const webpages = nativeWebSources(m).length;
  const rejected = rejectedCitations(m);
  const skipped = tools.filter(skippedSearch).length;
  const complete = m.state === "completed" && !m.partial;
  const skippedLocal = stats && Math.max(0, stats.not_read - skipped);
  const noLocalQuery = stats?.queried === 0 && !stats?.reused && !skippedLocal;
  const forecast = receipt?.forecast;
  const hasCuts = checks.some((c) => c.omitted_rows || c.omitted_texts);
  const stage = aiMarketStage(anchor.market_stage);
  const entryDay = day(anchor.as_of),
    through = day(anchor.observation?.through);
  const cutoff = observationCutoff(
    anchor.observation?.cutoff_at,
    through || entryDay,
  );
  const queryDay = day(clock.request_date_bj);
  const evidenceDays = [
    ...new Set(
      tools
        .filter(
          (t) =>
            ["available", "partial"].includes(t.state) && t.evidence?.length,
        )
        .map((t) => day(t.date))
        .filter(Boolean),
    ),
  ].sort();
  const reviewLabel =
    review.state === "conflict"
      ? "数据冲突"
      : review.state === "review"
        ? "有待核内容"
        : review.state === "limited" ||
            stats?.with_gaps ||
            stats?.not_read ||
            hasCuts
          ? "资料有缺口"
          : review.state === "linked"
            ? "有可追溯依据"
            : rows.length
              ? "数字待核对"
              : "未核验全部结论";
  return (
    <div className="ai-round-receipt">
      {review.rechecked && (
        <details className="ai-original-check">
          <summary>
            {review.quoteCheck ? "仅补核个股行情引用" : "已按原档复核"} ·
            查看初次提示
          </summary>
          <p>
            {review.quoteCheck
              ? "原核对表没有为这只股票生成编号。现按本轮保存的单日报价，逐项核对表格中的数值和单位。未补取走势或公司资料，其他分析仍需核实。"
              : "按本轮保存的资料重新核对后，以下提示已解除。"}
            原回答和费用不变，未重新发送问题。
          </p>
          {source.answer_review.issues.map((issue: AIItem, i: number) => (
            <p key={i}>
              {plainText(issue.message)} {issue.fact_ids?.join("、")}
            </p>
          ))}
          <p>
            复核只影响显示，不会把原先排除的回答加入后续提问，也不会补登记预测。模型的判断仍需自行核实。
          </p>
        </details>
      )}
      {warning && (complete || rejected || issues.length > 0) && (
        <div className="ai-verify-warning" role="status">
          <strong>{warning}</strong>
          {issues.map((issue, i) => (
            <p key={i}>
              {plainText(issue.message)} {issue.fact_ids?.join("、")}
            </p>
          ))}
        </div>
      )}
      <div className="ai-receipt-row">
        <b>
          {m.role === "user"
            ? "没有生成回答"
            : complete
              ? "回答已保存"
              : m.state === "cancelled"
                ? "回答已停止"
                : "回答未完成"}
        </b>
        {m.role === "assistant" && complete && <span>{reviewLabel}</span>}
        {receipt && <Billing receipt={receipt} cost={m.cost} />}
      </div>
      {(entryDay || through || stage || cutoff || evidenceDays.length > 0) && (
        <p className="ai-evidence-dates">
          {[
            entryDay && "入口观察日 " + entryDay,
            through && through !== entryDay && "本轮查至 " + through,
            stage &&
              "目标档 " +
                ((
                  { auction: "竞价", noon: "午评", close: "收盘" } as Record<
                    string,
                    string
                  >
                )[stage] || stage.slice(0, 2) + ":" + stage.slice(2)),
            cutoff && "实际截止 " + cutoff,
            evidenceDays.length > 0 && "证据日 " + evidenceDays.join("、"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {receipt?.failed_stage && (
        <div className="ai-stage-note">
          中断于{requestPhase(receipt.failed_stage)}。{receipt.hint}
          {receipt.failed_stage === "validation" &&
            stats?.queried === 0 &&
            "本轮尚未执行本地查询。"}
        </div>
      )}
      {forecast &&
        (anchor.market_scope === "full_review" ||
          !["unknown", "not_requested"].includes(forecast.state)) && (
          <p className="ai-forecast-receipt">
            预测 · {forecast.message}
            {forecast.state === "registered" && day(anchor.as_of) && (
              <a
                className="link"
                href={`#market?date=${anchor.as_of}&panel=forecast`}
              >
                判断复核
              </a>
            )}
          </p>
        )}
      {!!important.length && <FactList rows={important} highlight={selected} />}
      {!!rest.length && (
        <details className="ai-facts">
          <summary>核对本地数字 · {rest.length} 项</summary>
          <p>按资料编号对照。程序只校验部分可比口径，不代表全部推理已核实。</p>
          <FactList
            rows={rest}
            highlight={new Set(review.referenced_ids || [])}
          />
        </details>
      )}
      {(tools.length > 0 ||
        checks.length > 0 ||
        stats ||
        webpages > 0 ||
        rejected) && (
        <details className="ai-receipt-sources">
          <summary>
            本轮资料
            {stats &&
              (noLocalQuery
                ? " · 未查站内资料"
                : ` · 站内${Number.isSafeInteger(stats.queried) ? "查询 " + stats.queried + " · " : ""}已读 ${stats.read} · 未读 ${skippedLocal} · 有缺口 ${stats.with_gaps}`)}
            {webpages
              ? ` · 网页来源 ${webpages} 条`
              : rejected
                ? " · 网页引用未通过核验"
                : skipped
                  ? " · 未检索网页"
                  : ""}
            {stats?.reused ? ` · 复用 ${stats.reused}` : ""}
            {hasCuts ? " · 样本已精简" : ""}
          </summary>
          {queryDay && <p>发起查询日 {queryDay}（北京时间）</p>}
          {request.included_messages != null && (
            <p>
              带入 {request.included_messages} 条历史文字
              {request.excerpted ? "（有节选）" : ""} · 新文件{" "}
              {request.new_file_count} · 旧文件 {request.historical_file_count}
              {request.history_excluded_by_date ? " · 已排除较晚记录" : ""}
              {request.local_sources_only ? " · 只查站内" : ""}
            </p>
          )}
          {stats?.with_gaps > 0 && (
            <p>
              查询可能只取到部分资料，也可能没有可用证据。已读与有缺口可重叠，未读和复用不计入查询次数。
            </p>
          )}
          {!!tools.length && (
            <ol>
              {tools.map((tool, i) => (
                <SourceRow key={i} item={tool} anchor={anchor} />
              ))}
            </ol>
          )}
          {!!checks.length && (
            <details>
              <summary>输入大小与裁剪记录</summary>
              <ol>
                {checks.map((r, i) => (
                  <li key={i}>
                    {requestPhase(r.stage)} · {r.input_bytes} / {r.limit_bytes}{" "}
                    字节{r.fits === false ? " · 超限，未发出该笔" : ""}
                    {r.original_bytes > r.input_bytes &&
                      ` · 原始 ${r.original_bytes} 字节`}
                    {r.omitted_rows > 0 && ` · 省略 ${r.omitted_rows} 行样本`}
                    {r.omitted_texts > 0 &&
                      ` · 省略 ${r.omitted_texts} 段长文本`}
                    {r.closed_reads ? " · 已停止追加读取" : ""}
                  </li>
                ))}
              </ol>
            </details>
          )}
        </details>
      )}
    </div>
  );
}
