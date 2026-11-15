import { useId, useState } from "react";
import type { FocusEvent, KeyboardEvent } from "react";

/** Manual activation keeps lazy panels from loading as the user moves focus. */
export function useTabList<T extends string>(
  selected: T,
  onSelect: (tab: T) => void,
) {
  const id = useId();
  const [focused, setFocused] = useState<T | null>(null);
  return {
    listProps: {
      role: "tablist" as const,
      onBlur(event: FocusEvent<HTMLElement>) {
        if (
          !(event.relatedTarget instanceof Node) ||
          !event.currentTarget.contains(event.relatedTarget)
        )
          setFocused(null);
      },
      onKeyDown(event: KeyboardEvent<HTMLElement>) {
        if (
          event.defaultPrevented ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.nativeEvent.isComposing ||
          event.nativeEvent.keyCode === 229
        )
          return;
        const list = event.currentTarget;
        const tabs = [
          ...list.querySelectorAll<HTMLButtonElement>(
            '[role="tab"]:not(:disabled)',
          ),
        ].filter((tab) => tab.closest('[role="tablist"]') === list);
        const position = tabs.indexOf(event.target as HTMLButtonElement);
        if (position < 0) return;
        const rtl = getComputedStyle(list).direction === "rtl";
        const move =
          event.key === "ArrowRight"
            ? rtl
              ? -1
              : 1
            : event.key === "ArrowLeft"
              ? rtl
                ? 1
                : -1
              : 0;
        const next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? tabs.length - 1
              : move
                ? (position + move + tabs.length) % tabs.length
                : -1;
        if (next < 0) return;
        event.preventDefault();
        tabs[next].focus();
      },
    },
    tabProps(tab: T) {
      return {
        id: `${id}-tab-${tab}`,
        type: "button" as const,
        role: "tab" as const,
        "aria-selected": selected === tab,
        "aria-controls": `${id}-panel-${tab}`,
        tabIndex: (focused ?? selected) === tab ? 0 : -1,
        onFocus: () => setFocused(tab),
        onClick: () => onSelect(tab),
      };
    },
    panelProps(tab: T) {
      return {
        id: `${id}-panel-${tab}`,
        role: "tabpanel" as const,
        "aria-labelledby": `${id}-tab-${tab}`,
        tabIndex: 0,
        hidden: selected !== tab,
      };
    },
  };
}
