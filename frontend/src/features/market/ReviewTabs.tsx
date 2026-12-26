import { useLayoutEffect, useRef } from "react";
import type { LucideIcon } from "lucide-react";

type Tabs<K extends string> = Record<K, { name: string; icon: LucideIcon }>;

export default function ReviewTabs<K extends string>({
  tabs,
  value,
  change,
  archive,
  label,
}: {
  tabs: Tabs<K>;
  value: K;
  change: (key: K) => void;
  archive?: React.ReactNode;
  label: string;
}) {
  const selected = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = selected.current;
    const bar = button?.parentElement;
    if (!button || !bar) return;
    // Follow the selected chapter without scrolling the page or its dialog.
    const reveal = () => {
      const item = button.getBoundingClientRect();
      const viewport = bar.getBoundingClientRect();
      if (item.right > viewport.right)
        bar.scrollLeft += item.right - viewport.right;
      else if (item.left < viewport.left)
        bar.scrollLeft -= viewport.left - item.left;
    };
    reveal();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(reveal);
      observer.observe(bar);
      return () => observer.disconnect();
    }
  }, [value]);
  return (
    <div className="cycle-review-toolbar">
      <div className="cycle-review-nav" role="group" aria-label={label}>
        {(Object.keys(tabs) as K[]).map((key) => {
          const { icon: Icon, name } = tabs[key];
          return (
            <button
              key={key}
              ref={value === key ? selected : undefined}
              type="button"
              aria-pressed={value === key}
              onClick={() => change(key)}
            >
              <Icon size={16} aria-hidden />
              {name}
            </button>
          );
        })}
      </div>
      {archive}
    </div>
  );
}
