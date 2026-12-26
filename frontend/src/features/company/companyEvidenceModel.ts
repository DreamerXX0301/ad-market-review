import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";

export const companyPath = "/market/company-evidence";

export type AnnualRow = {
  year: number;
  profit: number;
  published_date: string;
  updated_date: string | null;
  source: "eastmoney-annual" | "fuyao";
  fetched_at: string;
  url: string | null;
};

export type Disclosure = {
  announcement_id: string;
  title: string;
  kind: "filed" | "pending" | "closed" | "closure";
  source: "cninfo";
  url: string;
  published_date: string;
  fetched_at: string;
};

export type CompanyView = {
  annual: {
    state:
      | "unknown"
      | "flat"
      | "profit"
      | "loss"
      | "loss_streak"
      | "profit_streak"
      | "outstanding";
    year: number;
    streak: number;
    rows: AnnualRow[];
    reason: string | null;
  };
  investigation: {
    state: "unknown" | "filed" | "pending" | "closed";
    events: Disclosure[];
    count: number;
    reason: string;
    windows: {
      source: "verification" | "research" | "archive" | "recent";
      start: string;
      end: string;
      complete: boolean;
      fetched_at: string;
    }[];
  };
  risk_reasons: ("loss_streak" | "pending")[];
  fetched_at: string | null;
  notes: string[];
};

export type VerificationTask = {
  job_id: string;
  status:
    | "queued"
    | "running"
    | "paused"
    | "succeeded"
    | "partial"
    | "failed"
    | "cancelled"
    | "no_change";
};

export type CompanyItem = {
  instrument_id: string;
  as_of: string;
  can_verify: boolean;
  task: VerificationTask | null;
  dated: CompanyView;
  latest: CompanyView | null;
};

export type CompanyBatch = {
  version: "company-evidence-v1";
  date: string;
  data_end: string;
  snapshot_id: string;
  verification_available: boolean;
  auto_on_open?: boolean;
  items: Record<string, CompanyItem>;
};

export function companyEndpoint(day: string, ids: string[]) {
  const unique = [...new Set(ids)].sort();
  if (
    !isCalendarDate(day) ||
    !unique.length ||
    unique.length > 20 ||
    !unique.every((id) => /^\d{6}\.(SH|SZ|BJ)$/.test(id))
  )
    return null;
  return (
    companyPath +
    "?" +
    new URLSearchParams({ date: day, instrument_ids: unique.join(",") })
  );
}

function validNotice(row: Disclosure, id: string, day: string) {
  if (
    !row ||
    !isCalendarDate(row.published_date) ||
    row.published_date > day ||
    typeof row.title !== "string" ||
    !row.title ||
    row.source !== "cninfo" ||
    !["filed", "pending", "closed", "closure"].includes(row.kind) ||
    typeof row.announcement_id !== "string" ||
    !/^\d{1,30}$/.test(row.announcement_id) ||
    typeof row.url !== "string" ||
    !row.url.startsWith("https://www.cninfo.com.cn/new/disclosure/detail?")
  )
    return false;
  const url = new URL(row.url),
    params = url.searchParams;
  if (
    url.hash ||
    [...params.keys()].some(
      (key) =>
        !["stockCode", "announcementId", "announcementTime", "orgId"].includes(
          key,
        ),
    )
  )
    return false;
  return [
    ["stockCode", id.slice(0, 6)],
    ["announcementId", row.announcement_id],
    ["announcementTime", row.published_date],
  ].every(
    ([key, value]) =>
      params.getAll(key).length === 1 && params.get(key) === value,
  );
}

function matchesProfit(annual: CompanyView["annual"]) {
  const { rows, state, streak } = annual;
  if (state === "unknown") return streak === 0;
  if (state === "flat") return rows[0]?.profit === 0 && streak === 0;
  const negative = state === "loss" || state === "loss_streak";
  const single = state === "loss" || state === "profit";
  if (single ? streak !== 1 : streak < (state === "outstanding" ? 3 : 2))
    return false;
  return rows
    .slice(0, streak)
    .every((row) => (negative ? row.profit < 0 : row.profit > 0));
}

