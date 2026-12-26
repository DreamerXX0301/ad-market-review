import { validDay } from "./results.mjs";

// The shortcuts follow real receipts, including market holidays and year boundaries.
export function shortcutDays(labels, day, previous) {
  if (
    labels.length !== 3 ||
    labels[0] !== day.slice(5) ||
    labels[1] !== previous.slice(5) ||
    !/^\d\d-\d\d$/.test(labels[2])
  )
    throw Error("请使用界面最近两个观察日");
  const earliest =
    Number(previous.slice(0, 4)) -
    (labels[2] > labels[1] ? 1 : 0) +
    "-" +
    labels[2];
  if (!validDay(earliest) || earliest >= previous)
    throw Error("第三个观察日无效");
  return [day, previous, earliest];
}

function options(date, from = "", group = "") {
  return {
    route: "core-observation",
    focus: "dates",
    date,
    from,
    group,
    required: ["/pulse/overview"],
    check: (ui) =>
      ui.date === date &&
      ui.query.pulse === "main" &&
      ui.dayButton === date.slice(5) &&
      !!ui.hero,
  };
}
export async function dates(run, day, previous) {
  await run(async ({ page, measure, go }) => {
    await measure(
      "core-open",
      () => go("#core-observation?pulse=main&date=" + day),
      options(day),
    );
    const bar = page.locator(".core-dates:visible").first();
    const buttons = bar.locator("button[aria-pressed]");
    const labels = await buttons.allTextContents();
    const days = shortcutDays(
      labels.map((l) => l.trim()),
      day,
      previous,
    );
    const tap = (i) =>
      bar.getByRole("button", { name: days[i].slice(5), exact: true }).click();
    let from = day;
    for (const [id, index] of [
      ["previous", 1],
      ["earlier", 2],
      ["current", 0],
      ["back", 1],
      ["return", 0],
    ]) {
      await measure(
        "core-" + id,
        () => tap(index),
        options(days[index], from, "core-next"),
      );
      from = days[index];
    }
    // Do not wait for an intermediate response. Require a different last day,
    // matching active tab, receipt and rendered topic, then verify it stays put.
    await measure(
      "core-burst",
      async () => {
        for (const i of [1, 0, 2]) await tap(i);
      },
      { ...options(days[2], day), quiet: 800 },
    );
  });
}
