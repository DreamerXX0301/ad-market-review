import { Component, Suspense, useSyncExternalStore } from "react";
import type { ComponentProps, ComponentType, ReactNode } from "react";
import { Loading } from "./UI";

class LoadBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="error-box" role="alert">
        <p>页面模块未能加载，重新加载页面后可重试。</p>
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
// can be cached by the browser, so recovery explicitly reloads the document.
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
  function LazyView(props: ComponentProps<T>) {
    return (
      <LoadBoundary>
        <Suspense fallback={<Loading />}>
          <Resolved {...props} />
        </Suspense>
      </LoadBoundary>
    );
  }
  return Object.assign(LazyView, { preload });
}
