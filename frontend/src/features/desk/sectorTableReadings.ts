// A sticky cell covers its neighbours without changing their layout width, so
// text-overflow alone cannot tell when a decimal or a sign is out of view.
export function createSectorReadingRef() {
  const readings = new Set<HTMLSpanElement>();
  let resize: ResizeObserver;
  let stop: () => void;

  return (node: HTMLSpanElement | null) => {
    if (!node) return;
    if (!readings.size) {
      const box = node.closest<HTMLElement>(".sector-rounds");
      const heads = box?.querySelectorAll<HTMLTableCellElement>("thead th");
      if (!box || !heads?.length) return;
      const name = heads[0];
      const actions = heads[heads.length - 1];
      const revealSort = ({ target }: FocusEvent) => {
        if (
          target instanceof Element &&
          target.matches(".desk-sort-head:focus-visible")
        ) {
          target.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
      };
      const update = () => {
        const left = Math.max(
          box.getBoundingClientRect().left,
          name.getBoundingClientRect().right,
        );
        const right = actions.getBoundingClientRect().left;
        // Read all inline boxes before changing paint. Leave the original
        // content in the accessibility tree and in the table's width calculation.
        const changes = new Map<HTMLSpanElement, string>();
        for (const item of readings) {
          const rect = item.getBoundingClientRect();
          const cut =
            rect.right <= left || rect.left >= right
              ? ""
              : rect.left < left
                ? "start"
                : rect.right > right
                  ? "end"
                  : "";
          if ((item.dataset.cut ?? "") !== cut) changes.set(item, cut);
        }
        for (const [item, cut] of changes) {
          if (cut) item.dataset.cut = cut;
          else delete item.dataset.cut;
        }
      };
      resize = new ResizeObserver(() => {
        const start =
          getComputedStyle(name).left === "auto" ? 0 : name.clientWidth;
        box.style.scrollPaddingInline = `${start}px ${actions.offsetWidth}px`;
        update();
      });
      resize.observe(box);
      heads.forEach((head) => resize.observe(head));
      box.addEventListener("scroll", update, { passive: true });
      box.addEventListener("focusin", revealSort);
      stop = () => {
        box.removeEventListener("scroll", update);
        box.removeEventListener("focusin", revealSort);
        box.style.removeProperty("scroll-padding-inline");
        resize.disconnect();
      };
    }
    readings.add(node);
    resize.observe(node);
    return () => {
      readings.delete(node);
      resize.unobserve(node);
      if (!readings.size) stop();
    };
  };
}
