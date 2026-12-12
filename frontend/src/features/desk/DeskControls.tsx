/** Inputs and destinations shared by the original watch, strategy and research views. */
import { useEffect, useState, type ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { Modal } from "../../components/UI";
import { usePageActive, type Row } from "../../lib/api";
import { DialogFoot } from "./Prototype";
import "./DeskControls.css";

export type Read<T = Row> = {
  data: T | null;
  error: string;
  loading: boolean;
  reload: () => void;
};
export function Field<K extends string>({
  label,
  value,
  change,
  items,
  short = false,
  disabled = false,
}: {
  label: string;
  value: K;
  change: (v: K) => void;
  items: ReadonlyArray<readonly [K, ReactNode]>;
  short?: boolean;
  disabled?: boolean;
}) {
  const input = (
    <select
      disabled={disabled}
      className="select"
      aria-label={label}
      value={value}
      onChange={(e) => change(e.target.value as K)}
    >
      {items.map(([k, name]) => (
        <option key={k} value={k}>
          {name}
        </option>
      ))}
    </select>
  );
  return short ? (
    input
  ) : (
    <label className="ui-field">
      {label}
      {input}
    </label>
  );
}
export function Destination({
  icon,
  title,
  sub,
  action,
  href,
  end,
  disabled,
}: {
  icon?: ReactNode;
  title: ReactNode;
  sub?: ReactNode;
  action?: () => void;
  href?: string;
  end?: ReactNode;
  disabled?: boolean;
}) {
  const body = (
    <>
      {icon}
      <span className="grow">
        <b>{title}</b>
        {sub && <small>{sub}</small>}
      </span>
      {end ?? <ChevronRight size={16} />}
    </>
  );
  return href ? (
    <a className="destination" href={href} onClick={action}>
      {body}
    </a>
  ) : (
    <button
      type="button"
      className="destination"
      onClick={action}
      disabled={disabled}
    >
      {body}
    </button>
  );
}
export function Sheet({
  title,
  close,
  children,
  actions,
  back = "返回",
  wide = true,
  classes = "",
  busy = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  actions?: ReactNode;
  back?: string;
  wide?: boolean;
  classes?: string;
  busy?: boolean;
}) {
  const active = usePageActive();
  if (!active) return null;
  return (
    <Modal
      title={title}
      wide={wide}
      escapeUnderStock
      closeDisabled={busy}
      onClose={close}
    >
      <div className={"modal-body ui-view ui-sheet " + classes}>
        <div className="stack">{children}</div>
        <DialogFoot close={close} label={back} busy={busy}>
          {actions}
        </DialogFoot>
      </div>
    </Modal>
  );
}
export function useSearchTerm(value: string, delay = 180) {
  const [term, set] = useState("");
  useEffect(() => {
    const t = window.setTimeout(() => set(value.trim()), delay);
    return () => window.clearTimeout(t);
  }, [value, delay]);
  return term === value.trim() ? term : "";
}
export function usePageIndex(key: string, count: number, size: number) {
  const [at, set] = useState({ key, page: 0 });
  const pages = Math.max(1, Math.ceil(count / size)),
    page = Math.min(pages - 1, key === at.key ? at.page : 0);
  const change = (v: number) =>
    set({ key, page: Math.max(0, Math.min(v, pages - 1)) });
  return { page, pages, offset: page * size, change };
}

export function Pills<K extends string>({
  items,
  label,
  value,
  change,
}: {
  items: ReadonlyArray<readonly [K, string]>;
  label: string;
  value: K;
  change: (v: K) => void;
}) {
  return (
    <div className="elastic" role="group" aria-label={label}>
      {items.map(([id, title]) => (
        <button
          type="button"
          className={value === id ? "pill on" : "pill"}
          key={id}
          aria-pressed={value === id}
          onClick={() => change(id)}
        >
          {title}
        </button>
      ))}
    </div>
  );
}

/** Right hand sheets retain the app's dialog focus, Escape and stock return behavior. */
export function Drawer({
  title,
  close,
  children,
  actions,
  busy = false,
  classes = "",
  side = true,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  actions?: ReactNode;
  busy?: boolean;
  classes?: string;
  side?: boolean;
}) {
  const active = usePageActive();
  if (!active) return null;
  return (
    <Modal title={title} onClose={close} closeDisabled={busy} escapeUnderStock>
      <div
        className={
          "modal-body ui-view ui-sheet " + (side ? "ui-side " : "") + classes
        }
      >
        <div className="stack">{children}</div>
        <div className="dfoot ui-actions">
          {actions ?? (
            <button
              type="button"
              className="btn gold"
              disabled={busy}
              onClick={close}
            >
              完成
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
