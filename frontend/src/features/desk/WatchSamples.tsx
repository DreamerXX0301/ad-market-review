import { useState, type ReactNode } from "react";
import { Radio, RefreshCw } from "lucide-react";
import type { Row } from "../../lib/api";
import { compactQuantity, num, percent } from "../../lib/format";
import { StockTrendButton } from "./StockTrendButton";
import { useVisibleReceipt } from "../../lib/useVisibleReceipt";
import {
  latestLane,
  sampleAge,
  sampleStep,
  timeCN,
  type SampleRow,
} from "./stockSamples";
import { useStockSamples } from "./useStockSamples";
import "./StockSamples.css";

function Reading({
  row,
  data,
  day,
  readAt,
  stock,
}: {
  row: Row;
  data: SampleRow;
  day: string;
  readAt?: number;
  stock: ReactNode;
}) {
  const lane = latestLane(data);
  const points = data[lane],
    last = points.at(-1);
  const step = sampleStep(points);
  const age = last && sampleAge(last, readAt);
  return (
    <div className="watch-sample-row" role="listitem">
      <div className="watch-label">{stock}</div>
      {last ? (
        <>
          <div className="watch-sample-price">
            <strong>{num(last.price)}</strong>
            <span
              className={
                last.change_pct > 0 ? "up" : last.change_pct < 0 ? "dn" : ""
              }
            >
              {percent(last.change_pct)}
            </span>
          </div>
          <div className="watch-sample-time">
            <span>
              {lane === "core" ? "核心观察" : "盘中监控"} · {last.interval} 分钟
              {age && <span className="watch-sample-age">{age}</span>}
            </span>
            <small>
              批次 {timeCN(last.source_time_ms)} · 接收{" "}
              {timeCN(last.received_at_ms)}
            </small>
          </div>
          <div className="watch-sample-delta">
            <span>
              较上档 <b>{percent(step?.change)}</b>
            </span>
            <small>
              {step
                ? "两档间 " + compactQuantity(step.turnover, "元")
                : "相邻报价不足"}
            </small>
          </div>
        </>
      ) : (
        <span className="watch-sample-missing">最近几档没有可核验的报价</span>
      )}
      <div className="watch-sample-actions">
        <StockTrendButton
          symbol={row.instrument_id}
          name={row.name}
          date={day}
          samples
          caption="留样回放"
        />
        <StockTrendButton
          symbol={row.instrument_id}
          name={row.name}
          date={day}
        />
      </div>
    </div>
  );
}

export default function WatchSamples({
  rows,
  stock,
  enabled,
}: {
  rows: Row[];
  stock: (row: Row) => ReactNode;
  enabled: boolean;
}) {
  const [day, select] = useState<string>();
  const { data, clock, busy, error, refresh } = useStockSamples(
    { symbols: rows.map((r) => r.instrument_id), day },
    enabled,
  );
  const count =
    data?.items.filter((r) => r.core.length || r.monitor.length).length ?? 0;
  const visible = useVisibleReceipt(
    "watch-samples",
    clock ? String(clock.requestStarted) : "",
    clock,
  );
  if (!rows.length)
    return <div className="sample-status">没有符合当前筛选的自选股</div>;
  return (
    <div className="watch-samples">
      <div className="watch-samples-status">
        <Radio size={15} />
        {data && (
          <>
            <b>
              {data.date} · {data.date === data.today ? "今日留样" : "历史留样"}
            </b>
            <span>
              本页有报价 {count} / {rows.length}
            </span>
            {data.refresh_ms && (
              <span>每 20 秒核对本机 · {timeCN(data.read_at_ms)}</span>
            )}
            {data.today !== data.as_of && (
              <button
                type="button"
                className="link"
                onClick={() =>
                  select(data.date === data.today ? data.as_of : data.today)
                }
              >
                {data.date === data.today ? "查看收盘日" : "查看今天"}
              </button>
            )}
          </>
        )}
        <button
          type="button"
          disabled={busy || !enabled}
          aria-label="刷新本页留样"
          onClick={refresh}
          className="icon small bordered"
        >
          <RefreshCw size={14} />
        </button>
      </div>
      {error && (
        <div className="sample-status" role="alert">
          {error}
        </div>
      )}
      {busy && !data && (
        <div className="sample-status" role="status">
          读取本机报价…
        </div>
      )}
      {data && (
        <>
          <div ref={visible} role="list" aria-label="自选盘中留样">
            {rows.map((r, i) => (
              <Reading
                key={r.instrument_id}
                row={r}
                day={data.date}
                readAt={data.refresh_ms ? data.read_at_ms : undefined}
                data={data.items[i]}
                stock={stock(r)}
              />
            ))}
          </div>
          {data.issues.length > 0 && (
            <p className="sample-status">部分批次未通过核验，已跳过。</p>
          )}
        </>
      )}
      <div className="watch-sample-note">
        取扶摇最近的已核验批次，报价可能滞后。跨午休或缺档不算变化。查看留样不会新增采集。需要更密的记录，可在
        <a className="link" href="#core-observation?pulse=hand">
          核心观察
        </a>
        添加手选股并设置采样。
      </div>
    </div>
  );
}
