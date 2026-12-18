import {
  Fragment,
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { HTMLAttributes, ReactNode, ReactPortal } from "react";
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Inbox,
  LoaderCircle,
  RefreshCw,
  X,
  XCircle,
} from "lucide-react";
import {
  amount,
  num,
  percent,
  tone,
  textValue,
  label,
  statusText,
} from "../lib/format";
import type { Row } from "../lib/api";
import { usePageActive } from "../lib/api";
import { isHiddenIndicatorField } from "../lib/indicatorVisibility";
import { isSortValue, sortTableRows } from "./tableSort";
import type { SortValue, TableSort } from "./tableSort";
import { availableSortLevels, sortTableRowsByLevels } from "./multiTableSort";
import MultiSortControls from "./MultiSortControls";
import {
  canRestoreModalFocus,
  keepModalToastSpace,
  modalContains,
  modalLayers,
  modalTabStops,
} from "./modalLayers";
import { ModalParentContext } from "./modalPortalOwner";
import CopyStockCode from "./CopyStockCode";
import {
  useWorkspacePageVisible,
  useWorkspaceTableScroll,
} from "./workspacePageVisibility";
export const ToastContext = createContext<
  (message: string, kind?: "success" | "error") => void
>(() => {});
export const useToast = () => useContext(ToastContext);
// Keep the notification callback stable as the top dialog attaches or detaches.
const ToastSlot = createContext<{
  slot: HTMLDivElement | null;
  setSlot: (node: HTMLDivElement | null) => void;
} | null>(null);

export function ToastProvider({
  notify,
  children,
}: {
  notify: ReturnType<typeof useToast>;
  children: ReactNode;
}) {
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const placement = useMemo(() => ({ slot, setSlot }), [slot]);
  useEffect(() => {
    if (slot) return keepModalToastSpace(slot);
  }, [slot]);
  return (
    <ToastContext.Provider value={notify}>
      <ToastSlot.Provider value={placement}>{children}</ToastSlot.Provider>
    </ToastContext.Provider>
  );
}

function keepDialogFocus(node: HTMLDivElement | null) {
  if (!node) return;
  return () => {
    // The close button may have focus when the message expires or is dismissed.
    if (node.contains(document.activeElement))
      node.closest<HTMLElement>('.modal[aria-modal="true"]')?.focus({
        preventScroll: true,
      });
  };
}

export function Toast({
  createPortal,
  kind,
  message,
  dismiss,
}: {
  // The app owns the browser renderer so unrelated SSR views stay DOM-free.
  createPortal: (notice: ReactNode, slot: HTMLDivElement) => ReactPortal;
  kind: string;
  message: string;
  dismiss: () => void;
}) {
  const slot = useContext(ToastSlot)?.slot;
  const notice = (
    <div className={"toast " + kind} ref={keepDialogFocus}>
      {kind === "error" ? <XCircle size={18} /> : <CheckCircle2 size={18} />}
      <span
        role={kind === "error" ? "alert" : "status"}
        tabIndex={slot && kind === "error" ? 0 : undefined}
      >
        {message}
      </span>
      <button
        type="button"
        className="icon-btn"
        aria-label="关闭消息"
        onClick={dismiss}
      >
        <X size={14} />
      </button>
    </div>
  );
  return slot ? createPortal(notice, slot) : notice;
}

export const STOCK_DRAWER_VISIBILITY_EVENT =
  "workbench-stock-drawer-visibility";
