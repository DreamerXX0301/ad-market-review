import { useEffect, useRef, useState } from "react";
import { api, type Row } from "../../lib/api";
import {
  useVisibleReceipt,
  type ReceiptClock,
} from "../../lib/useVisibleReceipt";

export function currentStockPreview(data: Row, date: string) {
  const item = data?.preview;
  const breadth = item?.breadth;
  if (
    !item ||
    !breadth ||
    data.date !== date ||
    item.date !== date ||
    data.job_id !== item.job_id ||
    !data.job_id ||
    data.state !== "running" ||
    data.published !== false ||
    data.slot !== item.slot ||
    !/^\d{4}$/.test(item.slot)
  )
    return null;
  const { up, flat, down, observed, valid } = breadth;
  const times = [
    item.scheduled_at,
    item.source_start_at,
    item.source_end_at,
    item.received_at,
    data.now,
  ];
  if (
    times.some(
      (v) =>
        typeof v !== "string" ||
        !v.startsWith(date + "T") ||
        !v.endsWith("+08:00"),
    )
  )
    return null;
  const [anchor, start, end, received, now] = times.map(Date.parse);
  if (
    ![anchor, start, end, received, now].every(Number.isFinite) ||
    item.scheduled_at.slice(11, 16).replace(":", "") !== item.slot ||
    start < anchor - 60000 ||
    end < start ||
    end > received + 5000 ||
    received < anchor ||
    now < received ||
    now >= anchor + 180000 ||
    ![up, flat, down, observed, valid].every(
      (n) => Number.isInteger(n) && n >= 0,
    ) ||
    !valid ||
    valid > observed ||
    observed > 8000 ||
    up + down + flat !== valid
  )
    return null;
  return item;
}

type Preview = { item: Row; clock: ReceiptClock };

export function StockReadout({ preview }: { preview: Preview | null }) {
  const item = preview?.item;
  const ref = useVisibleReceipt(
    "intraday",
    item?.job_id || "",
    preview?.clock ?? null,
  );
  if (!item) return null;
  const b = item.breadth;
  return (
    <div
      ref={ref}
      className="intraday-quick-read"
      role="status"
      aria-label="当前正在采集的股票概况"
    >
      <strong>{item.scheduled_at.slice(11, 16)} 股票先看</strong>
      <div>
        <span className="up">涨 {b.up}</span>
        <span className="down">跌 {b.down}</span>
        <span>平 {b.flat}</span>
        <span>
          可核 {b.valid} / {b.observed} 只
        </span>
      </div>
      <span>
        来源批次 {item.source_start_at.slice(11, 19)} 至{" "}
        {item.source_end_at.slice(11, 19)}，末页{" "}
        {item.received_at.slice(11, 19)} 收到。含新股，板块和方向待核。
      </span>
    </div>
  );
}

export default function IntradayStockPreview({
  date,
  reload,
}: {
  date: string;
  reload: () => void;
}) {
  const [preview, set] = useState<Preview | null>(null);
  const settled = useRef("");
  useEffect(() => {
    let timer = 0,
      expiry = 0;
    let controller: AbortController | null = null;
    let disposed = false;
    const schedule = (ms: number) => {
      if (!disposed && !document.hidden) timer = window.setTimeout(read, ms);
    };
    async function read() {
      if (document.hidden || disposed) return;
      const request = new AbortController();
      controller = request;
      const requestStarted = performance.now();
      try {
        const data = await api<Row>(
          "/market/intraday/progress?date=" + encodeURIComponent(date),
          { signal: request.signal },
        );
        const responseEnded = performance.now();
        if (disposed || request.signal.aborted) return;
        const item = currentStockPreview(data, date);
        window.clearTimeout(expiry);
        if (item) {
          set({
            item,
            clock: {
              anchorMs: Date.parse(item.scheduled_at),
              serverMs: Date.parse(data.now),
              requestStarted,
              responseEnded,
            },
          });
          const left =
            Date.parse(item.scheduled_at) +
            180000 -
            Date.parse(data.now) -
            (responseEnded - requestStarted);
          expiry = window.setTimeout(
            () => set(null),
            Math.min(6500, Math.max(0, left)),
          );
        } else set(null);
        if (
          data.date === date &&
          data.job_id &&
          data.published &&
          settled.current !== data.job_id
        ) {
          settled.current = data.job_id;
          reload();
        }
        if (data.date === date && Number.isFinite(data.next_check_ms))
          schedule(Math.max(1000, data.next_check_ms));
      } catch {
        if (!disposed && !request.signal.aborted) {
          set(null);
          schedule(15000);
        }
      }
    }
    function visibility() {
      controller?.abort();
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
      set(null);
      if (!document.hidden) void read();
    }
    void read();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      disposed = true;
      controller?.abort();
      window.clearTimeout(timer);
      window.clearTimeout(expiry);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [date, reload]);
  return (
    <StockReadout preview={preview?.item.date === date ? preview : null} />
  );
}
