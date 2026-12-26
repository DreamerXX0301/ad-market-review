import { routes, actions } from "./catalog.mjs";

const times = [
  "0935",
  "0945",
  "1000",
  "1030",
  "1100",
  "noon",
  "1330",
  "1400",
  "1430",
];
const nameOf = (k) =>
  ({ auction: "竞价", noon: "午评", close: "收盘" })[k] ||
  k.slice(0, 2) + ":" + k.slice(2);
const rotate = "/pulse/rotation";
const line = "/intraday/mainline";
const current = (page) => page.locator(".workspace-page:not([hidden])");
const tap = (el) => el.first().click();
const button = (parent, name) =>
  parent.getByRole("button", { name, exact: true }).first();
const slotChoice = (p) =>
  current(p).locator('select[aria-label="行情时点"]:visible').first();
const pulse = (day) => "#sectors?pulse=rotation&date=" + day;
export const searchButton = (p) =>
  p.getByRole("button", { name: "搜标的、板块、功能", exact: true });
export async function dismiss(page) {
  const dialogs = page.locator(
    "dialog[open]:visible,[role=dialog]:visible,.modal-body:visible",
  );
  if (!(await dialogs.count())) return;
  await page.keyboard.press("Escape");
  await dialogs.first().waitFor({ state: "hidden", timeout: 4000 });
}

function rotationOptions(date, slot, from = "", group = "") {
  return {
    route: "sectors",
    focus: "rotate",
    date,
    slot,
    from,
    group,
    required: [rotate],
    check: (s) =>
      s.control === slot &&
      s.matrix &&
      s.date === date &&
      s.query.pulse === "rotation",
  };
}
async function timeline({ page, measure }, id, date, slot, from, group = "") {
  const active = nameOf(slot);
  const anchor = page
    .locator(".desk-timeline:visible")
    .getByRole("link", { name: active, exact: true });
  const href = await anchor
    .getAttribute("href", { timeout: 5000 })
    .catch(() => null);
  const route =
    { close: "market", auction: "auction", noon: "noon" }[slot] || "intraday";
  const intraday = route === "intraday";
  return measure(
    id,
    async () => {
      if (
        !href?.startsWith("#" + route) ||
        !href.includes(date) ||
        (intraday && !href.includes("slot=" + slot))
      )
        throw Error("时段入口未绑定");
      await anchor.click();
    },
    {
      route,
      from,
      group,
      date,
      slot,
      focus: intraday ? "slot" : undefined,
      required: intraday ? [line] : [],
      check: (s) =>
        s.active === active &&
        (!intraday || (s.slot === slot && s.date === date)),
    },
  );
}

export const rotations = [
  "1030",
  "1430",
  "1030",
  "close",
  "1030",
  "1430",
  "1030",
  "close",
  "1400",
  "close",
  "1400",
  "close",
];
const periods = [
  ["1030", "1400", "0935", "1330", "1430", "1030", "1000", "1400"],
  ["0935", "1430", "1030", "1400", "1000", "1330", "1030", "1400"],
  ["1400", "1030", "0935", "1430", "1330", "1000", "1400", "1030"],
];

export async function phase(run, day, seed) {
  // Always open rotation in a clean browser context. The API process age is
  // independent: a process-cold result requires an external, isolated launch.
  await run(async (s) => {
    await s.measure(
      "phase/rotation-first",
      () => s.go(pulse(day)),
      rotationOptions(day, "latest", "", "rotation-first"),
    );
    let from = "close";
    for (const [i, slot] of rotations.entries()) {
      const group =
        from === "close" && i !== 0
          ? "rotation-return"
          : slot === "close"
            ? "to-close"
            : "";
      await s.measure(
        "phase/rotation-" + (i + 1),
        () => slotChoice(s.page).selectOption(slot),
        rotationOptions(day, slot, from, group),
      );
      from = slot;
    }
  });
  await run(async (s) => {
    await s.measure("", () => s.go("#market?date=" + day), {
      route: "market",
      check: (v) => v.active === "收盘",
    });
    let from = "close";
    for (const [i, slot] of periods[seed % periods.length].entries()) {
      await timeline(
        s,
        "phase/slot-" + (i + 1),
        day,
        slot,
        from,
        i === 0 ? "slot-first" : "slot-next",
      );
      from = slot;
    }
  });
}

