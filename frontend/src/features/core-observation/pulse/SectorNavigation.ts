import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { Repeat2 } from "lucide-react";
import { marketTool, toolLink } from "./routes";

// Sibling pages share the dated sectors route. Keep the base router, visited
// page cache and data subscriptions keyed by that route, but separate scroll and selection.
export const rotationTab = { id: "rotation", name: "热点轮动", icon: Repeat2 };
export function sectorTabs<T>(items: T[], key: (x: T) => string, rotation: T) {
  return items.flatMap((item) =>
    key(item) === "sectors" ? [item, rotation] : [item],
  );
}

type Category = "industry" | "concept";
export const SectorScope = createContext<{ current: Category } | null>(null);
export function useSectorScope(kind: Category) {
  const scope = useContext(SectorScope);
  useLayoutEffect(() => {
    if (scope) scope.current = kind;
  }, [kind, scope]);
}

function subscribe(update: () => void) {
  window.addEventListener("hashchange", update);
  return () => window.removeEventListener("hashchange", update);
}
const isRotation = () => marketTool(window.location.hash) === "rotation";
export function useMarketNavigation(
  route: string,
  date: string,
  fixed: boolean,
  onNavigate: (id: string) => void,
) {
  const scope = useRef<Category>("concept");
  const rotation = useSyncExternalStore(subscribe, isRotation, () => false);
  const page = route === "sectors" && rotation ? "rotation" : route;
  function navigate(id: string) {
    if (id === "rotation") {
      window.location.hash = toolLink("rotation", fixed ? date : undefined, {
        scope: scope.current,
      });
    } else if (id === "sectors" && page === "rotation") {
      window.location.hash =
        "#sectors" + (fixed && date ? "?date=" + date : "");
    } else onNavigate(id);
  }
  return { page, scope, navigate };
}
