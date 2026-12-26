import { ChevronDown, History } from "lucide-react";
import { useState } from "react";
import type { Row } from "../../lib/api";
import { amount, integer, num, percent, tone } from "../../lib/format";
import { Collect, LocalSource, State, type Read } from "./LocalSource";
import { stamp, ratio } from "./review";

type Props = { date: string; select?: (symbol: string, rows: Row[]) => void };
export function HistoryRows({ read, date, select }: Props & { read: Read }) {
  const [term, setTerm] = useState("");
  const [kind, filter] = useState("");
  const [count, more] = useState(10);
  const section = read.data?.sections?.auction;
  const items: Row[] = section?.items || [];
  const labels = [...new Set(items.map((r) => r.label || r.type))];
  const visible = items.filter(
    (row) =>
      (!kind || (row.label || row.type) === kind) &&
      (!term.trim() ||
        [row.symbol, row.name, row.label]
          .join(" ")
          .toLowerCase()
          .includes(term.trim().toLowerCase())),
  );
  const group = [...new Set(visible.map((row) => row.symbol))].map(
    (instrument_id) => ({ instrument_id }),
  );
  return (
    <details className="local-source bid-history">
      <summary className="source-head">
        <strong>
          <History size={16} />
          历史竞价信号
        </strong>
        {section ? (
          <span className="bid-count">
            已存 {integer(items.length)} / 来源 {integer(section.total)}
          </span>
        ) : (
          <span className="source-meta">{date} · 本机暂缺</span>
        )}
        <span className="source-meta">盘后补查 · 不计入盘前快照</span>
        <ChevronDown size={15} aria-hidden="true" />
      </summary>
      <div className="bid-body">
        <div className="source-head">
          <span className="source-meta">
            {date} · 同花顺
            {section && " · " + stamp(section.fetched_at_ms) + " 采集"}
          </span>
          {(!section || section.page === 1) && (
            <Collect
              read={read}
              action="auction"
              title="核对来源可选日期并查询所选日的历史竞价首屏，使用同花顺额度"
            >
              {section ? "重查首屏" : "查当日信号"}
            </Collect>
          )}
        </div>
        <State read={read} parts={["auction"]} />
        {section?.warning && <p className="source-note">{section.warning}</p>}
        {items.length > 0 && (
          <>
            <div className="bid-filter">
              <input
                aria-label="筛选已存竞价信号"
                placeholder="筛选名称或代码"
                value={term}
                onChange={(event) => {
                  setTerm(event.target.value);
                  more(10);
                }}
              />
              <select
                aria-label="信号类型"
                value={kind}
                onChange={(event) => {
                  filter(event.target.value);
                  more(10);
                }}
              >
                <option value="">全部信号</option>
                {labels.map((label) => (
                  <option key={label}>{label}</option>
                ))}
              </select>
              <span>匹配 {integer(visible.length)} 条</span>
            </div>
            <div className="bid-list">
              <div className="bid-row bid-columns" aria-hidden="true">
                {["时间", "股票", "信号", "匹配价", "竞价涨幅", "竞价金额"].map(
                  (text) => (
                    <span key={text}>{text}</span>
                  ),
                )}
              </div>
              {visible.slice(0, count).map((row) => (
                <div key={row.id} className="bid-row">
                  <time>{stamp(row.time).slice(11)}</time>
                  <button
                    className="bid-name"
                    type="button"
                    disabled={!select}
                    onClick={() => select?.(row.symbol, group)}
                  >
                    {row.name || row.symbol}
                    <small>{row.symbol}</small>
                  </button>
                  <b data-kind={row.label}>{row.label || row.type}</b>
                  <span data-key="匹配价">{num(row.price)}</span>
                  <span data-key="竞价涨幅" className={tone(row.change)}>
                    {percent(ratio(row.change))}
                  </span>
                  <span data-key="竞价金额" title={num(row.amount) + " 元"}>
                    {amount(row.amount)}
                  </span>
                </div>
              ))}
            </div>
            <div className="source-tail">
              {visible.length > count && (
                <button
                  type="button"
                  className="source-action"
                  onClick={() => more(count + 20)}
                >
                  展开更多已存记录
                </button>
              )}
              {section?.more && (
                <Collect read={read} action="auction_more">
                  继续采集下一页
                </Collect>
              )}
            </div>
          </>
        )}
        {section && !items.length && (
          <p className="source-note">来源未返回当日历史信号。</p>
        )}
      </div>
    </details>
  );
}

export default function AuctionHistory({ date, select }: Props) {
  return (
    <LocalSource scope="day" date={date} section="auction">
      {(read) => <HistoryRows read={read} date={date} select={select} />}
    </LocalSource>
  );
}
