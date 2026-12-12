import { useEffect, useRef } from "react";
import { usePageActive } from "../../lib/api";
import {
  readObservationSlot,
  readThemeTarget,
  setLinkedTheme,
} from "../market/reviewNavigation";

export type ThemeTarget = NonNullable<ReturnType<typeof readThemeTarget>>;

/** URL input only selects a tab in the already verified list. The menu of
 * topics requested from the service is never derived from a URL. */
export function useThemeRoute(
  date: string,
  slot: string,
  enabled: boolean,
  visit: (target: ThemeTarget | null) => void,
) {
  const active = usePageActive();
  const visitRef = useRef(visit);
  visitRef.current = visit;
  useEffect(() => {
    if (!active || !enabled) return;
    function follow() {
      if (readObservationSlot(date) === slot)
        visitRef.current(readThemeTarget(date, slot, window.location.hash));
    }
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [active, date, slot, enabled]);
  return (open: boolean, key?: string) => {
    if (!active || !enabled) return;
    const target = readThemeTarget(date, slot, window.location.hash);
    if (!open && !target) return;
    if (open && !target) {
      const args = new URLSearchParams(window.location.hash.split("?")[1]);
      if (
        [
          "chapter",
          "theme",
          "panel",
          "case",
          "time",
          "chart",
          "demo",
          "open",
          "point",
        ].some((k) => args.has(k))
      )
        return;
    }
    setLinkedTheme(date, slot, open, key);
  };
}
