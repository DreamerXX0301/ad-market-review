import { ChevronRight } from "lucide-react";
import { num, percent } from "../../lib/format";
import { knownNumber, manualTime } from "./coreManualApi";
import type { ManualItem, ManualQuote } from "./coreManualApi";
import {
  ReadingMark,
  SignedReadingText,
  signedTone,
} from "./ManualReadingMarks";
import "./ManualSessionReading.css";

type GroupQuote = Pick<ManualQuote, "name" | "change_pct">;

function groupBalance(up: number, down: number, flat: number) {
  if (up && down) {
    if (up === down) return "涨跌分化";
    return up > down ? "涨跌分化，上涨多于下跌" : "涨跌分化，下跌多于上涨";
  }
  if (up) return flat ? "上涨与平盘" : "全部上涨";
  if (down) return flat ? "下跌与平盘" : "全部下跌";
  return "全部平盘";
}

/** Compare only quotes from the same slot, or only official closing returns. */
export function GroupReading({
  title,
  quotes,
  expected,
}: {
  title: string;
  quotes: GroupQuote[];
  expected: number;
}) {
  const observed = quotes.flatMap((row) =>
    knownNumber(row.change_pct)
      ? [{ name: row.name, pct: row.change_pct }]
      : [],
  );
  if (!observed.length) return null;
  const up = observed.filter((row) => row.pct > 0).length;
  const down = observed.filter((row) => row.pct < 0).length;
  const flat = observed.length - up - down;
  const amounts = observed.map((row) => row.pct);
  const high = Math.max(...amounts);
  const low = Math.min(...amounts);
  const describe = (pct: number) => {
    const matched = observed.filter((row) => row.pct === pct);
    const names = matched
      .slice(0, 2)
      .map((row) => row.name)
      .join("、");
    return (
      <ReadingMark tone={signedTone(pct)}>
        {names}
        {matched.length > 2 && `等 ${matched.length} 只`} {percent(pct)}
      </ReadingMark>
    );
  };
  return (
    <section className="core-reading-summary" aria-label={title}>
      <div className="core-reading-heading">
        <h3>{title}</h3>
        <small>
          可比 {observed.length}/{expected} 只
        </small>
      </div>
      <p className="core-reading-breadth">
        {observed.length > 1 && (
          <ReadingMark
            tone={up && !down ? "positive" : down && !up ? "negative" : "info"}
          >
            {observed.length < expected ? "可比股票" : ""}
            {groupBalance(up, down, flat)}
          </ReadingMark>
        )}
        <span className={up ? "core-reading-up" : undefined}>{up} 涨</span>
        <span>{flat} 平</span>
        <span className={down ? "core-reading-down" : undefined}>
          {down} 跌
        </span>
      </p>
      <p>
        {high === low ? (
          describe(high)
        ) : (
          <>
            {observed.length < expected ? "已报价中" : "组内"}最强为
            {describe(high)}，最弱为{describe(low)}。
          </>
        )}
      </p>
    </section>
  );
}

export function IntradayPaths({ members }: { members: ManualItem[] }) {
  const visible = members.filter((stock) => stock.session_reading?.latest);
  if (!visible.length) return null;
  return (
    <section aria-label="个股盘中走势" className="core-reading-paths">
      <h3>个股盘中走势</h3>
      <ul>
        {visible.map((stock) => {
          const reading = stock.session_reading!;
          const latest = reading.latest!;
          return (
            <li key={stock.instrument_id}>
              <header>
                <strong>{stock.name}</strong>
                <small>
                  {manualTime(latest.slot)} 档 · {num(latest.price)} 元
                </small>
              </header>
              <p>
                {reading.path_parts?.length ? (
                  reading.path_parts.map((part, index) =>
                    part.tone ? (
                      <ReadingMark key={index} tone={part.tone}>
                        {part.text}
                      </ReadingMark>
                    ) : (
                      part.text
                    ),
                  )
                ) : (
                  <SignedReadingText text={reading.path_summary} />
                )}
              </p>
              <p className="core-reading-latest">
                <ReadingMark tone={latest.tone ?? "unknown"}>
                  末档 · {latest.label}
                </ReadingMark>
                {latest.detail && (
                  <span>
                    <SignedReadingText text={latest.detail} />
                  </span>
                )}
              </p>
              <details>
                <summary>
                  <ChevronRight size={13} />
                  走势依据 · 已采 {reading.coverage.observed}/
                  {reading.coverage.expected} 档
                </summary>
                <ol>
                  {reading.points.map((point) => (
                    <li key={point.slot + point.label}>
                      <time>{manualTime(point.slot)}</time>
                      {point.sample_roles?.length ? (
                        <small>{point.sample_roles.join(" · ")}</small>
                      ) : null}
                      <ReadingMark tone={point.tone ?? "unknown"}>
                        {point.verdict_label ?? point.label}
                      </ReadingMark>
                      <span>{num(point.price)} 元</span>
                      {point.detail && (
                        <small>
                          <SignedReadingText text={point.detail} />
                        </small>
                      )}
                    </li>
                  ))}
                </ol>
              </details>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
