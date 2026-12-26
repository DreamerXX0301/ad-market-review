import { useEffect, useRef, useState } from "react";
import { api, type Row } from "../lib/api";
import { useVisibleReceipt, type ReceiptClock } from "../lib/useVisibleReceipt";
import { readIncrementSession } from "./incrementSession";
import "./IncrementDailyPreview.css";

type Bar = {
  date: string;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  volume?: number;
  amount?: number;
  reason?: string;
};
type Stock = { instrument_id: string; name: string };
type Result = {
  token: string;
  matches?: Stock[];
  has_more?: boolean;
  bars?: Bar[];
  name?: string;
  instrument_id?: string;
  clock: ReceiptClock;
};
const stock = /^[0-9]{6}\.(?:SH|SZ|BJ)$/;
const day = /^\d{4}-\d{2}-\d{2}$/;
const display = (n?: number) =>
  n == null ? "—" : n.toLocaleString("zh-CN", { maximumFractionDigits: 4 });

export function samePublication(session: Row, value: Row, requested?: string) {
  const current = session.daily_publication,
    proof = value?.publication;
  if (
    !session.locked ||
    !session.session_epoch ||
    !current?.token ||
    value?.root_task_id !== session.root_task_id ||
    value.request_key !== session.request_key ||
    value.session_epoch !== session.session_epoch ||
    current.token !== proof?.token ||
    current.generation !== proof.generation ||
    current.date !== proof.date ||
    current.this_run !== proof.this_run ||
    current.published_at_ms !== proof.published_at_ms ||
    !day.test(proof.date)
  )
    return false;
  const identity = (item: Row) =>
    stock.test(item?.instrument_id) &&
    typeof item.name === "string" &&
    !!item.name.trim();
  if (!requested)
    return (
      Array.isArray(value.matches) &&
      value.matches.length <= 12 &&
      value.matches.every(identity)
    );
  if (
    !stock.test(requested) ||
    value.instrument_id !== requested ||
    !identity(value) ||
    value.source !== "fuyao" ||
    value.price_basis !== "none" ||
    value.amount_unit !== "CNY" ||
    value.volume_unit !== "股" ||
    !Array.isArray(value.bars) ||
    !value.bars.length ||
    value.bars.length > 20 ||
    value.bars.at(-1)?.date !== proof.date
  )
    return false;
  return value.bars.every((bar: Bar, i: number, rows: Bar[]) => {
    if (!day.test(bar?.date) || (i && rows[i - 1].date >= bar.date))
      return false;
    const prices = [bar.open, bar.close, bar.low, bar.high];
    if (bar.reason)
      return (
        prices.every((v) => v == null) &&
        bar.volume == null &&
        bar.amount == null
      );
    return (
      prices.every((v) => Number.isFinite(v) && v! > 0) &&
      bar.low! <= Math.min(bar.open!, bar.close!) &&
      Math.max(bar.open!, bar.close!) <= bar.high! &&
      [bar.volume, bar.amount].every(
        (v) => v == null || (Number.isFinite(v) && v >= 0),
      )
    );
  });
}

export function DailyChart({ bars }: { bars: Bar[] }) {
  const valid = bars.filter((b) => !b.reason);
  if (!valid.length) return <p>所选区间均无可核日线。</p>;
  const high = Math.max(...valid.map((b) => b.high!));
  const low = Math.min(...valid.map((b) => b.low!));
  const y = (v: number) =>
    high === low ? 54 : 6 + (96 * (high - v)) / (high - low);
  return (
    <svg
      viewBox="0 0 540 132"
      role="img"
      aria-label="未复权日线，缺口以短横线标出"
    >
      {[high, low].map((v, i) => (
        <g key={i}>
          <line
            x1={0}
            x2={468}
            y1={y(v)}
            y2={y(v)}
            stroke="currentColor"
            strokeOpacity={0.17}
          />
          {(!i || low !== high) && (
            <text x={475} y={y(v) + 4}>
              {display(v)}
            </text>
          )}
        </g>
      ))}
      {bars.map((bar, i) => {
        const x = ((i + 0.5) * 468) / bars.length;
        if (bar.reason)
          return (
            <path
              key={bar.date}
              d={`M${x - 5} 54h10`}
              stroke="currentColor"
              strokeDasharray="3 2"
            />
          );
        const a = y(bar.open!),
          b = y(bar.close!);
        return (
          <g key={bar.date} className={a === b ? "" : a > b ? "up" : "down"}>
            <title>{`${bar.date} 开 ${display(bar.open)} 高 ${display(bar.high)} 低 ${display(bar.low)} 收 ${display(bar.close)}`}</title>
            <line
              x1={x}
              x2={x}
              y1={y(bar.high!)}
              y2={y(bar.low!)}
              stroke="currentColor"
            />
            <rect
              x={x - 6}
              y={Math.min(a, b)}
              width={12}
              height={Math.max(1.4, Math.abs(a - b))}
              fill="currentColor"
            />
          </g>
        );
      })}
      <text x={0} y={125}>
        {bars[0].date}
      </text>
      <text x={468} textAnchor="end" y={125}>
        {bars.at(-1)!.date}
      </text>
    </svg>
  );
}

