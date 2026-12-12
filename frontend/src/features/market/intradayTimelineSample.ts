import type { Row } from "../../lib/api";

export function intradayTimelineSample(view: Row, sample: Row) {
  if (
    !Array.isArray(view.rotation_columns) ||
    !Array.isArray(sample.rotation_rows)
  )
    return sample;
  const { rotation_rows, ...header } = sample;
  const rotation_sectors = rotation_rows.map((values: unknown[]) =>
    Object.fromEntries(
      view.rotation_columns.map((field: string, index: number) => [
        field,
        values[index],
      ]),
    ),
  );
  return { ...header, rotation_sectors };
}
