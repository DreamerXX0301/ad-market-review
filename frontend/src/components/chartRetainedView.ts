import type { EChartsOption } from "echarts";

type OptionParts = {
  xAxis?: PointAxis | PointAxis[];
  yAxis?: PointAxis | PointAxis[];
  series?: PointSeries | PointSeries[];
  dataZoom?: Zoom | Zoom[];
  legend?: Legend | Legend[];
};
type PointAxis = { id?: string; type?: string; data?: unknown[] };
type PointSeries = {
  id?: string;
  name?: string;
  type?: string;
  data?: unknown[];
};
type Zoom = {
  id?: string;
  type?: string;
  start?: number;
  end?: number;
  xAxisIndex?: number | number[];
  yAxisIndex?: number | number[];
};
type Legend = { id?: string; selected?: Record<string, boolean> };

function items<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function axisPoint(value: unknown) {
  if (value != null && typeof value === "object" && "value" in value)
    return value.value;
  return value;
}

function viewScope(option: EChartsOption) {
  const parts = option as OptionParts;
  return JSON.stringify({
    axes: [parts.xAxis, parts.yAxis].map((axes) =>
      items(axes).map(({ id, type, data }) => [
        id,
        type,
        data?.length,
        axisPoint(data?.[0]),
        axisPoint(data?.[data.length - 1]),
      ]),
    ),
    series: items(parts.series).map(({ id, name, type, data }) => [
      id,
      name,
      type,
      data?.length,
    ]),
    zoom: items(parts.dataZoom).map(({ id, type, xAxisIndex, yAxisIndex }) => [
      id,
      type,
      xAxisIndex,
      yAxisIndex,
    ]),
    legend: items(parts.legend).map(({ id }) => id),
  });
}

export function hasChartView(option: EChartsOption) {
  return !!(option.dataZoom || option.legend);
}

export function retainChartView(option: EChartsOption, current: object) {
  const parts = current as OptionParts;
  return {
    scope: viewScope(option),
    zoom: items(parts.dataZoom).map(({ start, end }) =>
      typeof start === "number" &&
      typeof end === "number" &&
      Number.isFinite(start) &&
      Number.isFinite(end) &&
      0 <= start &&
      start <= end &&
      end <= 100
        ? { start, end }
        : null,
    ),
    legend: items(parts.legend).map(({ selected }) => ({
      ...(selected
        ? {
            selected: Object.fromEntries(
              Object.entries(selected).filter(
                ([, value]) => typeof value === "boolean",
              ),
            ),
          }
        : {}),
    })),
  };
}

export function matchingChartView(
  saved: ReturnType<typeof retainChartView> | null,
  option: EChartsOption,
) {
  return saved && saved.scope === viewScope(option) ? saved : null;
}
