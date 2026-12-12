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
  return (
    <div className="cycle-review-toolbar">
      <div className="cycle-review-nav" role="group" aria-label={label}>
        {(Object.keys(tabs) as K[]).map((key) => {
          const { icon: Icon, name } = tabs[key];
          return (
            <button
              key={key}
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
