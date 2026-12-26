import { isCalendarDate } from "../../../components/marketDate";
import type { Page, Panel } from "./model";

export type Tool = "rotation" | "replay";
export const owner = { rotation: "sectors", replay: "market" } as const;
export function toolOf(page: string | null): page is Tool {
  return page === "rotation" || page === "replay";
}
export function hashParts(hash: string) {
  const [name, raw] = hash.split("?");
  return { route: name.slice(1), q: new URLSearchParams(raw) };
}
export function corePage(hash: string): Page {
  const { q } = hashParts(hash);
  const s = q.get("pulse");
  return s === "main" ||
    s === "hand" ||
    s === "crowd" ||
    s === "cases" ||
    toolOf(s)
    ? s
    : "manual";
}
export function point(q: URLSearchParams) {
  const v = q.get("slot");
  return v && /^(?:0935|0945|1000|1030|1100|noon|1330|1400|1430|close)$/.test(v)
    ? v
    : "latest";
}
export function topicKey(q: URLSearchParams) {
  const v = q.get("topic");
  return v && /^[0-9A-Za-z._-]{1,32}$/.test(v) ? v : "";
}
export function coreLink(
  page: Exclude<Page, Tool>,
  date?: string,
  topic?: string,
  slot?: string,
) {
  const q = new URLSearchParams();
  if (page !== "manual") q.set("pulse", page);
  if (date && isCalendarDate(date)) q.set("date", date);
  if (topic) q.set("topic", topic);
  if (slot && slot !== "latest") q.set("slot", slot);
  return "#core-observation" + (q.size ? "?" + q : "");
}
/** Only an explicit closing view may open the report. A historical snapshot stays pinned. */
export function isBrief(hash: string) {
  const { route, q } = hashParts(hash);
  return (
    route === "core-observation" &&
    !q.has("pulse") &&
    !q.has("view") &&
    q.get("section") === "close" &&
    (!q.has("slot") || q.get("slot") === "close")
  );
}
export function briefLink(day?: string, topic?: string) {
  const pinned = day && isCalendarDate(day) ? day : undefined;
  const link = coreLink("manual", pinned, topic, pinned ? "close" : undefined);
  return link + (link.includes("?") ? "&" : "?") + "section=close";
}
/** The native date picker also drives the combined list at a pinned snapshot. */
export function manualDateLink(hash: string, day: string | null) {
  const { q } = hashParts(hash);
  if (isBrief(hash)) return briefLink(day ?? undefined, topicKey(q));
  if (!day) return coreLink("manual");
  return coreLink("manual", day, topicKey(q), point(q));
}
export function marketTool(hash: string) {
  const { q, route } = hashParts(hash);
  const key = q.get("pulse");
  return toolOf(key) && owner[key] === route ? key : null;
}
// Return only to a known local page. Do not carry nested return URLs, tokens or drawer state.
export function returnTarget(hash: string) {
  const { q, route } = hashParts(hash);
  if (!["core-observation", "intraday", "sectors", "market"].includes(route))
    return "";
  const keys =
    route === "core-observation"
      ? ["date", "pulse", "topic", "slot", "study"]
      : ["date", "slot", "section", "view", "scope", "index"];
  const back = new URLSearchParams();
  for (const key of keys) {
    const value = q.get(key);
    if (!value || !/^[-0-9a-zA-Z._]{1,48}$/.test(value)) continue;
    if (key === "date" && !isCalendarDate(value)) continue;
    if (
      key === "pulse" &&
      !["main", "hand", "manual", "cases", "crowd"].includes(value)
    )
      continue;
    back.set(key, value);
  }
  if (isBrief(hash)) back.set("section", "close");
  return "#" + route + (back.size ? "?" + back : "");
}
export function toolLink(
  page: Tool,
  day?: string,
  options: {
    topic?: string;
    slot?: string;
    from?: string;
    scope?: string;
    index?: string;
  } = {},
) {
  const q = new URLSearchParams({ pulse: page });
  if (day && isCalendarDate(day)) q.set("date", day);
  const { topic, slot, from, scope, index } = options;
  if (topic) q.set("topic", topic);
  if (slot && slot !== "latest") q.set("slot", slot);
  if (scope && ["industry", "concept", "branch"].includes(scope))
    q.set("scope", scope);
  if (index && /^[0-3]$/.test(index)) q.set("index", index);
  const back = from && returnTarget(from);
  if (back && hashParts(back).route !== owner[page]) q.set("back", back);
  return "#" + owner[page] + "?" + q;
}
export function toolDateLink(next: string, current: string) {
  if (!marketTool(current)) return next;
  const { route, q } = hashParts(current),
    to = hashParts(next);
  if (to.route !== route) return next;
  const date = to.q.get("date");
  if (date) q.set("date", date);
  else q.delete("date");
  return "#" + route + "?" + q;
}
export function legacyTool(hash: string) {
  const page = corePage(hash),
    { route, q } = hashParts(hash);
  if (route !== "core-observation" || !toolOf(page)) return "";
  const day = q.get("date") || undefined;
  return toolLink(page, day, {
    topic: topicKey(q),
    slot: point(q),
    from: coreLink("main", day, topicKey(q), point(q)),
  });
}
export function followPanel(
  page: Panel,
  src: Panel,
  date: string,
  topic: string,
  slot: string,
  scope?: string,
) {
  if (toolOf(page))
    return toolLink(page, date, {
      topic,
      slot,
      scope,
      from: toolOf(src) ? undefined : location.hash,
    });
  return coreLink(page, date, topic, slot);
}

export function workspaceDestination(
  page: Panel,
  hash: string,
  marketDay?: string,
) {
  const { route, q } = hashParts(hash);
  const core = route === "core-observation";
  const day = core ? q.get("date") || undefined : undefined;
  const scope = core || route === "intraday" || !!marketTool(hash);
  const slot = scope ? point(q) : "latest";
  const topic = scope ? topicKey(q) : "";
  if (toolOf(page))
    return toolLink(page, day || marketDay, { slot, topic, from: hash });
  return coreLink(page, day, core ? topic : undefined, core ? slot : undefined);
}
