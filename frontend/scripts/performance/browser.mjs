import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { allowed } from "./results.mjs";

const prefix = "/api/v1/";
// Only constant route names may leave the browser. A path segment can
// contain a stock code, a job id or a snapshot id.
const namedReads = new Set([
  "bootstrap",
  "tasks",
  "data/status",
  "data/sync-window",
  "data/listing-status",
  "intraday-monitor",
  "intraday-monitor/events",
  "intraday-monitor/boards",
  "intraday-monitor/revision",
  "intraday-monitor/pressure",
  "tracking-rounds",
  "tracking-events",
  "sector-tracking-rounds",
  "strategies",
  "topics",
  "core-observation/pulse/clock",
  "core-observation/pulse/overview",
  "core-observation/pulse/hand",
  "core-observation/pulse/rotation",
  "core-observation/pulse/crowd",
  "core-observation/pulse/topic",
  "core-observation/manual-cadence",
  "core-observation/manual-session",
  "market/desk",
  "market/desk/summary",
  "market/desk/coverage",
  "market/desk/instrument-chart",
  "market/desk/sectors",
  "market/overview",
  "market/intraday",
  "market/intraday/slot",
  "market/intraday/mainline",
  "market/intraday/mainline/review",
  "market/intraday/mainline/theme-history",
  "market/intraday/mainline/theme-windows",
  "market/auction",
  "market/noon",
  "market/sectors",
  "market/indices",
  "market/gainers",
  "market/stock-popularity",
  "market/emotion",
  "market/ladder",
  "market/abnormal",
  "market/dragon-tiger",
  "market/news-events",
  "market/sector-chart",
]);
export function readSteps(work) {
  return work.map(({ path, deskView, at, headers, end, bytes }) => ({
    op: namedReads.has(path) ? path : "other",
    deskView: Boolean(deskView),
    at,
    headers: headers ?? null,
    end: end ?? null,
    bytes: bytes ?? 0,
  }));
}
const checked = new Set([
  "core-observation/pulse/overview",
  "core-observation/pulse/rotation",
  "core-observation/pulse/crowd",
  "market/intraday/slot",
  "market/intraday/mainline",
]);
const polling =
  /^(tasks\/activity|platform\/session|platform\/heartbeat|session|session\/current)$/;
const now = () => Math.round(performance.now());
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const proof = (path, value) =>
  path + "=" + createHash("sha256").update(value).digest("hex");

function stateOfPage() {
  const view = document.querySelector(".workspace-page:not([hidden])");
  const dialog = Array.from(
    document.querySelectorAll("dialog[open],[role=dialog],.modal-body"),
  )
    .filter((el) => el.offsetHeight > 0)
    .at(-1);
  const el = dialog || view;
  const text = el?.innerText?.trim() || "";
  const find = (selector) =>
    Array.from((el || document).querySelectorAll(selector)).filter(
      (x) => x.offsetHeight > 0,
    );
  const route = document.querySelector(".app-layout")?.dataset.route;
  const query = new URLSearchParams(location.hash.split("?")[1] || "");
  return {
    route,
    dialog: Boolean(dialog),
    visible: Boolean(el && el.offsetHeight && text.length >= 3),
    busy: find(".loading,.loading-panel,.cp-busy,[aria-busy=true]").length > 0,
    invalid: find(".error-box,.cp-warning").length > 0,
    pressed: find("[aria-pressed=true]").map((e) => e.textContent.trim()),
    search: find(".desk-search-input input").length > 0,
    stock: !!document.querySelector(
      ".stock-drawer,.modal-body.desk-profile,.stock-title-row",
    ),
    section: find("[data-time-section]")[0]?.dataset.timeSection,
    board: find(".cp-rotation-board").length > 0,
    firstDay: view?.querySelector(".cp-matrix-day")?.textContent?.trim(),
    selectedDay: view
      ?.querySelector(".cp-matrix-day[aria-pressed=true]")
      ?.textContent?.trim(),
    hash: location.hash.split("?")[0],
    slot: query.get("slot"),
    date: query.get("date"),
    active: document
      .querySelector(".desk-timeline a[aria-current=step]")
      ?.textContent?.trim(),
    control: view?.querySelector(".cp select[aria-label=行情时点]")?.value,
    matrix: Boolean(view?.querySelector(".cp-matrix-day")),
    fromOverview: Boolean(
      view?.querySelector('[data-rotation-source="overview"] .cp-matrix-day'),
    ),
    winner: find(".cp-winner").findIndex((el) =>
      el.querySelector(".cp-rank-select[aria-pressed=true]"),
    ),
    dayButton: find(".core-dates [aria-pressed=true]")[0]?.textContent?.trim(),
    hero: find(".cp-layout .cp-body .cp-hero h2")[0]?.textContent?.trim(),
    query: Object.fromEntries(
      [
        "panel",
        "pulse",
        "view",
        "section",
        "target_type",
        "scope",
        "metric",
        "period",
      ].map((k) => [k, query.get(k)]),
    ),
    // Used transiently to detect a stable first render. Never exported.
    signature: [
      text.length,
      text.slice(0, 80),
      text.slice(-60),
      find("tr").length,
      find("canvas").length,
    ].join("/"),
  };
}