export function routeOptions(entry, menu = false) {
  const [hash, params] = entry.hash.split("?");
  const args = new URLSearchParams(params);
  const checkKeys = ["panel", "pulse", "view", "section", "target_type"];
  const dialog =
    args.has("panel") ||
    entry.id === "ladder-nodes" ||
    (entry.kind === "data" && entry.id !== "data-stock-tape");
  return {
    route: hash.slice(1),
    dialog,
    check: (s) =>
      s.hash === hash &&
      (!args.has("slot") || menu || args.get("slot") === s.slot) &&
      (entry.id !== "rotation" || s.matrix) &&
      (entry.entry === "alias" ||
        checkKeys.every((k) => !args.has(k) || args.get(k) === s.query[k])),
  };
}
export async function survey(run, day, entries, { entry, reverse }) {
  for (const item of reverse ? [...entries].reverse() : entries) {
    if (entry && item.id !== entry) continue;
    await run(async (s) => {
      await s.measure(
        (entry ? "single/" : "open/") + item.id,
        () => s.go(item.hash),
        routeOptions(item),
      );
      if (entry) return;
      const bridge = item.id === "indices" ? "strategy" : "indices";
      await s.measure("", () => s.go("#" + bridge), { route: bridge });
      await s.measure("return/" + item.id, () => s.go(item.hash), {
        ...routeOptions(item),
        from: bridge,
      });
    });
  }
}
export async function menu(run, day, entries) {
  await run(async (s) => {
    const { page, measure, go } = s;
    await measure("", () => go("#market?date=" + day), { route: "market" });
    let from = "market";
    for (const item of entries.filter((e) => e.entry === "menu")) {
      if (from === item.id || from === "ai") {
        await measure("", () => go("#indices"), { route: "indices" });
        from = "indices";
      }
      await tap(searchButton(page));
      await button(page.locator(".desk-search"), "全部功能").click();
      const command = page
        .locator(".desk-search")
        .getByRole("option", { name: item.label, exact: true });
      await command.waitFor({ state: "visible" });
      await measure("menu/" + item.id, () => command.click(), {
        ...routeOptions(item, true),
        from,
      });
      if (item.kind === "panel") await dismiss(page);
      from = item.id;
    }
  });
}
export async function points(run, day, previous) {
  await run(async (s) => {
    await s.measure("timeline-home", () => s.go("#market?date=" + day), {
      route: "market",
    });
    let from = "close";
    for (const [i, k] of [
      "auction",
      ...times,
      "close",
      "1030",
      "1430",
      "1030",
    ].entries()) {
      await timeline(
        s,
        i <= 10 ? "time-" + k : "return" + (i - 1) + "-" + k,
        day,
        k,
        from,
      );
      from = k;
    }
  });
  await run(async (s) => {
    const { page, measure, go } = s;
    await measure(
      "rotation-direct",
      () => go(pulse(day)),
      rotationOptions(day, "latest"),
    );
    let from = "close";
    for (const [i, k] of [
      ...times,
      "close",
      "1030",
      "1430",
      "1030",
      "close",
    ].entries()) {
      await measure(
        i < 10 ? "rotate-" + k : "rotate-return" + i + "-" + k,
        () => slotChoice(page).selectOption(k),
        rotationOptions(day, k, from),
      );
      from = k;
    }
    for (const scope of ["industry", "branch", "parent", "concept"]) {
      await measure(
        "scope-" + scope,
        () =>
          current(page)
            .locator('select[aria-label="板块范围"]:visible')
            .first()
            .selectOption(scope),
        {
          required: [rotate],
          reselect: scope === "concept",
          check: (s) => s.query.scope === scope && s.matrix,
        },
      );
    }
    for (const metric of ["limits", "warm", "share", "flow", "gain"]) {
      await measure(
        "metric-" + metric,
        () =>
          tap(
            button(
              current(page).locator('[aria-label="轮动指标"]'),
              actions["metric-" + metric],
            ),
          ),
        {
          required: [rotate],
          reselect: metric === "gain",
          check: (s) => s.query.metric === metric && s.matrix,
        },
      );
    }
    for (const span of ["3", "5", "10", "20", "1"]) {
      await measure(
        "period-" + span,
        () =>
          tap(
            button(
              current(page).locator('[aria-label="交易日跨度"]'),
              span + " 日",
            ),
          ),
        {
          required: [rotate],
          reselect: span === "1",
          check: (s) => s.query.period === span && s.matrix,
        },
      );
    }
    await measure(
      "rotate-detail",
      () => tap(button(current(page).locator(".cp-summary"), "成分股")),
      { dialog: true, check: (s) => s.board },
    );
    await dismiss(page);
    await measure(
      "rotate-day-prior",
      () => go(pulse(previous) + "&slot=close"),
      rotationOptions(previous, "close", day),
    );
    await measure(
      "rotate-day-current",
      () => go(pulse(day) + "&slot=close"),
      rotationOptions(day, "close", previous),
    );
  });
}
