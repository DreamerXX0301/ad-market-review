import { useLayoutEffect, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronLeft } from "lucide-react";
import { lazyView } from "../../components/LazyView";
import { ApiPageActivity, usePageActive } from "../../lib/api";
import { hashParts, marketTool, returnTarget } from "./pulse/routes";
const Pulse = lazyView(() => import("./pulse/Pulse"));
type Props = {
  route: string;
  date: string;
  fixed: boolean;
  onDate: (day: string | null) => void;
  children: ReactNode;
};
// Retain the original list and its filters while a market tool is open. Paused pages do not poll.
export default function MarketToolHost({
  route,
  date,
  fixed,
  onDate,
  children,
}: Props) {
  const active = usePageActive();
  const [hash, read] = useState(() => location.hash);
  useLayoutEffect(() => {
    const enter = () => {
      if (hashParts(location.hash).route === route) read(location.hash);
    };
    enter();
    window.addEventListener("hashchange", enter);
    return () => window.removeEventListener("hashchange", enter);
  }, [route]);
  const { q, route: locationRoute } = hashParts(hash);
  const page = route === locationRoute ? marketTool(hash) : null;
  const back = returnTarget(q.get("back") || "");
  const home = "#" + route + (fixed ? "?date=" + date : "");
  const index = back.startsWith("#core-observation");
  const nested = page === "replay";
  const returning = back && (index || back.startsWith("#intraday"));
  return (
    <>
      <div
        hidden={!!page}
        className="cp-source-page"
        style={page ? { display: "none" } : { display: "contents" }}
      >
        <ApiPageActivity.Provider value={active && !page}>
          {children}
        </ApiPageActivity.Provider>
      </div>
      {page && (
        <div className="cp-root cp-tool-host">
          {(nested || returning) && (
            <nav className="cp-tool-nav" aria-label="复盘工具导航">
              {nested && (
                <>
                  <a href={home}>
                    <ChevronLeft size={16} />
                    盘面总览
                  </a>
                  <span>/</span>
                  <strong>大盘回顾</strong>
                </>
              )}
              {returning && (
                <a href={back} className="cp-tool-back">
                  <ArrowLeft size={15} />
                  返回{index ? "核心观察" : "盘中观察"}
                </a>
              )}
            </nav>
          )}
          <Pulse
            page={page}
            date={date}
            fixedDate={fixed}
            onDate={onDate}
            market
          />
        </div>
      )}
    </>
  );
}