function eligible(path, url, opts) {
  if (polling.test(path)) return false;
  const q = new URL(url).searchParams;
  if (opts.focus === "dates" && q.get("date") && q.get("date") !== opts.date)
    return false;
  if (
    opts.date &&
    q.get("date") &&
    q.get("date") !== opts.date &&
    (path === "market/intraday" ||
      checked.has(path) ||
      path.startsWith("core-observation/pulse/"))
  )
    return false;
  if (
    opts.slot &&
    opts.slot !== "latest" &&
    checked.has(path) &&
    q.get("slot") &&
    q.get("slot") !== opts.slot
  )
    return false;
  if (opts.focus === "rotate")
    return path === "bootstrap" || path.startsWith("core-observation/pulse/");
  if (opts.focus === "dates")
    return path === "bootstrap" || path.startsWith("core-observation/");
  if (opts.focus === "slot")
    return (
      path === "bootstrap" ||
      path === "market/intraday" ||
      path.startsWith("market/intraday/")
    );
  return true;
}

export async function pageSession(browser, origin, output) {
  const context = await browser.newContext({
    viewport: { width: 1504, height: 945 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    serviceWorkers: "block",
    acceptDownloads: false,
    permissions: [],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(9000);
  let current = null;
  const pending = new Map();
  let receipt = null;
  await context.route("**/*", (route) => {
    const request = route.request();
    if (allowed(origin, request.url(), request.method()))
      return route.continue();
    if (current) current.blocked++;
    return route.abort();
  });
  page.on("pageerror", () => {
    if (current) current.errors++;
  });
  page.on("request", (req) => {
    if (!current || req.method() !== "GET") return;
    const url = new URL(req.url());
    if (url.origin !== origin || !url.pathname.startsWith(prefix)) return;
    const path = url.pathname.slice(prefix.length);
    const take = eligible(path, url, current.options);
    const call = {
      path,
      at: now() - current.start,
      take,
      deskView:
        path === "market/intraday/mainline/review" &&
        url.searchParams.get("view") === "desk",
    };
    current.calls.push(call);
    pending.set(req, { call, owner: current });
  });
  page.on("response", (resp) => {
    const rec = pending.get(resp.request());
    if (!rec) return;
    const { call, owner } = rec;
    call.headers = now() - owner.start;
    const h = resp.headers();
    call.bytes = Number(h["content-length"] || 0);
    call.status = resp.status();
    call.server = Number(
      h["server-timing"]?.match(/app;dur=([\d.]+)/)?.[1] || 0,
    );
    const query = new URL(resp.url()).searchParams;
    if (
      call.take &&
      call.path === "market/intraday" &&
      owner.options.focus === "slot" &&
      query.get("view") === "timeline" &&
      call.status === 200
    ) {
      owner.checks.push(
        resp
          .json()
          .then((value) => {
            if (value.date !== owner.options.date || value.view !== "timeline")
              owner.errors++;
            const slots = new Map();
            for (const row of [...value.snapshots, ...value.anchors]) {
              if (
                !row.slot ||
                !row.id ||
                slots.has(row.slot) ||
                (row.date || row.trade_date) !== value.date
              )
                owner.errors++;
              slots.set(row.slot, row.id);
            }
            receipt = { date: value.date, slots };
          })
          .catch(() => {
            call.proofFailed = true;
          }),
      );
      return;
    }
    const topic =
      owner.options.focus === "dates" &&
      call.path === "core-observation/pulse/topic";
    if (
      !call.take ||
      (!checked.has(call.path) && !topic) ||
      call.status !== 200
    )
      return;
    owner.checks.push(
      resp
        .body()
        .then((body) => {
          const json = JSON.parse(body.toString("utf8"));
          const slot = json.requested_slot || json.slot;
          if (owner.options.date && json.date !== owner.options.date)
            owner.errors++;
          if (
            owner.options.slot &&
            owner.options.slot !== "latest" &&
            owner.options.slot !== slot
          )
            owner.errors++;
          if (query.has("date") && json.date !== query.get("date"))
            owner.errors++;
          if (
            query.get("slot") &&
            query.get("slot") !== "latest" &&
            query.get("slot") !== slot
          )
            owner.errors++;
          if (
            query.has("snapshot_id") &&
            query.get("snapshot_id") !==
              (json.requested_snapshot_id || json.snapshot_id)
          )
            owner.errors++;
          if (call.path.endsWith("/crowd")) {
            // Keep the pre-existing overview comparison valid for older runs.
            // An unavailable list is legitimate, a list from another date isn't.
            if (
              !Array.isArray(json.history) ||
              !Array.isArray(json.live) ||
              json.asOf !== (json.view?.date ?? null) ||
              (slot === "close" &&
                (json.live?.length ||
                  (json.view &&
                    (json.asOf !== json.date ||
                      json.history?.at(-1)?.date !== json.date))))
            )
              owner.errors++;
            call.crowdProof = proof(call.path, body);
            return;
          }
          if (call.path.endsWith("/rotation")) {
            for (const key of ["scope", "metric", "span"]) {
              if (query.has(key) && String(json[key]) !== query.get(key))
                owner.errors++;
            }
            if (!json.days?.length) owner.errors++;
          }
          const overview = call.path.endsWith("/overview");
          if (overview && !json.known) owner.errors++;
          // The same observation may arrive in a pair of responses or together.
          // Compare logical documents and require both, independent of transport.
          const bundled = overview && json.initial_topic;
          if (topic || (bundled && owner.options.focus === "dates")) {
            const detail = topic ? json : bundled;
            const expected = topic
              ? query.get("code")
              : (
                  json.active?.[0] ||
                  json.watch?.[0] ||
                  json.signals?.find(
                    (s) => s.scope === "concept" && s.p != null,
                  )
                )?.code;
            if (
              !detail.known ||
              !detail.signal?.name ||
              detail.code !== expected ||
              detail.signal.code !== detail.code ||
              detail.date !== json.date ||
              detail.slot !== slot
            )
              owner.errors++;
            call.heading = detail.signal?.name;
            if (bundled)
              call.extra = proof(
                "core-observation/pulse/topic",
                JSON.stringify(detail),
              );
          }
          if (
            call.path.endsWith("/mainline") &&
            ["pending", "empty", "unknown"].includes(json.state)
          )
            owner.errors++;
          if (
            call.path.endsWith("/slot") &&
            (!json.snapshot ||
              json.snapshot.id !== json.snapshot_id ||
              json.snapshot.slot !== slot ||
              (json.snapshot.date || json.snapshot.trade_date) !== json.date)
          )
            owner.errors++;
          call.identity = json.requested_snapshot_id || json.snapshot_id;
          call.slot = slot;
          if (overview && json.initial_rotation) {
            const sheet = json.initial_rotation;
            if (
              !json.known ||
              sheet.date !== json.date ||
              sheet.slot !== slot ||
              !sheet.days?.length ||
              sheet.metric !== "gain" ||
              sheet.scope !== "concept" ||
              sheet.span !== 1
            )
              owner.errors++;
            call.included = "core-observation/pulse/rotation";
            call.extra = proof(call.included, JSON.stringify(sheet));
            delete json.initial_rotation;
          }
          if (overview) delete json.initial_topic;
          call.proof = proof(
            call.path,
            overview || topic || call.path.endsWith("/rotation")
              ? JSON.stringify(json)
              : body,
          );
        })
        .catch(() => {
          call.proofFailed = true;
        }),
    );
  });
  function finish(req, canceled) {
    const rec = pending.get(req);
    pending.delete(req);
    if (!rec) return;
    const { call, owner } = rec;
    call.end = now() - owner.start;
    call.canceled = canceled;
  }
  page.on("requestfinished", (req) => finish(req, false));
  page.on("requestfailed", (req) => finish(req, true));

  async function measure(id, action, options = {}) {
    if (current) throw Error("先结束上次动作");
    const m = (current = {
      start: now(),
      calls: [],
      checks: [],
      blocked: 0,
      errors: 0,
      options,
    });
    let reason = "",
      readyAt = 0,
      shown = null,
      visibleSignature = null,
      last = "",
      frames = 0,
      ui;
    const calls = () => m.calls.filter((c) => c.take && !c.canceled);
    const contains = (c, key) =>
      c.path.endsWith(key) || c.included?.endsWith(key);
    try {
      await action();
      const quiet = options.quiet || 210;
      while (now() - m.start < 60000) {
        try {
          ui = await page.evaluate(stateOfPage);
        } catch {
          await sleep(25);
          continue;
        }
        const work = calls();
        const end = now() - m.start;
        const matches =
          ui.visible &&
          !ui.busy &&
          (!options.route || ui.route === options.route) &&
          (options.dialog === undefined || ui.dialog === options.dialog) &&
          (!options.check || options.check(ui));
        // A background read can finish well after the visible page has
        // settled. This observation does not relax the completion criteria.
        if (!matches || ui.invalid) {
          shown = null;
          visibleSignature = null;
        } else if (visibleSignature !== ui.signature) {
          visibleSignature = ui.signature;
          shown = end;
        }
        const ready =
          matches &&
          (!options.required ||
            options.required.every(
              (key) =>
                work.some((c) => contains(c, key) && c.status === 200) ||
                (options.reselect &&
                  key === "/pulse/rotation" &&
                  ui.fromOverview),
            )) &&
          !work.some((c) => !c.end);
        if (ready) {
          if (last !== ui.signature || !frames) {
            readyAt = end;
            frames = 0;
          }
          last = ui.signature;
          frames++;
          if (end - readyAt >= quiet && frames >= 2) break;
        } else {
          frames = 0;
          readyAt = 0;
        }
        await sleep(25);
      }
      if (!readyAt || frames < 2 || now() - m.start - readyAt < quiet)
        reason = "target-unconfirmed";
      else if (ui.invalid) reason = "visible-error";
      await Promise.all(m.checks);
    } catch (e) {
      reason = e.name === "TimeoutError" ? "control-timeout" : "action-failed";
    }
    current = null;
    const work = calls();
    const crowdProof = work
      .map((c) => c.crowdProof)
      .filter(Boolean)
      .sort();
    if ((id === "open/crowd" || id === "single/crowd") && !crowdProof.length)
      reason ||= "missing-proof";
    const verified = work.filter((c) => c.proof);
    if (options.focus && new Set(verified.map((c) => c.slot)).size > 1)
      reason ||= "clock-mismatch";
    if (
      options.focus === "slot" &&
      (receipt?.date !== options.date ||
        !receipt.slots.get(options.slot) ||
        verified.some((c) => c.identity !== receipt.slots.get(options.slot)))
    )
      reason ||= "snapshot-mismatch";
    if (
      options.focus === "dates" &&
      (!ui?.hero || !verified.some((c) => c.heading === ui.hero))
    )
      reason ||= "topic-mismatch";
    if (
      options.focus &&
      options.required?.some((key) => !verified.some((c) => contains(c, key)))
    )
      reason ||= "missing-proof";
    if (work.some((c) => c.status >= 400 || c.proofFailed || !c.end))
      reason ||= "request-failed";
    if (m.errors) reason ||= "content-or-script-error";
    const startMs = work.length ? Math.min(...work.map((c) => c.at)) : null;
    const endMs = work.length ? Math.max(...work.map((c) => c.end || 0)) : null;
    const ms = reason ? null : Math.max(1, readyAt, endMs || 0);
    const row = {
      id,
      ok: !reason,
      reason,
      ms,
      shown: reason ? null : shown,
      from: options.from || "",
      group: options.group || "",
      calls: work.length,
      canceled: m.calls.filter((c) => c.canceled).length,
      ignored: m.calls.filter((c) => !c.take).length,
      blocked: m.blocked,
      bytes: work.reduce((a, c) => a + (c.bytes || 0), 0),
      requestAt: startMs,
      steps: readSteps(work),
      lastResponseAt: endMs,
      afterMs: ms !== null && endMs !== null ? ms - endMs : null,
      proof: work.flatMap((c) => [c.proof, c.extra].filter(Boolean)).sort(),
      ...(crowdProof.length ? { crowdProof } : {}),
      serverMs: work.map((c) => c.server).filter(Boolean),
    };
    if (id) output(row);
    if (reason) throw Error((id || "setup") + " " + reason);
    return row;
  }
  return {
    page,
    measure,
    go: (hash) =>
      page.goto(origin + "/" + hash, {
        waitUntil: "domcontentloaded",
        timeout: 45000,
      }),
    close: () => context.close(),
  };
}