function validView(view: CompanyView, id: string, day: string, later: boolean) {
  const financial = view?.annual,
    filing = view?.investigation;
  const captured = (v: unknown): v is string =>
    typeof v === "string" &&
    v.endsWith("+08:00") &&
    isCalendarDate(v.slice(0, 10)) &&
    Number.isFinite(Date.parse(v)) &&
    view.fetched_at !== null &&
    v <= view.fetched_at;
  const year = Number(day.slice(0, 4));
  return (
    !!financial &&
    !!filing &&
    (view.fetched_at === null
      ? !later
      : captured(view.fetched_at) &&
        view.fetched_at.slice(0, 10) > day === later) &&
    Array.isArray(view.notes) &&
    view.notes.every((note) => typeof note === "string") &&
    Array.isArray(view.risk_reasons) &&
    view.risk_reasons.every(
      (risk) =>
        (risk === "loss_streak" && financial.state === risk) ||
        (risk === "pending" && filing.state === risk),
    ) &&
    [
      "unknown",
      "profit",
      "flat",
      "loss",
      "loss_streak",
      "profit_streak",
      "outstanding",
    ].includes(financial.state) &&
    (financial.reason == null || typeof financial.reason === "string") &&
    Number.isInteger(financial.year) &&
    (financial.year === year - 1 ||
      (day.slice(5, 7) < "05" && financial.year === year - 2)) &&
    Array.isArray(financial.rows) &&
    financial.rows.length <= 5 &&
    Number.isInteger(financial.streak) &&
    financial.streak >= 0 &&
    financial.streak <= financial.rows.length &&
    financial.rows.every(
      (r, index) =>
        r &&
        Number.isInteger(r.year) &&
        r.year <= financial.year &&
        r.year > financial.year - 5 &&
        (!index || r.year < financial.rows[index - 1].year) &&
        (index >= financial.streak || r.year === financial.year - index) &&
        Number.isFinite(r.profit) &&
        (r.source === "eastmoney-annual" || r.source === "fuyao") &&
        r.source === financial.rows[0].source &&
        isCalendarDate(r.published_date) &&
        captured(r.fetched_at) &&
        r.published_date >= r.year + "-12-31" &&
        r.published_date <= day &&
        r.published_date <= r.fetched_at.slice(0, 10) &&
        (r.updated_date == null ||
          (isCalendarDate(r.updated_date) &&
            r.updated_date >= r.published_date &&
            r.updated_date <= day &&
            r.updated_date <= r.fetched_at.slice(0, 10))) &&
        (r.url === null ||
          (r.source === "eastmoney-annual" &&
            r.url ===
              "https://data.eastmoney.com/stockcalendar/" +
                id.slice(0, 6) +
                ".html")),
    ) &&
    matchesProfit(financial) &&
    ["unknown", "filed", "pending", "closed"].includes(filing.state) &&
    typeof filing.reason === "string" &&
    Array.isArray(filing.events) &&
    Number.isInteger(filing.count) &&
    filing.count >= filing.events.length &&
    filing.events.length <= 10 &&
    Array.isArray(filing.windows) &&
    filing.events.every(
      (r) =>
        validNotice(r, id, day) &&
        captured(r.fetched_at) &&
        filing.windows.some(
          (w) =>
            w &&
            w.start <= r.published_date &&
            r.published_date <= w.end &&
            w.fetched_at === r.fetched_at,
        ),
    ) &&
    filing.windows.every(
      (w) =>
        w &&
        ["verification", "research", "archive", "recent"].includes(w.source) &&
        isCalendarDate(w.start) &&
        isCalendarDate(w.end) &&
        w.start <= w.end &&
        w.end <= day &&
        captured(w.fetched_at) &&
        w.end <= w.fetched_at.slice(0, 10),
    ) &&
    (financial.state === "unknown" ||
      financial.rows[0]?.year === financial.year) &&
    (filing.state === "unknown" || filing.events.length > 0)
  );
}

function validTask(value: VerificationTask) {
  return (
    typeof value?.job_id === "string" &&
    /^[\w-]{1,120}$/.test(value.job_id) &&
    [
      "queued",
      "running",
      "paused",
      "succeeded",
      "partial",
      "failed",
      "cancelled",
      "no_change",
    ].includes(value.status)
  );
}

export function companyAt(
  batch: CompanyBatch | null,
  id: string,
  day: string,
  snapshot?: string,
) {
  const item = batch?.items?.[id];
  if (
    !snapshot ||
    !item ||
    batch?.version !== "company-evidence-v1" ||
    batch.snapshot_id !== snapshot ||
    batch.date !== day ||
    !isCalendarDate(batch.data_end) ||
    batch.data_end < day ||
    item.instrument_id !== id ||
    item.as_of !== day ||
    typeof item.can_verify !== "boolean" ||
    (item.task != null && !validTask(item.task)) ||
    !validView(item.dated, id, day, false) ||
    (item.latest &&
      (day !== batch.data_end || !validView(item.latest, id, day, true)))
  )
    return null;
  return item;
}

export type CompanyMark = {
  label: string;
  tone: "risk" | "caution" | "profit" | "loss" | "record" | "highlight";
};

export function companyMarks(view?: CompanyView | null): CompanyMark[] {
  if (!view) return [];
  const { annual, investigation } = view;
  const marks: CompanyMark[] = [];
  if (annual.state === "profit_streak" || annual.state === "outstanding")
    marks.push({ label: "连续 " + annual.streak + " 年盈利", tone: "profit" });
  if (annual.state === "profit")
    marks.push({ label: annual.year + " 年盈利", tone: "profit" });
  if (annual.state === "loss_streak")
    marks.push({ label: "连续 " + annual.streak + " 年亏损", tone: "loss" });
  if (annual.state === "loss")
    marks.push({ label: annual.year + " 年亏损", tone: "loss" });
  if (view.risk_reasons.length) marks.push({ label: "高风险", tone: "risk" });
  if (investigation.state === "pending")
    marks.push({ label: "披露时尚未结案", tone: "caution" });
  if (investigation.state === "filed")
    marks.push({ label: "立案披露", tone: "caution" });
  if (investigation.state === "closed")
    marks.push({ label: "立案及结案披露", tone: "record" });
  if (annual.state === "outstanding")
    marks.push({ label: "业绩突出", tone: "highlight" });
  return marks;
}

export function verificationMatches(
  value: Row,
  id: string,
  day: string,
  snapshot: string,
  job?: string,
) {
  // The workbench poll projects out instrument_id/snapshot_id. Its job ID
  // must be the one bound to this instrument by POST or the dated read.
  const plan = value?.parameters;
  return (
    validTask(value as VerificationTask) &&
    value.target_date === day &&
    plan?.operation === "company_verification" &&
    (job
      ? value.job_id === job &&
        (!plan.instrument_id || plan.instrument_id === id)
      : plan.instrument_id === id) &&
    (!plan.snapshot_id || plan.snapshot_id === snapshot)
  );
}
