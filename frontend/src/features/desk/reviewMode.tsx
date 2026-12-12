import { createContext, useContext, useState, type ReactNode } from "react";
import "./ReviewMode.css";

const key = "desk.review-mode.v1";
const ReviewMode = createContext({
  quick: false,
  select: (_quick: boolean) => {},
});
export function useReviewMode() {
  return useContext(ReviewMode);
}
export function ReviewModeProvider({ children }: { children: ReactNode }) {
  const [quick, setQuick] = useState(() => {
    try {
      return window.localStorage.getItem(key) !== "full";
    } catch {
      return true;
    }
  });
  const select = (next: boolean) => {
    setQuick(next);
    try {
      window.localStorage.setItem(key, next ? "quick" : "full");
    } catch {
      /* 存储受限时仅在本页生效。 */
    }
  };
  return (
    <ReviewMode.Provider value={{ quick, select }}>
      {children}
    </ReviewMode.Provider>
  );
}
export function ReviewModePicker() {
  const { quick, select } = useReviewMode();
  return (
    <div className="desk-review-mode" role="group" aria-label="复盘详略">
      <button
        type="button"
        aria-pressed={quick}
        onClick={() => select(true)}
        title="聚焦这一档的变化和主线"
      >
        速览
      </button>
      <button
        type="button"
        aria-pressed={!quick}
        onClick={() => select(false)}
        title="展开全部面板和核对入口"
      >
        完整
      </button>
    </div>
  );
}
