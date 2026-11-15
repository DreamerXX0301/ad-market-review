import { useEffect, useLayoutEffect, useRef } from "react";
import * as echarts from "echarts/core";
import type { EChartsOption } from "echarts";
import { CanvasRenderer } from "echarts/renderers";
import {
  hasChartView,
  matchingChartView,
  retainChartView,
} from "./chartRetainedView";
import { useWorkspacePageVisible } from "./workspacePageVisibility";

echarts.use([CanvasRenderer]);

export function EChart({
  option,
  height = 300,
  className = "",
  onReady,
}: {
  option: EChartsOption;
  height?: number;
  className?: string;
  onReady?: (chart: echarts.ECharts) => void;
}) {
  const visible = useWorkspacePageVisible();
  const dom = useRef<HTMLDivElement>(null),
    chart = useRef<echarts.ECharts | null>(null);
  const latest = useRef({ visible, onReady });
  const displayed = useRef<EChartsOption | null>(null);
  const savedView = useRef<ReturnType<typeof retainChartView> | null>(null);
  useLayoutEffect(() => {
    latest.current = { visible, onReady };
  }, [visible, onReady]);
  useEffect(() => {
    const node = dom.current;
    if (!visible || !node) return;
    const instance = echarts.init(node, undefined, {
      renderer: "canvas",
    });
    chart.current = instance;
    latest.current.onReady?.(instance);
    const observer = new ResizeObserver(() => {
      if (!instance.isDisposed() && node.clientWidth && node.clientHeight)
        instance.resize();
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      const option = displayed.current;
      if (!latest.current.visible && option && hasChartView(option))
        savedView.current = retainChartView(option, instance.getOption());
      instance.dispose();
      chart.current = null;
      displayed.current = null;
    };
  }, [visible]);
  useEffect(() => {
    const instance = chart.current;
    if (!visible || !instance) return;
    instance.setOption(option, { notMerge: true });
    const view = matchingChartView(savedView.current, option);
    savedView.current = null;
    displayed.current = option;
    if (view?.legend.some((legend) => legend.selected))
      instance.setOption({ legend: view.legend }, { silent: true });
    view?.zoom.forEach((zoom, dataZoomIndex) => {
      if (zoom)
        instance.dispatchAction(
          { type: "dataZoom", dataZoomIndex, ...zoom },
          { silent: true },
        );
    });
  }, [visible, option]);
  return (
    <div ref={dom} className={className} style={{ height, width: "100%" }} />
  );
}
