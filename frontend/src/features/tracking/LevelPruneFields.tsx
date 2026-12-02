const fields = [
  ["breakdown_pct", "单日破位幅度（%）", 3, 0.1, 30, 0.1],
  ["breakdown_consecutive_closes", "连续跌破（有效交易日）", 2, 0, 20, 1],
  ["breakdown_min_depth_pct", "连续跌破最小深度（%）", 0, 0, 30, 0.1],
  ["support_min_touches", "支撑区最少确认拐点（个）", 1, 1, 20, 1],
  ["oscillation_window", "压力回看窗口（有效交易日）", 15, 1, 120, 1],
  ["oscillation_touches", "独立触压回落（次）", 3, 1, 60, 1],
  ["touch_tolerance_pct", "触压与站上容差（%）", 0.5, 0, 10, 0.1],
] as const;

type Field = (typeof fields)[number][0];
export type LevelPruneValue = Partial<Record<Field, string | number>>;

export function levelPrunePayload(value: LevelPruneValue) {
  return Object.fromEntries(
    fields.map(([key, label, fallback, min, max, step]) => {
      const raw = value[key] ?? fallback;
      const number = Number(raw);
      if (
        raw === "" ||
        !Number.isFinite(number) ||
        number < min ||
        number > max ||
        (step === 1 && !Number.isInteger(number))
      ) {
        throw new Error(
          `${label}须在 ${min}～${max} 范围内${step === 1 ? "且为整数" : ""}`,
        );
      }
      return [key, number];
    }),
  );
}

export default function LevelPruneFields({
  value,
  onChange,
}: {
  value: LevelPruneValue;
  onChange: (next: LevelPruneValue) => void;
}) {
  return (
    <details className="evidence-details">
      <summary>破位观察与压力震荡</summary>
      <p className="form-help">
        个股跟踪始终应用。默认单日跌破 3% 或连续 2
        个有效交易日跌破进入破位观察。连续天数设为 0
        时只用单日规则。最小深度仅约束连续规则。
        支撑区按最少确认拐点数筛选，再取前收下方最近一组。默认最近 15
        个有效交易日内独立回落 3 次、容差 0.5%
        且期间未有效站上，进入压力震荡。静默期间原跟踪期限连续计算。
      </p>
      <div className="form-grid">
        {fields.map(([key, label, fallback, min, max, step]) => (
          <label key={key}>
            {label}
            <input
              type="number"
              min={min}
              max={max}
              step={step}
              value={value[key] ?? fallback}
              onChange={(event) =>
                onChange({ ...value, [key]: event.target.value })
              }
            />
          </label>
        ))}
      </div>
    </details>
  );
}
