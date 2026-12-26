import { useEffect, useRef } from "react";
import { readResearchReturn, restoreAIScroll } from "../ai/aiNavigation";

// The shell keeps visited pages mounted. Handle both a reactivated page and a
// second deep link on the same page, once per arrival, without resetting edits.
export function useResearchArrival(
  ready: boolean,
  receive: (target: ReturnType<typeof readResearchReturn>) => boolean,
) {
  const latest = useRef(receive);
  useEffect(() => {
    latest.current = receive;
  });
  useEffect(() => {
    if (!ready) return;
    let cancel: VoidFunction | undefined;
    const arrive = () => {
      const hash = window.location.hash;
      if (!hash.startsWith("#research?")) return;
      const p = new URLSearchParams(hash.split("?")[1]);
      if (!p.has("instrument_id") || p.has("ai_drawer")) return;
      cancel?.();
      const applied = latest.current(readResearchReturn(hash));
      window.history.replaceState(window.history.state, "", "#research");
      if (applied) cancel = restoreAIScroll(hash);
    };
    arrive();
    window.addEventListener("hashchange", arrive);
    return () => {
      window.removeEventListener("hashchange", arrive);
      cancel?.();
    };
  }, [ready]);
}
