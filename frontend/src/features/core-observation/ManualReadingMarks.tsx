import type { ReactNode } from "react";
import type { ManualItem, ReadingTone } from "./coreManualApi";
import "./ManualReadingMarks.css";

export function ReadingMark({
  tone = "unknown",
  children,
}: {
  tone?: ReadingTone;
  children: ReactNode;
}) {
  return (
    <span className="manual-reading-mark" data-tone={tone}>
      {children}
    </span>
  );
}

const legend = [
  ["positive", "走强 / 上涨"],
  ["negative", "走弱 / 下跌"],
  ["info", "震荡 / 中性"],
  ["unknown", "待核 / 待比较"],
] as const;

export function ReadingLegend() {
  return (
    <ul className="manual-reading-legend" aria-label="走势颜色图例">
      {legend.map(([tone, label]) => (
        <li key={tone}>
          <ReadingMark tone={tone}>{label}</ReadingMark>
        </li>
      ))}
    </ul>
  );
}

// Each signed percentage belongs to its own comparison (prior slot, open or close).
export function SignedReadingText({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/((?<![\d.])(?:[+-]\d+(?:\.\d+)?|0(?:\.0+)?)%)/g)
        .map((part, i) =>
          i % 2 ? (
            <ReadingMark key={i} tone={signedTone(Number(part.slice(0, -1)))}>
              {part}
            </ReadingMark>
          ) : (
            part
          ),
        )}
    </>
  );
}

export function signedTone(value?: number | null): ReadingTone {
  if (typeof value !== "number" || !Number.isFinite(value)) return "unknown";
  return value > 0 ? "positive" : value < 0 ? "negative" : "info";
}

export function CloseLabel({
  observation,
}: {
  observation: NonNullable<ManualItem["close_observation"]>;
}) {
  if (!observation.label_parts?.length)
    return <ReadingMark>{observation.label}</ReadingMark>;
  return (
    <>
      {observation.label_parts.map((part, i) => (
        <ReadingMark key={i} tone={part.tone}>
          {part.text}
        </ReadingMark>
      ))}
    </>
  );
}

export function closeLevelTone(state?: string): ReadingTone {
  switch (state) {
    case "closed_above":
      return "positive";
    case "closed_below":
      return "negative";
    case "above_all_day":
    case "below_all_day":
    case "closed_inside":
      return "info";
    default:
      return "unknown";
  }
}
