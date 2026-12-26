import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Loading } from "../../components/UI";
import { usePageActive } from "../../lib/api";
import {
  aiLaunchQuestion,
  readAILaunch,
  upgradeChatLocation,
} from "./aiNavigation";
import { inDesk } from "../desk/navigation";
import { useQuestions } from "../desk/aiQuestions";
import "./AIHub.css";

const AIWorkspace = lazy(() => import("./AIWorkspace"));

export default function AIHub({ onConfigure }: { onConfigure?: () => void }) {
  const active = usePageActive();
  const host = useRef<HTMLElement>(null);
  const [launch, setLaunch] = useState(() =>
    readAILaunch(window.location.hash),
  );
  const questions = useQuestions(launch, setLaunch);
  const desk = inDesk();
  const incoming = questions.incoming;
  useLayoutEffect(() => {
    if (!active) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (!host.current) return;
        const viewport = window.visualViewport;
        host.current.toggleAttribute(
          "data-small-screen",
          (viewport?.height ?? window.innerHeight) < 625,
        );
        const bottom =
          (viewport?.height ?? window.innerHeight) + (viewport?.offsetTop ?? 0);
        const dock = desk
          ? document.querySelector(".desk-dock")?.getBoundingClientRect()
          : null;
        const top = host.current.getBoundingClientRect().top + window.scrollY;
        const available =
          (dock?.height ? Math.min(bottom, dock.top) : bottom) -
          Math.max(0, top);
        const height = Math.max(160, Math.floor(available) - (desk ? 0 : 10));
        host.current.style.setProperty("--ai-hub-height", height + "px");
        host.current.toggleAttribute("data-compact", height < 470);
      });
    };
    const observer = new ResizeObserver(schedule);
    for (const element of document.querySelectorAll(
      ".topbar,.desk-dock,.desk-page-line,.readonly-preview-banner,.app-main > .page-container > :not(:has(.ui-ask-hub)),body > #local-validation-bar",
    ))
      observer.observe(element);
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [active, desk]);
  useEffect(() => {
    const followLink = (event: HashChangeEvent) => {
      const hash = new URL(event.newURL).hash;
      const next = readAILaunch(hash);
      // Returning through the sidebar must not discard a conversation or restart
      // its request. Only an explicit contextual/deep link changes the workspace.
      if (next.explicit) {
        const target = upgradeChatLocation(hash);
        if (
          window.location.hash.split("?")[0] === "#ai" &&
          window.location.hash !== target
        )
          window.history.replaceState(window.history.state, "", target);
        incoming.current(next);
      }
    };
    window.addEventListener("hashchange", followLink);
    return () => window.removeEventListener("hashchange", followLink);
  }, [desk, incoming]);
  return (
    <section
      className={desk ? "ui-ask-hub" : "ai-hub-page"}
      aria-label="AI 助手"
      data-active={active ? "" : undefined}
      ref={host}
    >
      <div className={desk ? undefined : "ai-hub-workspace"}>
        <Suspense fallback={<Loading />}>
          <AIWorkspace
            key={launch.key}
            kind={launch.kind}
            instrumentId={launch.instrumentId}
            reportId={launch.reportId}
            asOf={launch.asOf}
            marketScope={launch.marketScope}
            marketStage={launch.marketStage}
            origin={launch.origin}
            indexId={launch.indexId}
            indexPeriod={launch.indexPeriod}
            newsContext={launch.newsContext}
            initialQuestion={questions.initial ?? aiLaunchQuestion(launch)}
            questions={questions}
            desk={desk ? questions : undefined}
            onConfigure={onConfigure}
            allHistory
            pageRoute="ai"
            pageLaunchId={launch.launchId}
          />
        </Suspense>
      </div>
    </section>
  );
}
