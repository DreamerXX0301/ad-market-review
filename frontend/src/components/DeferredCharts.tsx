import { lazyView } from "./LazyView";

// List and editor pages can render without downloading the stock drawer and
// chart engine. All consumers still share the same chart module and registry.
export const CandleChart = lazyView(() =>
  import("./Charts").then(({ CandleChart }) => ({ default: CandleChart })),
);

export const EChart = lazyView(() =>
  import("./Charts").then(({ EChart }) => ({ default: EChart })),
);
