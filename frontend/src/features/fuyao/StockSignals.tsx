import {
  Activity,
  ChevronDown,
  ExternalLink,
  Landmark,
  TrendingUp,
} from "lucide-react";
import type { Row } from "../../lib/api";
import { amount, integer, num, percent, tone } from "../../lib/format";
import { LocalSource, Collect, State, type Read } from "./LocalSource";
import { clock, stamp, movement, ratio, stockSignals } from "./review";

type Target = { date: string; symbol: string };
function Narrative({ row, day }: { row: Row; day: string }) {
  const keywords = (row.keywords || []).filter(Boolean);
  const lines: string[] = (row.summary || "").split(/\n+/).filter(Boolean);
  const during = row.time && stamp(row.time).slice(0, 10) === day;
  return (
    <details className="move-line" data-direction={movement(row.label)}>
      <summary>
        <time title={"异动发生 " + stamp(row.time)}>
          {clock(row.time, day)}
        </time>
        <b>
          {during &&
            stamp(row.time).slice(11, 16) === "09:25" &&
            !row.label?.startsWith("竞价") &&
            "竞价"}
          {row.label || "异动解读"}
        </b>
        <span>
          {keywords.length ? keywords.join(" · ") : lines[0] || "查看来源说明"}
        </span>
        <ChevronDown size={14} aria-hidden="true" />
      </summary>
      <div className="move-detail">
        <div className="source-meta">
          <span>首次发布 {stamp(row.published)}</span>
          {row.time && <span>发生 {clock(row.time, day)}</span>}
          {row.updated && <span>标签更新 {stamp(row.updated)}</span>}
        </div>
        {lines.map((line, index) => (
          <p
            key={index}
            className={line.includes("免责声明") ? "source-disclaimer" : ""}
          >
            {line}
          </p>
        ))}
        {row.url && (
          <a href={row.url} target="_blank" rel="noreferrer">
            来源解读 <ExternalLink size={12} />
          </a>
        )}
      </div>
    </details>
  );
}

export function Signals({
  read,
  date,
  symbol,
  quiet = false,
}: { read: Read; quiet?: boolean } & Target) {
  const data = read.data;
  const info = data && stockSignals(data, symbol, date);
  if (!info) return null;
  const { rank, anomalies, prior, auction, warning, captured } = info;
  const present = !!(
    anomalies.length ||
    prior.length ||
    rank ||
    auction.length
  );
  if (!present && quiet && !read.busy && !data?.warnings?.length) return null;
  const selected = data?.sections?.auction;
  return (
    <section
      className={"local-source stock-signals" + (!present ? " is-quiet" : "")}
      aria-label="个股异动解读"
    >
      <div className="source-head">
        <strong>
          <Activity size={15} />
          异动解读
        </strong>
        {rank && (
          <span className="source-rank" title={date + " 同花顺历史人气排名"}>
            <TrendingUp size={13} />
            人气第 {integer(rank)} 名
          </span>
        )}
        <span className="source-meta" title={date + " · 同花顺"}>
          <span className="signal-day">{date.slice(5)} · </span>同花顺
        </span>
        {!anomalies.length && !present && (
          <small>{captured ? "未匹配当日记录" : "本机暂缺"}</small>
        )}
        {(!anomalies.length || warning) && (
          <Collect
            read={read}
            action="stock_anomaly"
            title="仅核对这只股票截至观察日的近 3 个自然日异动，调用一次同花顺"
          >
            查近 3 日
          </Collect>
        )}
      </div>
      {anomalies.map((row) => (
        <Narrative key={row.id} row={row} day={date} />
      ))}
      {warning && <div className="source-note">{warning}</div>}
      {auction.map((row) => (
        <div className="source-bid" key={row.id}>
          <time>{clock(row.time, date)}</time>
          <b>{row.label || "竞价信号"}</b>
          <span className={tone(row.change)}>{percent(ratio(row.change))}</span>
          <span>{amount(row.amount)}</span>
        </div>
      ))}
      <div className="source-folds">
        {prior.length > 0 && (
          <details className="source-sub">
            <summary>此前两日 · {prior.length} 条</summary>
            {prior.map((row: Row) => (
              <Narrative key={row.id} row={row} day={date} />
            ))}
          </details>
        )}
        <details className="source-sub">
          <summary>{present ? "来源与补查" : "历史竞价"}</summary>
          <div className="source-tail">
            {captured && (
              <span title={"北京时间 " + stamp(captured)}>
                异动采集于 {stamp(captured).slice(0, 16)}
              </span>
            )}
            {anomalies.length > 0 && (
              <span>按首次发布日 · 标签为发生时状态</span>
            )}
            {auction.length > 0 && <span>历史竞价 · 不计入盘前快照</span>}
            {selected && !selected.items.length && (
              <span>该股历史竞价未返回记录</span>
            )}
            {selected?.more ? (
              <Collect read={read} action="stock_auction_more">
                更多竞价
              </Collect>
            ) : (
              !selected && (
                <Collect
                  read={read}
                  action="stock_auction"
                  title="按所选日和股票补查历史竞价，使用同花顺额度，不改写盘前记录"
                >
                  核对竞价
                </Collect>
              )
            )}
          </div>
        </details>
      </div>
      <State read={read} parts={["anomaly", "auction"]} />
    </section>
  );
}

