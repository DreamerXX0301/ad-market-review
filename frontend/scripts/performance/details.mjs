import { actions } from "./catalog.mjs";
import { dismiss, searchButton } from "./journeys.mjs";

const view = (page) => page.locator(".workspace-page:not([hidden])");
const named = (parent, label) =>
  parent.getByRole("button", { name: label, exact: true }).first();

async function switchTo({ page, measure }, id, label, route) {
  const control = named(view(page), label);
  await measure(
    id,
    async () => {
      if ((await control.getAttribute("aria-pressed")) === "true")
        throw Error("控件已选中");
      await control.click();
    },
    {
      route,
      check: (s) =>
        s.pressed.some(
          (text) => text.replace(/\s/g, "") === label.replace(/\s/g, ""),
        ),
    },
  );
}

export async function more(run, day) {
  await run(async ({ page, measure, go }) => {
    await measure("open-search", () => go("#market?date=" + day), {
      route: "market",
    });
    await measure("show-search", () => searchButton(page).first().click(), {
      dialog: true,
      check: (s) => s.search,
    });
    const dialog = page.locator(".desk-search:visible");
    const input = dialog.getByRole("combobox");
    const result = (label) =>
      dialog.getByRole("option", { name: label }).first();
    for (const [id, query, text] of [
      ["find-code", "600519", "600519"],
      ["find-concept", "人工智能", "人工智能"],
      ["find-name", "贵州茅台", "贵州茅台"],
    ]) {
      await measure(
        id,
        async () => {
          await input.fill(query);
          await result(text).waitFor({ state: "visible" });
        },
        { dialog: true, check: (s) => s.search },
      );
    }
    await measure("detail-stock", () => result("贵州茅台").click(), {
      dialog: true,
      check: (s) => s.stock && !s.search,
    });
  });
  for (const [route, controls] of [
    [
      "tracking",
      [
        ["by-round", "按轮次"],
        ["by-stock", "按股票"],
        ["track-alerts", "提醒"],
        ["track-closed", "已结束"],
        ["track-active", "跟踪中"],
        ["track-sectors", "板块策略"],
        ["track-stocks", "个股策略"],
      ],
    ],
    [
      "watchlist",
      [
        ["watch-samples", "盘中留样"],
        ["watch-close", "收盘行情"],
      ],
    ],
    [
      "data",
      [
        ["center-jobs", "任务记录"],
        ["center-auto", "自动计划"],
        ["center-charts", "个股图表"],
        ["center-coverage", "数据覆盖"],
      ],
    ],
    [
      "gainers",
      [
        "前 100",
        "前 200",
        "前 300",
        "前 500",
        "前 1000",
        "全市场",
        "未排名",
      ].map((label, i) => ["gain-scope-" + i, label]),
    ],
  ]) {
    await run(async (s) => {
      await s.measure("open-" + route, () => s.go("#" + route), { route });
      // The default is already 前 100. Start the measured sequence at another scope.
      if (route === "gainers") await switchTo(s, "", "前 200", route);
      for (const [id, name] of controls) await switchTo(s, id, name, route);
    });
  }
}

export async function deep(run, day, previous) {
  await run(async ({ page, measure, go }) => {
    const route = "intraday";
    await measure(
      "session-setup",
      () => go("#intraday?date=" + day + "&slot=1400"),
      {
        route,
        required: ["/intraday/mainline"],
        check: (s) =>
          s.slot === "1400" && s.active === "14:00" && s.date === day,
      },
    );
    const area = view(page);
    for (const key of [
      "rotation",
      "themes",
      "height",
      "moves",
      "history",
      "proof",
      "readings",
      "risk",
    ]) {
      const id = "slot-" + key;
      const container = ["rotation", "risk"].includes(key)
        ? area
        : area.locator(".desk-quick-actions");
      const button = named(container, actions[id]);
      if (!(await button.isVisible())) {
        const summary = area
          .locator(".desk-quick-actions details:not([open]) > summary")
          .first();
        if (await summary.isVisible()) await summary.click();
      }
      await measure(id, () => button.click(), { route, dialog: true });
      await dismiss(page);
    }
    for (const key of [
      "brief",
      "change",
      "ladder",
      "broken",
      "relay",
      "archive",
      "rotation",
    ]) {
      const parent =
        key === "brief"
          ? area.locator(".desk-quick-actions")
          : page.locator(".desk-time-sheet .dialognav");
      const id = "tab-" + key;
      const name = key === "rotation" ? "轮动回放" : actions[id];
      await measure(id, () => named(parent, name).click(), {
        route,
        dialog: true,
        check: (s) => s.section === key,
      });
    }
    await dismiss(page);
  });
  await run(async ({ page, measure, go }) => {
    const route = "sectors",
      area = view(page);
    const label = (d) => d.slice(5).replace("-", "/");
    await measure(
      "rot-setup",
      () => go("#sectors?pulse=rotation&date=" + day),
      {
        route,
        required: ["/pulse/rotation"],
        check: (s) => s.matrix && s.date === day && s.firstDay === label(day),
      },
    );
    await measure("board-earlier", () => named(area, "更早").click(), {
      route,
      check: (s) => !!s.firstDay && s.firstDay !== label(day),
    });
    await measure("board-later", () => named(area, "较新").click(), {
      route,
      check: (s) => s.firstDay === label(day),
    });
    for (const [key, d] of [
      ["prior", previous],
      ["current", day],
    ]) {
      await measure(
        "board-pick-" + key,
        () =>
          area
            .locator(".cp-matrix-day")
            .filter({ hasText: label(d) })
            .click(),
        { route, check: (s) => s.selectedDay === label(d) },
      );
    }
    const tools = area.locator(".cp-summary");
    const runnerUp = area.locator(".cp-winner:visible").nth(1);
    await measure(
      "board-rank",
      async () => {
        const rank = runnerUp.locator(".cp-rank-select");
        await rank.click({ position: { x: 10, y: 10 } });
      },
      { route, dialog: false, check: (s) => s.winner === 1 },
    );
    await measure(
      "board-name",
      () => runnerUp.locator("button.cp-rotation-name").click(),
      { route, dialog: true, check: (s) => !s.board },
    );
    await dismiss(page);
    await measure("board-members", () => named(tools, "成分股").click(), {
      route,
      dialog: true,
      check: (s) => s.board,
    });
    await dismiss(page);
    await measure("board-chart", () => named(tools, "板块 K 线").click(), {
      route,
      dialog: true,
      check: (s) => !s.board,
    });
    await dismiss(page);
    await measure("board-main", () => named(tools, "查看当日题材").click(), {
      route: "core-observation",
      check: (s) => s.query.pulse === "main",
    });
  });
}
