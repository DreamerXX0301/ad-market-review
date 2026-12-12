import { ArrowDown, ArrowUp, ArrowUpDown } from "lucide-react";
import type { ReactNode } from "react";
import { nextOrder, type TableOrder } from "./tableOrder";
import "./OrderHead.css";

export default function OrderHead({
  column,
  label,
  children,
  order,
  sort,
  className,
  maWindow,
}: {
  column: number;
  label: string;
  children?: ReactNode;
  order?: TableOrder;
  sort: (next: TableOrder) => void;
  className?: string;
  maWindow?: string;
}) {
  const active = order?.column === column ? order.direction : null;
  const Icon =
    active === "asc" ? ArrowUp : active === "desc" ? ArrowDown : ArrowUpDown;
  const next = nextOrder(order, column, label);
  return (
    <th
      scope="col"
      data-ma-window={maWindow}
      className={className}
      aria-sort={
        active === "asc"
          ? "ascending"
          : active === "desc"
            ? "descending"
            : "none"
      }
    >
      <button
        type="button"
        className="desk-sort-head"
        title={"按" + label + (next.direction === "asc" ? "升序" : "降序")}
        onClick={() => sort(next)}
      >
        {children ?? label}
        <Icon aria-hidden size={13} />
      </button>
    </th>
  );
}