export default function StockSignals({
  date,
  symbol,
  quiet = false,
}: Target & { quiet?: boolean }) {
  return (
    <LocalSource scope="stock" date={date} symbol={symbol}>
      {(read) => (
        <Signals read={read} date={date} symbol={symbol} quiet={quiet} />
      )}
    </LocalSource>
  );
}

type Disclosure = { reportedNet?: number | null; book?: Row };

function sameSeats(names: string[], rows?: Row[]) {
  return (
    !!names.length &&
    Array.isArray(rows) &&
    rows.length === names.length &&
    names.every((name, index) => name === rows[index].name)
  );
}

export function InstitutionFlow({
  row,
  reportedNet,
  book,
}: { row: Row } & Disclosure) {
  const comparable =
    typeof reportedNet === "number" && typeof row.net_value === "number";
  const same =
    comparable &&
    Math.round(reportedNet * 100) === Math.round(row.net_value * 100);
  const total =
    typeof row.buy_value === "number" && typeof row.sell_value === "number"
      ? row.buy_value + row.sell_value
      : 0;
  const matched =
    sameSeats(row.buy_seats, book?.buy) &&
    sameSeats(row.sell_seats, book?.sell);
  return (
    <div className="inst-flow">
      <div className="inst-totals">
        <div className="up">
          <small>买入 · {integer(row.buy_num)} 家</small>
          <b>{amount(row.buy_value)}</b>
        </div>
        <div className="down">
          <small>卖出 · {integer(row.sell_num)} 家</small>
          <b>{amount(row.sell_value)}</b>
        </div>
      </div>
      {total > 0 && row.buy_value >= 0 && row.sell_value >= 0 && (
        <div
          className="inst-bar"
          aria-label={
            "买入占买卖合计 " + num((100 * row.buy_value) / total, 1) + "%"
          }
        >
          <span style={{ width: (100 * row.buy_value) / total + "%" }} />
        </div>
      )}
      {!same && (
        <div className="inst-net">
          <span>同花顺机构净额</span>
          <b className={tone(row.net_value)}>{amount(row.net_value)}</b>
          {comparable && (
            <span className="source-note">与上方机构净额不同，口径待核</span>
          )}
        </div>
      )}
      <div className="source-tail">
        <span>机构净买入比例 {percent(ratio(row.net_rate))}</span>
        {row.start !== row.end && (
          <span>
            {row.start} 至 {row.end}
          </span>
        )}
        {matched && <span>买卖席位名称已匹配</span>}
      </div>
      {!matched && (
        <details className="source-sub">
          <summary>同花顺披露的买卖席位</summary>
          <div className="inst-seats">
            {[
              ["买方", row.buy_seats],
              ["卖方", row.sell_seats],
            ].map(([side, names]) => (
              <div key={side}>
                <b>{side}</b>
                {names.length ? (
                  <ol>
                    {names.map((name: string, i: number) => (
                      <li key={i}>{name}</li>
                    ))}
                  </ol>
                ) : (
                  "未提供"
                )}
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

export function Institutions({
  date,
  symbol,
  days,
  reportedNet,
  book,
}: { days: number } & Target & Disclosure) {
  return (
    <LocalSource
      scope="stock"
      date={date}
      symbol={symbol}
      section="institution"
    >
      {(read) => {
        const section = read.data?.sections?.institution;
        const row = section?.items.find(
          (r: Row) => r.id === String(days) && r.end === date,
        );
        return (
          <section
            className="local-source institution-details"
            aria-label="上榜机构交易"
          >
            <div className="source-head">
              <strong>
                <Landmark size={15} />
                {days} 日机构交易
              </strong>
              <span className="source-meta">
                同花顺
                {section &&
                  " · " + stamp(section.fetched_at_ms).slice(5, 16) + " 采集"}
              </span>
              <Collect read={read} action="institution">
                {section ? "重新核对" : "补充机构明细"}
              </Collect>
            </div>
            {row ? (
              <InstitutionFlow
                row={row}
                reportedNet={reportedNet}
                book={book}
              />
            ) : (
              section && (
                <p className="source-note">
                  当日未返回该周期的机构明细，买卖金额未知。
                </p>
              )
            )}
            <State read={read} parts={["institution"]} />
          </section>
        );
      }}
    </LocalSource>
  );
}