function Prices({ result }: { result: Result }) {
  const bars = result.bars!;
  const latest = bars.at(-1)!;
  const ref = useVisibleReceipt(
    "daily-chart",
    result.token + result.instrument_id,
    result.clock,
  );
  return (
    <div ref={ref} className="daily-prices">
      <strong>
        {result.name} {result.instrument_id} · {latest.date}
      </strong>
      {latest.reason ? (
        <p>{latest.reason}，当日收盘价未知。</p>
      ) : (
        <p>
          开 {display(latest.open)}　高 {display(latest.high)}　低{" "}
          {display(latest.low)}　收 {display(latest.close)}
        </p>
      )}
      <DailyChart bars={bars} />
      <details>
        <summary>
          最近 {bars.length} 个交易日 · 缺 {bars.filter((b) => b.reason).length}{" "}
          日 · 查看明细
        </summary>
        <div tabIndex={0} role="region" aria-label="日线价格与成交明细">
          <table>
            <thead>
              <tr>
                {[
                  "交易日",
                  "开",
                  "高",
                  "低",
                  "收",
                  "成交量（股）",
                  "成交额（元）",
                ].map((t) => (
                  <th key={t} scope="col">
                    {t}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...bars].reverse().map((b) => (
                <tr key={b.date}>
                  <th scope="row">{b.date}</th>
                  {b.reason ? (
                    <td colSpan={6}>{b.reason}</td>
                  ) : (
                    [b.open, b.high, b.low, b.close, b.volume, b.amount].map(
                      (v, i) => <td key={i}>{display(v)}</td>,
                    )
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

export default function IncrementDailyPreview({
  receipt,
  clock,
}: {
  receipt: Row;
  clock: ReceiptClock | null;
}) {
  const publication = receipt.daily_publication;
  const { token, date, this_run: current } = publication;
  const [word, type] = useState("");
  const [error, warn] = useState("");
  const [busy, pending] = useState(false);
  const [result, show] = useState<Result | null>(null);
  const active = useRef<AbortController | null>(null);
  const previous = useRef("");
  const box = useRef<HTMLDetailsElement>(null);
  const visible = useVisibleReceipt("daily", current ? token : "", clock);
  const data = result?.token === token ? result : null;

  useEffect(() => {
    warn("");
    pending(false);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [token]);
  function stop() {
    active.current?.abort();
    active.current = null;
    pending(false);
    warn("");
    show(null);
  }
  async function load(instrument?: string) {
    const query = word.trim();
    if (!instrument && !query) return;
    stop();
    const control = new AbortController();
    active.current = control;
    pending(true);
    const params = new URLSearchParams({
      task_id: receipt.root_task_id,
      request_key: receipt.request_key,
      session_epoch: receipt.session_epoch,
      token,
      ...(instrument ? { instrument_id: instrument } : { query }),
    });
    const started = performance.now();
    try {
      const reply = await api<Row>("/sync/session/daily-preview?" + params, {
        signal: control.signal,
        cache: "no-store",
      });
      if (control.signal.aborted || active.current !== control) return;
      const session = readIncrementSession();
      if (
        session?.taskId !== receipt.root_task_id ||
        session?.requestKey !== receipt.request_key ||
        session?.epoch !== receipt.session_epoch ||
        !samePublication(receipt, reply, instrument)
      ) {
        warn("日线或增量会话已变化，请重新查询。");
        return;
      }
      if (instrument) previous.current = instrument;
      show({
        ...reply,
        token,
        clock: {
          anchorMs: receipt.created_at_ms,
          serverMs: reply.observed_at_ms,
          requestStarted: started,
          responseEnded: performance.now(),
        },
      });
    } catch (cause: any) {
      if (!control.signal.aborted && active.current === control)
        warn(
          cause.status === 409
            ? "日线版本变化或文件待核，请按当前日期重新查询。"
            : "这次未读到可核验的股票，请稍后重试。",
        );
    } finally {
      if (active.current === control) {
        active.current = null;
        pending(false);
      }
    }
  }
  return (
    <div ref={visible} className="increment-daily">
      <details
        ref={box}
        onToggle={() => {
          if (!box.current?.open) stop();
        }}
      >
        <summary>
          <strong>
            {current ? "本次日线已发布" : "上次已发布日线"} · {date}
          </strong>
          <span>查看个股</span>
        </summary>
        <p>
          扶摇 · 未复权 ·
          只读。交易日线与板块、策略和跟踪分开核验，全部完成后仍需确认。本版代号{" "}
          {publication.generation.slice(-8)}。
        </p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void load(
              stock.test(word.trim().toUpperCase())
                ? word.trim().toUpperCase()
                : undefined,
            );
          }}
        >
          <input
            value={word}
            onChange={(event) => {
              stop();
              type(event.target.value);
            }}
            aria-label="股票代码或名称"
            maxLength={40}
            autoComplete="off"
            placeholder="股票代码或名称"
          />
          <button
            className="btn small"
            type="submit"
            disabled={busy || !word.trim()}
          >
            查询
          </button>
        </form>
        {result && !data && !busy && (
          <p role="status">
            日线已换版，请重新查询。
            {previous.current && (
              <button
                type="button"
                className="btn small"
                onClick={() => void load(previous.current)}
              >
                查看 {previous.current} 新版
              </button>
            )}
          </p>
        )}
        {busy && <p role="status">正在核对已发布日线…</p>}
        {error && <p role="alert">{error}</p>}
        {data?.matches && (
          <div className="daily-choices">
            {!data.matches.length && <p>未在本版证券目录中找到匹配个股。</p>}
            {data.matches.map((r) => (
              <button
                key={r.instrument_id}
                className="btn small"
                type="button"
                onClick={() => void load(r.instrument_id)}
              >
                {r.name} {r.instrument_id}
              </button>
            ))}
            {data.has_more && (
              <small>仅显示前 12 只，请输入更完整的代码或名称。</small>
            )}
          </div>
        )}
        {data?.bars && <Prices result={data} />}
      </details>
    </div>
  );
}
