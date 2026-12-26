import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import { createPortal } from "react-dom";

type Props = ComponentPropsWithoutRef<"button"> & {
  hint: string;
  "aria-label": string;
};

// Keep the button in the toolbar (including its tab order), outside its clipped
// scrollport for the explanation. A touch tap always performs the command.
export default function ChartAction({ hint, ...props }: Props) {
  const button = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const [open, reveal] = useState(false);
  const label = props["aria-label"];
  const close = () => reveal(false);
  useLayoutEffect(() => {
    if (!open || !box.current || !button.current) return;
    const el = box.current,
      target = button.current.getBoundingClientRect();
    const width = el.offsetWidth,
      height = el.offsetHeight;
    el.style.left =
      Math.max(
        8,
        Math.min(
          window.innerWidth - width - 8,
          target.left + (target.width - width) / 2,
        ),
      ) + "px";
    el.style.top =
      Math.max(
        8,
        target.bottom + height + 16 > window.innerHeight
          ? target.top - height - 8
          : target.bottom + 8,
      ) + "px";
    function escape(event: KeyboardEvent) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    }
    window.addEventListener("scroll", close, true);
    window.addEventListener("resize", close);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("scroll", close, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("keydown", escape, true);
    };
  }, [open, label, hint]);
  return (
    <>
      <button
        {...props}
        ref={button}
        aria-describedby={open ? id : undefined}
        onClick={(e) => {
          close();
          props.onClick?.(e);
        }}
        onPointerEnter={(e) => {
          if (e.pointerType === "mouse" || e.pointerType === "pen")
            reveal(true);
          props.onPointerEnter?.(e);
        }}
        onPointerLeave={(e) => {
          close();
          props.onPointerLeave?.(e);
        }}
        onPointerDown={(e) => {
          if (e.pointerType === "touch") close();
          props.onPointerDown?.(e);
        }}
        onFocus={(e) => {
          if (e.currentTarget.matches(":focus-visible")) reveal(true);
          props.onFocus?.(e);
        }}
        onBlur={(e) => {
          close();
          props.onBlur?.(e);
        }}
      />
      {open &&
        createPortal(
          <div role="tooltip" className="desk-chart-hint" ref={box} id={id}>
            <b>{label}</b>
            <span>{hint}</span>
          </div>,
          document.fullscreenElement ||
            button.current?.closest("dialog[open]") ||
            document.body,
        )}
    </>
  );
}
