import {
  CircleHelp,
  CircleAlert,
  Info,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import type { ReactNode } from "react";
import type { CoreTone } from "./coreObservationPresentation";

const icons = {
  positive: TrendingUp,
  negative: TrendingDown,
  caution: CircleAlert,
  unknown: CircleHelp,
  info: Info,
};

/** Color follows an explicit server state/field, never a price parsed from prose. */
export function CoreStatusMark({
  tone,
  children,
  title,
}: {
  tone: CoreTone;
  children: ReactNode;
  title?: string;
}) {
  const Icon = icons[tone];
  return (
    <span className="core-status-mark" data-tone={tone} title={title}>
      <Icon size={12} aria-hidden="true" />
      {children}
    </span>
  );
}

/** Emphasize quoted numbers without changing, interpreting or calculating them. */
export function CoreSemanticText({
  value,
  tone = "info",
}: {
  value: string;
  tone?: CoreTone;
}) {
  const pattern =
    /([+-]?\d+(?:\.\d+)?%|[+-]?\d+\.\d+(?:元)?|\d+(?:元|次|连板))/g;
  return (
    <>
      {value.split(pattern).map((part, index) =>
        index % 2 ? (
          <strong className="core-key-number" data-tone={tone} key={index}>
            {part}
          </strong>
        ) : (
          part
        ),
      )}
    </>
  );
}
