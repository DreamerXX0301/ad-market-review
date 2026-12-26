import { Component, createRef, Suspense, useSyncExternalStore } from "react";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { recoverModule } from "./moduleRecovery";
import { Loading } from "./UI";

class LoadBoundary extends Component<
  { children: ReactNode; importFailed: (error: unknown) => boolean },
  { failed: boolean }
> {
  state = { failed: false };
  private alert = createRef<HTMLDivElement>();
  componentDidCatch(error: unknown) {
    if (this.props.importFailed(error)) {
      void recoverModule(() =>
        Boolean(this.alert.current?.getClientRects().length),
      );
    }
  }
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div ref={this.alert} className="error-box" role="alert">
        <p>页面暂时未能打开。请保留未保存的内容后重新加载。</p>
        <button className="btn" onClick={() => window.location.reload()}>
          重新加载页面
        </button>
      </div>
    ) : (
      this.props.children
    );
  }
}

// Each page/dialog owns its loading boundary. The shell and other retained
// pages keep their state while a module loads. Failed JS/CSS module requests
// can be cached by the browser. Rendering errors must never trigger a reload.
export function lazyView<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
): ComponentType<ComponentProps<T>> & { preload: () => Promise<void> } {
  // A selected route can start importing during bootstrap. Once the chunk
  // is ready, begin its reads without waiting for a Suspense retry.
  type Result = { View: ComponentType<ComponentProps<T>> } | { error: unknown };
  let result: Result | null = null;
  let pending: Promise<void> | undefined;
  const snapshot = () => result;
  function preload() {
    pending ??= Promise.resolve()
      .then(load)
      .then(
        (module) => {
          result = { View: module.default };
        },
        (error: unknown) => {
          result = { error };
        },
      );
    return pending;
  }
  function subscribe(notify: () => void) {
    if (result) return () => {};
    let mounted = true;
    void preload().then(() => {
      if (mounted) notify();
    });
    return () => {
      mounted = false;
    };
  }
  function Resolved(props: ComponentProps<T>) {
    const loaded = useSyncExternalStore(subscribe, snapshot, snapshot);
    if (!loaded) return <Loading />;
    if ("error" in loaded) throw loaded.error;
    return <loaded.View {...props} />;
  }
  function importFailed(error: unknown) {
    return result !== null && "error" in result && result.error === error;
  }
  function LazyView(props: ComponentProps<T>) {
    return (
      <LoadBoundary importFailed={importFailed}>
        <Suspense fallback={<Loading />}>
          <Resolved {...props} />
        </Suspense>
      </LoadBoundary>
    );
  }
  return Object.assign(LazyView, { preload });
}
