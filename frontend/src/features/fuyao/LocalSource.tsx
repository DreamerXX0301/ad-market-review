import { RefreshCw } from "lucide-react";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  type ReactNode,
} from "react";
import { hosted } from "../../lib/deployment";
import { context, type Scope } from "./review";
import useReview from "./useReview";
import "./LocalSource.css";

export type Read = ReturnType<typeof useReview>;
type Contents = { children: (read: Read) => ReactNode; updated?: () => void };
type Props = Contents & {
  scope: Scope;
  symbol?: string;
  date?: string;
  section?: string;
};

type Selection = { params: Record<string, string> };
const Shared = createContext<(Selection & { read: Read }) | null>(null);

function Provider({ params, children }: Selection & { children: ReactNode }) {
  const read = useReview(params);
  return <Shared.Provider value={{ params, read }}>{children}</Shared.Provider>;
}

// Sibling readers use one request and the same revision after a manual update.
// Keep normal page content mounted while the optional source is loading or unavailable.
export function SharedSource({
  scope,
  symbol,
  children,
}: {
  scope: "current" | "feed";
  symbol?: string;
  children: ReactNode;
}) {
  const params = context(scope, undefined, symbol);
  if (hosted || !params) return <>{children}</>;
  return (
    <Provider key={JSON.stringify(params)} params={params}>
      {children}
    </Provider>
  );
}

function Load(props: Contents & Selection) {
  const read = useReview(props.params);
  return <Present {...props} read={read} />;
}

function Present({
  params,
  children,
  updated,
  read,
}: Contents & Selection & { read: Read }) {
  const last = useRef<string | null | undefined>(undefined);
  const rev = read.data?.revision;
  useEffect(() => {
    if (rev === undefined) return;
    if (last.current !== undefined && last.current !== rev) updated?.();
    last.current = rev;
  }, [rev, updated]);
  if (!read.data && !read.error) return null;
  if (!read.data)
    return (
      <div className="source-note" role="status">
        {read.error}
        <button type="button" onClick={read.reload}>
          重读本机
        </button>
      </div>
    );
  if (
    read.data.scope !== params.scope ||
    (read.data.date || "") !== (params.date || "") ||
    (read.data.instrument_id || "") !== (params.instrument_id || "")
  )
    return null;
  return <>{children(read)}</>;
}

export function LocalSource({ scope, date, symbol, section, ...rest }: Props) {
  const shared = useContext(Shared);
  if (hosted) return null;
  const params = context(scope, date, symbol, section);
  if (!params) return null;
  if (
    shared &&
    shared.params.scope === scope &&
    shared.params.instrument_id === params.instrument_id
  )
    return <Present read={shared.read} params={params} {...rest} />;
  // A change of ticker/day also discards any pending UI state or expanded row.
  return <Load key={JSON.stringify(params)} params={params} {...rest} />;
}

export function Collect({
  read,
  action,
  item,
  codes,
  children,
  title,
}: {
  read: Read;
  action: string;
  item?: string;
  codes?: string[];
  children: ReactNode;
  title?: string;
}) {
  return (
    <button
      type="button"
      className="source-action"
      disabled={read.disabled}
      title={
        read.data?.blocked ||
        title ||
        "仅点击时由本机任务查询同花顺，使用接口额度"
      }
      onClick={() => void read.run(action, item, codes)}
    >
      {!item && <RefreshCw size={12} aria-hidden="true" />}
      {children}
    </button>
  );
}

export function State({ read, parts }: { read: Read; parts: string[] }) {
  const { busy, task, paused, problem, error, data, sending } = read;
  const failures = parts
    .map((k) => data?.failures?.[k]?.reason)
    .filter(Boolean);
  const messages = Array.from(
    new Set(
      [problem, error, ...(data?.warnings || []), ...failures].filter(Boolean),
    ),
  );
  if (!busy && !messages.length) return null;
  return (
    <div className="source-note" role="status">
      {messages.map((m) => (
        <span key={m}>{m}</span>
      ))}
      {busy && (
        <>
          <span>
            {paused
              ? "已暂停"
              : task?.status === "running"
                ? "正在核验…"
                : sending
                  ? "正在提交…"
                  : "等待采集…"}
          </span>
          {task && (
            <>
              <button
                type="button"
                disabled={sending}
                onClick={() => void read.change(paused ? "resume" : "pause")}
              >
                {paused ? "继续" : "暂停"}
              </button>
              <button
                type="button"
                disabled={sending}
                onClick={() => void read.change("cancel")}
              >
                取消
              </button>
            </>
          )}
        </>
      )}
    </div>
  );
}
