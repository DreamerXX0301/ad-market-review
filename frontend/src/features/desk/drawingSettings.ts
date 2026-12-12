import {
  lineTypeModes,
  savedLineSettings,
  type ChartLine,
} from "../../components/chartAnnotations";

export const canWatch = (modes: string[]) =>
  modes.some(
    (mode) =>
      mode === "support_reclaim" ||
      mode === "pressure_close_breakout" ||
      mode === "pressure_touch",
  );

export function setRule(
  line: Partial<ChartLine>,
  mode: string,
  checked: boolean,
) {
  const old = savedLineSettings(line);
  const active = new Set(old.alert_modes);
  if (checked) active.add(mode);
  else active.delete(mode);
  const alert_modes = lineTypeModes[old.line_type].filter((key) =>
    active.has(key),
  );
  return {
    ...old,
    alert_modes,
    auto_watchlist: old.auto_watchlist && canWatch(alert_modes),
  };
}

export function validLineInput(value: string) {
  return (
    /^\d+(\.\d{1,4})?$/.test(value) && +value >= 0.0001 && +value <= 100_000_000
  );
}
