import { createContext, useContext, useLayoutEffect, useRef } from "react";
import type { UIEvent } from "react";

// A covered workspace and a background browser tab are still the current page.
// Only a route switch releases its opt-in table and canvas work.
export const WorkspacePageVisibility = createContext(true);

export function useWorkspacePageVisible() {
  return useContext(WorkspacePageVisibility);
}

export function useWorkspaceTableScroll(displayed: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  const position = useRef({ left: 0, top: 0 });
  useLayoutEffect(() => {
    if (displayed && (position.current.left || position.current.top))
      ref.current?.scrollTo({ ...position.current, behavior: "instant" });
  }, [displayed]);
  return {
    ref,
    onScroll(event: UIEvent<HTMLDivElement>) {
      position.current = {
        left: event.currentTarget.scrollLeft,
        top: event.currentTarget.scrollTop,
      };
    },
  };
}