export function Spinner() {
  return <LoaderCircle className="spin" size={17} />;
}
export function Badge({
  children,
  tone: color = "neutral",
}: {
  children: ReactNode;
  tone?: string;
}) {
  return <span className={"badge " + color}>{children}</span>;
}
export function Status({ value }: { value: any }) {
  return (
    <Badge
      tone={
        ["failed", "rejected", "permission_denied"].includes(value)
          ? "danger"
          : [
                "completed",
                "success",
                "succeeded",
                "no_change",
                "ready",
                "available",
                "filled",
                "matched",
                "tracking",
              ].includes(value)
            ? "good"
            : [
                  "running",
                  "queued",
                  "paused",
                  "partial",
                  "unknown",
                  "unverified",
                ].includes(value)
              ? "warn"
              : "neutral"
      }
    >
      {statusText[value] || value || "未知"}
    </Badge>
  );
}
export function Empty({
  title = "暂无数据",
  description = "完成数据初始化后，这里会显示实际结果。",
  action,
}: {
  title?: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="empty">
      <Inbox size={29} />
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
    </div>
  );
}
export function ErrorBox({
  message,
  retry,
}: {
  message: string;
  retry?: () => void;
}) {
  return (
    <div className="error-box">
      <AlertCircle size={18} aria-hidden="true" />
      <div role="alert">
        <strong>请求未完成</strong>
        <p>{message}</p>
      </div>
      {retry && (
        <button type="button" onClick={retry} className="btn small">
          <RefreshCw size={13} />
          重试
        </button>
      )}
    </div>
  );
}
export function Loading() {
  return (
    <div className="loading" role="status">
      <span aria-hidden="true">
        <Spinner />
      </span>
      正在读取实际数据…
    </div>
  );
}
export function Panel({
  title,
  subtitle,
  actions,
  children,
  className = "",
}: {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={"panel " + className}>
      {(title || actions) && (
        <div className="panel-head">
          <div>
            <h2>{title}</h2>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <div className="panel-actions">{actions}</div>
        </div>
      )}
      {children}
    </section>
  );
}
export function Warning({ children }: { children: ReactNode }) {
  return (
    <div className="notice">
      <AlertCircle size={15} />
      <div>{children}</div>
    </div>
  );
}
export function Warnings({ items }: { items: any }) {
  if (!items) return null;
  const values = Array.isArray(items) ? items : [items];
  return (
    <>
      {values.filter(Boolean).map((x: any, i: number) => (
        <Warning key={i}>
          {typeof x === "object"
            ? x.message || x.reason || JSON.stringify(x)
            : x}
        </Warning>
      ))}
    </>
  );
}
export function Stat({
  label: caption,
  value,
  sub,
  className = "",
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  className?: string;
}) {
  return (
    <div className={"stat " + className}>
      <span className="stat-label">{caption}</span>
      <strong>{value}</strong>
      {sub && <span className="stat-sub">{sub}</span>}
    </div>
  );
}
export function Modal({
  title,
  actions,
  children,
  onClose,
  wide = false,
  escapeUnderStock = false,
  closeDisabled = false,
}: {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
  onClose: () => void;
  wide?: boolean;
  escapeUnderStock?: boolean;
  closeDisabled?: boolean;
}) {
  const parentLayer = useContext(ModalParentContext);
  const active = usePageActive();
  const layerId = useId();
  const modalRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const lastFocus = useRef<HTMLElement>(null);
  const [opener] = useState(() =>
    typeof document !== "undefined" &&
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null,
  );
  const [topLayer, setTopLayer] = useState<string | null>(modalLayers.top);
  const toastSlot = useContext(ToastSlot)?.setSlot;
  const ownsLayer = active && topLayer === layerId;
  const [stockDrawerOpen, setStockDrawerOpen] = useState(
    () =>
      escapeUnderStock &&
      typeof document !== "undefined" &&
      !!document.querySelector(".stock-drawer"),
  );
  const interactive = active && !stockDrawerOpen;
  const interactiveRef = useRef(interactive);
  interactiveRef.current = interactive;
  // A mounted child must own the first keystroke, before aria-modal updates.
  // An escapeUnderStock dialog keeps its state, but yields the stack entirely.
  useLayoutEffect(() => {
    if (!interactive) return;
    const unsubscribe = modalLayers.subscribe(() =>
      setTopLayer(modalLayers.top()),
    );
    const remove = modalLayers.register(layerId, parentLayer);
    const originDrawer = opener?.closest(".stock-drawer");
    return () => {
      unsubscribe();
      remove();
      const restore = () => {
        // A StrictMode replay or a replacement layer already owns focus.
        if (
          !interactiveRef.current ||
          modalLayers.has(layerId) ||
          (originDrawer && !originDrawer.isConnected)
        )
          return;
        const currentId = modalLayers.top();
        const current = currentId
          ? ([
              ...document.querySelectorAll<HTMLElement>("[data-modal-layer]"),
            ].find((node) => node.dataset.modalLayer === currentId) ?? null)
          : null;
        const drawer = document.querySelector<HTMLElement>(".stock-drawer");
        const scope = current ?? drawer;
        if ((currentId && !current) || (scope && !canRestoreModalFocus(scope)))
          return;
        // A directory link or a newly opened page may have set a deliberate
        // focus target while this layer was closing. Leave that focus intact.
        if (
          !scope &&
          document.activeElement !== document.body &&
          document.activeElement !== opener &&
          canRestoreModalFocus(document.activeElement as HTMLElement | null)
        )
          return;
        if (opener !== document.body && canRestoreModalFocus(opener, scope)) {
          opener?.focus({ preventScroll: true });
        } else if (
          scope &&
          !modalContains(scope, currentId, document.activeElement)
        ) {
          (modalTabStops(scope, currentId)[0] ?? scope).focus({
            preventScroll: true,
          });
        } else if (
          !scope &&
          (document.activeElement === document.body ||
            !canRestoreModalFocus(document.activeElement as HTMLElement | null))
        ) {
          const main = document.querySelector<HTMLElement>("main");
          if (!main) return;
          const prior = main.getAttribute("tabindex");
          main.tabIndex = -1;
          main.focus({ preventScroll: true });
          if (prior === null) main.removeAttribute("tabindex");
          else main.setAttribute("tabindex", prior);
        }
      };
      // Keep the browser's next Tab in sequence. The drawer itself handles
      // cross-page handoff after paint if it unmounts along with this child.
      if (originDrawer) queueMicrotask(restore);
      else requestAnimationFrame(restore);
    };
  }, [interactive, layerId, opener, parentLayer]);
  useLayoutEffect(() => {
    const root = modalRef.current;
    if (
      interactive &&
      root &&
      topLayer === layerId &&
      !modalContains(root, layerId, document.activeElement)
    ) {
      const last = lastFocus.current;
      const close = closeRef.current;
      const target =
        canRestoreModalFocus(last) && modalContains(root, layerId, last)
          ? last
          : canRestoreModalFocus(close)
            ? close
            : root;
      target?.focus({ preventScroll: true });
    }
  }, [interactive, topLayer, layerId]);
  useEffect(() => {
    if (!active) return;
    if (!escapeUnderStock) {
      setStockDrawerOpen(false);
      return;
    }
    setStockDrawerOpen(!!document.querySelector(".stock-drawer"));
    const changed = (event: Event) =>
      setStockDrawerOpen((event as CustomEvent<{ open: boolean }>).detail.open);
    window.addEventListener(STOCK_DRAWER_VISIBILITY_EVENT, changed);
    return () =>
      window.removeEventListener(STOCK_DRAWER_VISIBILITY_EVENT, changed);
  }, [active, escapeUnderStock]);
  useLayoutEffect(() => {
    if (!interactive) return;
    const focusInside = (e: FocusEvent) => {
      const root = modalRef.current;
      if (!root || !interactiveRef.current || modalLayers.top() !== layerId)
        return;
      if (modalContains(root, layerId, e.target)) {
        if (e.target instanceof HTMLElement) lastFocus.current = e.target;
        return;
      }
      const last = lastFocus.current;
      (canRestoreModalFocus(last) && modalContains(root, layerId, last)
        ? last
        : (modalTabStops(root, layerId)[0] ?? root)
      )?.focus({ preventScroll: true });
    };
    const f = (e: KeyboardEvent) => {
      if (
        (e.key !== "Tab" && e.key !== "Escape") ||
        (e.key === "Escape" && e.repeat) ||
        !interactiveRef.current ||
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        !modalLayers.isTopForEvent(layerId, e)
      )
        return;
      if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const root = modalRef.current;
        if (!root) return;
        const stops = modalTabStops(root, layerId);
        const active = stops.indexOf(document.activeElement as HTMLElement);
        const next = e.shiftKey
          ? active <= 0
            ? stops.length - 1
            : active - 1
          : (active + 1) % stops.length;
        e.preventDefault();
        (stops[next] ?? root).focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!closeDisabled) onClose();
      }
    };
    // Portaled pickers and local comboboxes handle their own keys first.
    document.addEventListener("focusin", focusInside);
    document.addEventListener("keydown", f);
    return () => {
      document.removeEventListener("focusin", focusInside);
      document.removeEventListener("keydown", f);
    };
  }, [interactive, closeDisabled, onClose, layerId]);
  return (
    <ModalParentContext.Provider value={layerId}>
      <div
        className="modal-backdrop"
        hidden={escapeUnderStock && stockDrawerOpen}
        style={
          // The backdrop's display:flex rule otherwise overrides the browser's hidden style.
          escapeUnderStock && stockDrawerOpen ? { display: "none" } : undefined
        }
        onMouseDown={(e) => {
          if (
            interactive &&
            !closeDisabled &&
            e.target === e.currentTarget &&
            modalLayers.isTopForEvent(layerId, e.nativeEvent)
          ) {
            // The backdrop is removed on mousedown. Its default action would
            // otherwise blur the opener just restored by the drawer.
            e.preventDefault();
            onClose();
          }
        }}
      >
        <div
          ref={modalRef}
          data-modal-layer={layerId}
          role="dialog"
          tabIndex={-1}
          aria-modal={(ownsLayer && !stockDrawerOpen) || undefined}
          aria-hidden={!active || stockDrawerOpen || undefined}
          inert={!active || stockDrawerOpen || undefined}
          aria-label={title}
          className={"modal " + (wide ? "wide" : "")}
        >
          <div className="modal-title">
            <h2>{title}</h2>
            {actions && <div className="modal-title-actions">{actions}</div>}
            <button
              ref={closeRef}
              className="icon-btn"
              aria-label="关闭"
              disabled={closeDisabled}
              onClick={() => {
                if (
                  modalLayers.top() === layerId &&
                  !(escapeUnderStock && stockDrawerOpen)
                )
                  onClose();
              }}
            >
              <X size={20} />
            </button>
          </div>
          {ownsLayer && !stockDrawerOpen && toastSlot && (
            <div className="modal-toast" ref={toastSlot} />
          )}
          {children}
        </div>
      </div>
    </ModalParentContext.Provider>
  );
}
export type Column = {
  key: string;
  title?: ReactNode;
  description?: string;
  render?: (value: any, row: Row, index: number) => ReactNode;
  align?: string;
  sortable?: boolean;
  sortValue?: (row: Row) => SortValue;
};
export function Cell({ field, value }: { field: string; value: any }) {
  if (isHiddenIndicatorField(field)) return null;
  if (value == null) return <span className="muted">—</span>;
  if (field === "status" || field === "decision")
    return <Status value={value} />;
  if (
    field.includes("pct") ||
    field === "turnover_rate" ||
    field === "return_30d" ||
    ["total_return", "annual_return", "win_rate", "max_drawdown"].includes(
      field,
    )
  )
    return <span className={tone(value)}>{percent(value)}</span>;
  if (
    [
      "amount",
      "net_inflow",
      "net_pnl",
      "pnl",
      "final_equity",
      "market_value",
      "seal_money",
      "fees",
      "fee",
      "total_fees",
      "initial_cash",
      "equity",
    ].includes(field)
  )
    return (
      <span
        className={field === "net_pnl" || field === "pnl" ? tone(value) : ""}
      >
        {amount(value)}
      </span>
    );
  if (field === "topics" || field === "risk_labels" || field === "topic_names")
    return (
      <div className="tags">
        {(Array.isArray(value) ? value : [value])
          .slice(0, 4)
          .map((v: any, i: number) => (
            <Badge key={i} tone={field === "risk_labels" ? "warn" : "neutral"}>
              {textValue(v)}
            </Badge>
          ))}
      </div>
    );
  return (
    <>
      {typeof value === "number"
        ? num(value, Number.isInteger(value) ? 0 : 2)
        : textValue(value)}
    </>
  );
}
export function Table({
  rows: inputRows,
  columns: inputColumns,
  onStock,
  onStockNavigate,
  showStockCode = false,
  emptyTitle = "暂无记录",
  emptyDescription,
  emptyAction,
  pageSize = 15,
  selection,
  onSelect,
  rowKey,
  sorting = "auto",
  initialSort,
  multiSort = false,
  multiDefaultSort = [],
  renderExpandedRow,
  rowProps,
  rowJump,
}: {
  rows: Row[];
  columns: Column[];
  onStock?: (id: string) => void;
  /** Optional stock browsing uses the filtered/sorted list before pagination. */
  onStockNavigate?: (id: string, orderedRows: Row[], clickedRow: Row) => void;
  showStockCode?: boolean;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  pageSize?: number;
  selection?: Set<string>;
  onSelect?: (id: string) => void;
  rowKey?: string;
  /** external: the caller already sorts the full server-side result. */
  sorting?: "auto" | "local" | "external" | "none";
  initialSort?: TableSort;
  /** Opt-in client sorting across all loaded rows, before pagination. */
  multiSort?: boolean;
  multiDefaultSort?: TableSort[];
  /** Extra content for visible parent rows only; never enters sorting or pagination. */
  renderExpandedRow?: (row: Row, orderedRows: Row[]) => ReactNode;
  /** Optional attributes and interactions for data rows, excluding expanded content. */
  rowProps?: (row: Row) => HTMLAttributes<HTMLTableRowElement>;
  /** A fresh request locates the first matching instrument under the active sort. */
  rowJump?: { instrumentId: string };
}) {
  const pageVisible = useWorkspacePageVisible();
  const rows = useMemo(
    () => inputRows.filter((row) => !isHiddenIndicatorField(row.field)),
    [inputRows],
  );
  const columns = useMemo(
    () => inputColumns.filter((column) => !isHiddenIndicatorField(column.key)),
    [inputColumns],
  );
  const [page, setPage] = useState(0);
  const lastJump = useRef<typeof rowJump>(undefined);
  const jumpRow = useRef<HTMLTableRowElement>(null);
  const [sort, setSort] = useState<TableSort | null>(initialSort ?? null);
  const [sortLevels, setSortLevels] = useState<TableSort[]>(() => [
    ...multiDefaultSort,
  ]);
  const plainColumns = columns.every(
    (column) =>
      !column.render &&
      (column.title == null ||
        ["string", "number"].includes(typeof column.title)),
  );
  const display =
    pageVisible || !!renderExpandedRow || !!rowProps || !plainColumns;
  const scroll = useWorkspaceTableScroll(display && rows.length > 0);
  const uniqueKeys = useMemo(() => {
    const keys = new Map<unknown, number>();
    if (rowKey)
      for (const row of rows) {
        const key = row[rowKey];
        if ((typeof key === "string" && key !== "") || Number.isFinite(key))
          keys.set(key, (keys.get(key) || 0) + 1);
      }
    return keys;
  }, [rows, rowKey]);
  const customHeadings = columns.some(
    (column) =>
      column.title != null &&
      !["string", "number"].includes(typeof column.title),
  );
  const localSorting =
    sorting === "local" || (sorting === "auto" && !customHeadings);
  const sortableColumns = useMemo(
    () =>
      localSorting
        ? columns.filter(
            (column) =>
              column.sortable !== false &&
              !["actions", "action", "checks", "evidence"].includes(
                column.key,
              ) &&
              (column.title == null ||
                ["string", "number"].includes(typeof column.title)) &&
              (column.sortValue != null ||
                column.sortable === true ||
                (rows.some((row) => row[column.key] != null) &&
                  rows.every((row) => isSortValue(row[column.key])))),
          )
        : [],
    [columns, localSorting, rows],
  );
  const sortable = (column: Column) => sortableColumns.includes(column);
  const sortColumn = columns.find((column) => column.key === sort?.key);
  const sortChoices = useMemo(
    () => (multiSort ? sortableColumns : []),
    [multiSort, sortableColumns],
  );
  const activeLevels = useMemo(
    () =>
      availableSortLevels(
        sortLevels,
        sortChoices.map((column) => column.key),
      ),
    [sortLevels, sortChoices],
  );
  const activeSorts = multiSort ? activeLevels : sort ? [sort] : [];
  const sortSignature = activeSorts
    .map((level) => `${level.key}:${level.order}`)
    .join("|");
  const sorted = useMemo(() => {
    if (multiSort && localSorting) {
      const sortColumns = new Map(
        sortChoices.map((column) => [column.key, column]),
      );
      return sortTableRowsByLevels(
        rows,
        activeLevels,
        (row, key) => {
          const column = sortColumns.get(key)!;
          return column.sortValue ? column.sortValue(row) : row[key];
        },
        (row) =>
          [
            row.instrument_id || row.topic_code || row.name || "",
            row[rowKey || "round_id"] || row.event_id || "",
          ].join("\u0000"),
      );
    }
    return sort && sortColumn && sortableColumns.includes(sortColumn)
      ? sortTableRows(rows, sort, (row) =>
          sortColumn.sortValue
            ? sortColumn.sortValue(row)
            : row[sortColumn.key],
        )
      : rows;
  }, [
    rows,
    multiSort,
    localSorting,
    sortChoices,
    activeLevels,
    sort,
    sortColumn,
    sortableColumns,
    rowKey,
  ]);
  const rowSignature = useMemo(
    () =>
      rows
        .map(
          (r, i) =>
            String(
              r[rowKey || "instrument_id"] ||
                r.round_id ||
                r.event_id ||
                r.topic_id ||
                r.order_id ||
                r.field ||
                r.name ||
                i,
            ) +
            ":" +
            String(r.business_date || r.date || r.entry_date || ""),
        )
        .join("|"),
    [rows, rowKey],
  );
  useEffect(() => setPage(0), [rowSignature, sortSignature]);
  const jumpIndex = rowJump
    ? sorted.findIndex((row) => row.instrument_id === rowJump.instrumentId)
    : -1;
  const pendingJump = rowJump !== lastJump.current && jumpIndex >= 0;
  const safePage = pendingJump
    ? Math.floor(jumpIndex / pageSize)
    : Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1));
  const start = safePage * pageSize,
    part = sorted.slice(start, start + pageSize);
  useEffect(() => {
    if (!display || !rowJump || rowJump === lastJump.current) return;
    lastJump.current = rowJump;
    const target = jumpRow.current;
    if (!target) return;
    setPage(safePage);
    target.focus({ preventScroll: true });
    target.scrollIntoView({ block: "center", inline: "nearest" });
  }, [display, rowJump, safePage]);
  if (!display) return null;
  if (!rows.length)
    return (
      <Empty
        title={emptyTitle}
        description={emptyDescription}
        action={emptyAction}
      />
    );
  return (
    <>
      {multiSort && localSorting && (
        <MultiSortControls
          levels={activeLevels}
          choices={sortChoices.map((column) => ({
            key: column.key,
            label: String(column.title || label[column.key] || column.key),
          }))}
          onChange={(levels) => {
            setSortLevels(levels);
            setPage(0);
          }}
          onReset={() => {
            setSortLevels([...multiDefaultSort]);
            setPage(0);
          }}
        />
      )}
      <div className="table-wrap" {...scroll}>
        <table>
          <thead>
            <tr>
              {onSelect && <th className="check-cell"></th>}
              {columns.map((c) => (
                <th
                  key={c.key}
                  title={c.description}
                  className={c.align === "right" ? "text-right" : ""}
                  aria-sort={
                    sortable(c)
                      ? activeSorts[0]?.key === c.key
                        ? activeSorts[0]?.order === "asc"
                          ? "ascending"
                          : "descending"
                        : "none"
                      : undefined
                  }
                >
                  {sortable(c)
                    ? (() => {
                        const priority = activeSorts.findIndex(
                          (level) => level.key === c.key,
                        );
                        const active = priority >= 0;
                        const order = activeSorts[priority]?.order;
                        const Icon = active
                          ? order === "asc"
                            ? ArrowUp
                            : ArrowDown
                          : ArrowUpDown;
                        const caption = c.title || label[c.key] || c.key;
                        return (
                          <button
                            className="link"
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 4,
                              fontSize: "inherit",
                              fontWeight: "inherit",
                              color: "inherit",
                              whiteSpace: "nowrap",
                            }}
                            title={[
                              c.description,
                              multiSort
                                ? "点击切为单项排序；多条件排序可在上方设置；未知值排末"
                                : "按原始值排序全部已加载记录后分页；未知值始终排末",
                            ]
                              .filter(Boolean)
                              .join("\n")}
                            aria-label={
                              "按" +
                              String(caption) +
                              (active && order === "desc" ? "升序" : "降序") +
                              "排列"
                            }
                            onClick={() => {
                              const next: TableSort = {
                                key: c.key,
                                order:
                                  active && order === "desc" ? "asc" : "desc",
                              };
                              if (multiSort) setSortLevels([next]);
                              else setSort(next);
                              setPage(0);
                            }}
                          >
                            {caption}
                            <Icon size={12} />
                            {multiSort && active && (
                              <small className="table-sort-priority">
                                {priority + 1}
                              </small>
                            )}
                          </button>
                        );
                      })()
                    : c.title || label[c.key] || c.key}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {part.map((r, i) => {
              const id =
                r[rowKey || "instrument_id"] ||
                r.round_id ||
                r.topic_id ||
                String(start + i);
              const expanded = renderExpandedRow?.(r, sorted);
              const key = rowKey ? r[rowKey] : undefined;
              const suppliedRowProps = rowProps?.(r);
              const located = start + i === jumpIndex;
              return (
                <Fragment
                  key={
                    uniqueKeys.get(key) === 1
                      ? `row:${typeof key}:${key}`
                      : `fallback:${id}:${start + i}`
                  }
                >
                  <tr
                    {...suppliedRowProps}
                    ref={located ? jumpRow : undefined}
                    tabIndex={located ? -1 : suppliedRowProps?.tabIndex}
                    data-table-jump-target={located || undefined}
                  >
                    {onSelect && (
                      <td>
                        <input
                          type="checkbox"
                          aria-label={"选择" + (r.name || r.code || id)}
                          checked={selection?.has(id)}
                          onChange={() => onSelect(id)}
                        />
                      </td>
                    )}
                    {columns.map((c) => (
                      <td
                        key={c.key}
                        className={c.align === "right" ? "text-right" : ""}
                      >
                        {c.render ? (
                          c.render(r[c.key], r, start + i)
                        ) : c.key === "name" &&
                          (onStock || onStockNavigate || showStockCode) &&
                          r.instrument_id ? (
                          <div className="stock-identity-cell">
                            {onStock || onStockNavigate ? (
                              <button
                                className="stock-link"
                                onClick={() =>
                                  onStockNavigate
                                    ? onStockNavigate(
                                        r.instrument_id,
                                        sorted,
                                        r,
                                      )
                                    : onStock?.(r.instrument_id)
                                }
                              >
                                <strong>{r.name || r.code}</strong>
                              </button>
                            ) : (
                              <strong>{r.name || r.code}</strong>
                            )}
                            <CopyStockCode
                              code={r.code}
                              instrumentId={r.instrument_id}
                            />
                            {r.search_match?.is_suggestion && (
                              <small className="muted">
                                {r.search_match.match_label}
                              </small>
                            )}
                          </div>
                        ) : ["code", "instrument_id"].includes(c.key) &&
                          r.instrument_id ? (
                          <CopyStockCode
                            code={r[c.key]}
                            instrumentId={r.instrument_id}
                            variant={
                              c.key === "instrument_id" ? "full" : "short"
                            }
                          />
                        ) : (
                          <Cell field={c.key} value={r[c.key]} />
                        )}
                      </td>
                    ))}
                  </tr>
                  {expanded != null && expanded !== false && (
                    <tr className="table-expanded-row">
                      <td colSpan={columns.length + (onSelect ? 1 : 0)}>
                        {expanded}
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length > pageSize && (
        <div className="table-footer">
          <span>
            共 {rows.length.toLocaleString()} 条 · {start + 1}–
            {Math.min(start + pageSize, rows.length)}
          </span>
          <div className="button-group">
            <button
              className="icon-btn"
              aria-label="上一页"
              disabled={!safePage}
              onClick={() => setPage((p) => p - 1)}
            >
              <ChevronLeft size={15} />
            </button>
            <span>
              {safePage + 1} / {Math.ceil(rows.length / pageSize)}
            </span>
            <button
              className="icon-btn"
              aria-label="下一页"
              disabled={start + pageSize >= rows.length}
              onClick={() => setPage((p) => p + 1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      )}
    </>
  );
}
export function inferColumns(rows: Row[], prefer: string[] = []): Column[] {
  const banned = new Set([
    "instrument_id",
    "checks",
    "evidence",
    "snapshot_id",
    "raw",
    "metadata",
    "id",
  ]);
  const keys = rows.length
    ? [...new Set(rows.slice(0, 6).flatMap(Object.keys))].filter(
        (x) => !banned.has(x),
      )
    : prefer;
  const ordered = [
    ...prefer.filter((k) => keys.includes(k)),
    ...keys.filter((k) => !prefer.includes(k)),
  ]
    .filter((key) => !isHiddenIndicatorField(key))
    .slice(0, 13);
  return ordered.map((key) => ({ key }));
}
