import type { Row } from "../lib/api";

const indicatorFields = [
  "ma5",
  "ma10",
  "ma20",
  "ma30",
  "ma60",
  "ma250",
  "macd_dif",
  "macd_dea",
  "macd_hist",
  "kdj_k",
  "kdj_d",
  "kdj_j",
];

export function chartProvisionalIndicators(data: Row | null | undefined) {
  const preview = data?.provisional_indicators;
  const last = Array.isArray(data?.bars) ? data.bars.at(-1) : undefined;
  const forming =
    data?.period === "W"
      ? last?.week_closed === false
      : data?.period === "M" && last?.month_closed === false;
  if (
    !forming ||
    last?.complete !== false ||
    last.weekly_quote_coverage_complete === false ||
    last.monthly_quote_coverage_complete === false ||
    last.corporate_action === true ||
    (last.price_basis != null && last.price_basis !== data?.price_basis) ||
    (data?.price_basis === "forward_event_affine" &&
      (data.adjustment?.usable !== true ||
        data.adjustment.anchor !== data.as_of ||
        (last.adjustment_anchor != null &&
          last.adjustment_anchor !== data.as_of))) ||
    !preview ||
    preview.date !== data?.as_of ||
    preview.date !== last.date ||
    !Number.isSafeInteger(preview.warmup_bars) ||
    preview.warmup_bars < 1 ||
    !preview.values ||
    typeof preview.values !== "object"
  )
    return null;
  return {
    date: preview.date as string,
    warmupBars: preview.warmup_bars as number,
    values: Object.fromEntries(
      indicatorFields.map((field) => {
        const value = preview.values[field];
        return [
          field,
          preview.warmup_bars >=
            (/^ma\d+$/.test(field) ? Number(field.slice(2)) : 35) &&
          typeof value === "number" &&
          Number.isFinite(value)
            ? value
            : null,
        ];
      }),
    ),
  };
}

const emptyIndicators = Object.fromEntries(
  indicatorFields.map((key) => [key, null]),
);

/** An incomplete weekly aggregate may still carry a raw recurrence. Only an
 * independently verified forming-period preview can supply display values. */
export function displayIndicatorBars(
  rows: Row[],
  period: string,
  preview: ReturnType<typeof chartProvisionalIndicators>,
) {
  if (period === "D") return rows;
  return rows.map((bar, index) => {
    if (
      bar.complete !== false &&
      bar.week_closed !== false &&
      bar.month_closed !== false &&
      bar.weekly_quote_coverage_complete !== false &&
      bar.monthly_quote_coverage_complete !== false
    )
      return bar;
    const provisional =
      index === rows.length - 1 && preview?.date === bar.date ? preview : null;
    const values = provisional?.values ?? emptyIndicators;
    return {
      ...bar,
      ...values,
      ...(bar.indicators && { indicators: { ...bar.indicators, ...values } }),
      display_indicator_warmup_bars: provisional?.warmupBars ?? 0,
      display_indicator_preview: !!provisional,
    };
  });
}
