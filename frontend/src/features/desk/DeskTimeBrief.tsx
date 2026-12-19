import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { isCalendarDate } from "../../components/marketDate";
import type { Row } from "../../lib/api";
import {
  briefDirectionBindings,
  BriefDirectionText,
  BriefText,
  briefSections,
} from "../market/IntradayBriefCard";
import { noonRows } from "../market/noonPresentation";
import { stages, stageLabel, type Stage } from "./navigation";
import { Fold, Note } from "./Prototype";
import { ownFrame, stockRows } from "./timeEvidence";
import { sectorAt } from "./slotBoardData";
import DeskSlotMembers from "./DeskSlotMembers";
import { SlotChartButton } from "./DeskStockEntry";

const roleNames: Record<string, string> = {
  leading: "领涨",
  strengthening: "相对走强",
  weakening: "相对回落",
  auction: "竞价",
  sealed: "封板变化",
  broken: "炸板观察",
};
type BriefGroup = { item: Row; roles: string[]; ids: string[] };
type Inspect = (row: Row, point: Row) => void;
type Visit = (code: string) => void;

// The archived roles are independent rankings. Only the record id and role
// may differ. Keep unknown/new evidence fields and the order of stock samples.
function evidenceKey({ id: _id, kind: _kind, ...facts }: Row) {
  return JSON.stringify(facts, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((key) => [key, v[key]]),
        )
      : v,
  );
}

export function groupHighlights(items: Row[], point?: Row) {
  const groups: BriefGroup[] = [];
  const seen = new Map<string, BriefGroup>();
  for (const item of items) {
    if (
      point &&
      (!ownFrame(item, point) ||
        noonRows(item.stocks).some((r) => !ownFrame(r, point)))
    )
      continue;
    const quotes = point?.rotation_sectors;
    const candidates = Array.isArray(quotes)
      ? quotes.filter((q) => q?.instrument_id === item.sector_id)
      : [];
    const merge =
      point &&
      isCalendarDate(point.date) &&
      stages.includes(point.slot) &&
      ["leading", "strengthening", "weakening"].includes(item.kind) &&
      /^\d{6}\.TI$/.test(item.sector_id) &&
      (!Array.isArray(quotes) ||
        (candidates.length === 1 &&
          ownFrame(candidates[0], point) &&
          (!candidates[0].name || candidates[0].name === item.sector_name) &&
          (candidates[0].change_pct == null ||
            candidates[0].change_pct === item.change_pct))) &&
      item.sector_name;
    const key = merge ? evidenceKey(item) : "";
    const prior = key && seen.get(key);
    if (prior) {
      if (!prior.roles.includes(item.kind)) prior.roles.push(item.kind);
      prior.ids.push(item.id);
    } else {
      const group = { item, roles: [item.kind], ids: [item.id] };
      groups.push(group);
      if (key) seen.set(key, group);
    }
  }
  return groups;
}

function StockText({
  item,
  text,
  point,
  inspect,
}: {
  item: Row;
  text: string;
  point?: Row;
  inspect?: Inspect;
}) {
  // A name in prose alone is never sufficient to open a stock.
  const stocks = noonRows(item.stocks);
  const parts = text.split("、");
  return (
    <>
      {parts.map((part, i) => {
        const stock = stocks[i];
        const code = stock?.instrument_id;
        const name = stock?.name;
        const evidence =
          point && stock ? stockRows(point, [stock])[0] : undefined;
        const linked =
          point &&
          evidence &&
          point.slot !== "auction" &&
          inspect &&
          name &&
          /^\d{6}\.(SZ|SH|BJ)$/.test(code) &&
          item.stock_ids?.[i] === code &&
          part.startsWith(name + " ") &&
          stocks.filter((r) => r.name === name || r.instrument_id === code)
            .length === 1;
        return (
          <span className="time-brief-stock" key={i}>
            {linked ? (
              <>
                <span className="desk-stock-entry">
                  <button
                    type="button"
                    className="link desk-evidence-link"
                    title={code + " · " + stageLabel(point.slot) + " 证据"}
                    onClick={() => inspect(evidence, point)}
                  >
                    {name}
                    <ArrowUpRight size={12} aria-hidden />
                  </button>
                  <SlotChartButton snapshot={point} row={evidence} />
                </span>
                <BriefText text={part.slice(name.length)} />
              </>
            ) : (
              <BriefText text={part} />
            )}
            {i < parts.length - 1 && "、"}
          </span>
        );
      })}
    </>
  );
}

/** Split only at wording supplied by the structured renderer. Never infer a
 * metric, a security or a theme from a sentence. Legacy prose stays intact. */
function highlightParts(text: string) {
  const separator = "；代表样本：";
  const pos = text.indexOf(separator);
  if (pos < 0) return { main: text, samples: "", tail: "" };
  const rest = text.slice(pos + separator.length);
  const stop = rest.indexOf("。");
  return {
    main: text.slice(0, pos),
    samples: stop < 0 ? rest : rest.slice(0, stop + 1),
    tail: stop < 0 ? "" : rest.slice(stop + 1),
  };
}

function Highlight({
  group,
  slot,
  point,
  visit,
  inspect,
  choose,
}: {
  group: BriefGroup;
  slot: string;
  point?: Row;
  visit?: Visit;
  inspect?: Inspect;
  choose?: (key: string) => void;
}) {
  const { item, roles, ids } = group;
  const { main, samples, tail } = highlightParts(item.text);
  const name = item.sector_name;
  const direction =
    typeof name === "string" && name && main.startsWith(name + " ");
  const first = main.indexOf("，");
  const stocks = samples && (
    <div className="time-brief-examples">
      <small>代表样本</small>
      <StockText item={item} text={samples} point={point} inspect={inspect} />
    </div>
  );
  const role = (kind: string) => (
    <span className="time-role" data-kind={kind} key={kind}>
      {Object.hasOwn(roleNames, kind) ? roleNames[kind] : "市场"}
    </span>
  );
  const tailText = tail && (
    <BriefDirectionText
      item={{ ...item, text: tail }}
      slot={slot}
      label={stageLabel(slot)}
      onSelectDirection={visit ? (_, code) => visit(code) : undefined}
    />
  );
  if (item.kind === "sealed" || item.kind === "broken") {
    const split = main.indexOf("。") + 1;
    const label = item.kind === "sealed" ? "封板梯队" : "炸板观察";
    return (
      <article className="time-brief-pool">
        <div className="time-brief-heading">
          {choose ? (
            <button
              type="button"
              className="link desk-evidence-link"
              onClick={() =>
                choose(item.kind === "sealed" ? "ladder" : "broken")
              }
            >
              {label}
              <ArrowUpRight size={12} aria-hidden />
            </button>
          ) : (
            role(item.kind)
          )}
          <b>
            <BriefText text={split ? main.slice(0, split) : main} />
          </b>
        </div>
        {stocks}
        {split > 0 && split < main.length && (
          <p>
            <BriefText text={main.slice(split)} />
          </p>
        )}
        {tail && <p>{tailText}</p>}
      </article>
    );
  }
  return (
    <div className="time-brief-line" data-highlight-ids={ids.join(" ")}>
      <div className="time-brief-roles">{roles.map(role)}</div>
      <div>
        {direction && (
          <div className="time-brief-heading">
            {visit && /^\d{6}\.TI$/.test(item.sector_id) ? (
              <button
                type="button"
                className="link desk-evidence-link"
                title={item.sector_id + " · 查看本档方向明细"}
                onClick={() => visit(item.sector_id)}
              >
                {name}
                <ArrowUpRight size={12} aria-hidden />
              </button>
            ) : (
              <b>{name}</b>
            )}
            <BriefText
              text={main.slice(name.length, first < 0 ? undefined : first)}
            />
          </div>
        )}
        <BriefText
          text={direction ? (first < 0 ? "" : main.slice(first + 1)) : main}
        />
        {tailText}
      </div>
      {stocks}
    </div>
  );
}

const statusNames: Record<string, string> = {
  partial: "部分观察",
  missing: "未留存",
  unavailable: "暂无重点",
};

function matchesSource(binding: Row | undefined, point: Row) {
  const receipt = point.board_changes?.source_bindings?.current;
  const digest = point.content_sha256 ?? receipt?.content_sha256;
  return (
    !binding ||
    (!!point.id &&
      binding.snapshot_id === point.id &&
      ownFrame(binding, point) &&
      (!receipt ||
        (receipt.snapshot_id === point.id &&
          (!receipt.source_id || binding.source_id === receipt.source_id))) &&
      (!digest || binding.content_sha256 === digest) &&
      (!binding.collected_end_at ||
        binding.collected_end_at === point.collected_end_at))
  );
}

function sectionBound(
  source: Row,
  point: Row,
  snapshot: Row,
  evidence: Row[],
  samples?: Map<string, Row>,
) {
  if (
    !ownFrame(source, point) ||
    point.slot !== source.slot ||
    (point.date ?? point.trade_date) !== snapshot.date ||
    !matchesSource(source.source_bindings?.current, point) ||
    (evidence.length > 0 &&
      !evidence.some(
        (fact) =>
          fact.slot === point.slot &&
          fact.source_id === point.id &&
          fact.collected_end_at === point.collected_end_at,
      )) ||
    (point.slot !== snapshot.slot &&
      !(
        Date.parse(point.collected_end_at) <=
        Date.parse(snapshot.collected_end_at)
      ))
  )
    return false;
  const prior = source.source_bindings?.previous;
  if (!prior || !samples) return true;
  const slot =
    point.slot === "1000" && !samples.has("0945")
      ? "0935"
      : stages[stages.indexOf(point.slot) - 1];
  const p = samples.get(slot);
  return !!(
    slot !== "auction" &&
    p &&
    p.slot === slot &&
    (p.date ?? p.trade_date) === snapshot.date &&
    matchesSource(prior, p) &&
    Date.parse(p.collected_end_at) <= Date.parse(point.collected_end_at)
  );
}
export function Brief({
  brief,
  slot,
  visit,
  snapshot,
  samples,
  inspect,
  choose,
}: {
  brief?: Row;
  slot: string;
  visit?: Visit;
  snapshot?: Row;
  samples?: Map<string, Row>;
  inspect?: Inspect;
  choose?: (key: string) => void;
}) {
  const [member, show] = useState<{
    slot: string;
    id: string;
    code: string;
  } | null>(null);
  const memberPoint =
    member && (member.slot === slot ? snapshot : samples?.get(member.slot));
  const end = stages.indexOf(slot as Stage);
  const day = snapshot?.date ?? brief?.date;
  const evidence = noonRows(brief?.evidence);
  const sections =
    brief && brief.slot === slot && (!snapshot || ownFrame(brief, snapshot))
      ? briefSections(brief)
          .filter((s) => {
            const i = stages.indexOf(s.slot as Stage);
            return i >= 0 && i <= end;
          })
          .reverse()
      : [];
  if (!sections.length) return <Note>本档未留存可核对的累计简报。</Note>;
  return (
    <>
      {sections.map((s, i) => {
        const current = s.slot === slot;
        const point = current ? snapshot : samples?.get(s.slot);
        const source = noonRows(brief?.sections).find((r) => r.slot === s.slot);
        const binding = source?.source_bindings?.current;
        const unbound =
          source &&
          ((day && source.date && source.date !== day) ||
            (snapshot &&
              (!point ||
                !sectionBound(source, point, snapshot, evidence, samples))));
        const proof =
          point ??
          (day
            ? { date: day, slot: s.slot, id: binding?.snapshot_id }
            : undefined);
        const groups = unbound ? [] : groupHighlights(s.highlights, proof);
        const pool = (g: BriefGroup) =>
          g.item.kind === "sealed" || g.item.kind === "broken";
        const render = (group: BriefGroup, index: number) => {
          const links = briefDirectionBindings(group.item);
          const members =
            point &&
            links.length &&
            links.every(
              ({ id, name }) => sectorAt(point, id)?.quote.name === name,
            )
              ? (code: string) => show({ slot: point.slot, id: point.id, code })
              : undefined;
          return (
            <Highlight
              key={index}
              slot={s.slot}
              group={group}
              point={point}
              inspect={inspect}
              visit={current && visit ? visit : members}
              choose={current ? choose : undefined}
            />
          );
        };
        return (
          <Fold
            key={s.slot}
            expanded={i === 0}
            title={s.label || stageLabel(s.slot)}
            meta={unbound ? "来源待核" : statusNames[s.status] || "摘要"}
          >
            {unbound ? (
              <Note>该段与当日留档无法核对，未引用其内容。</Note>
            ) : (
              <div className="time-brief">
                <p className="time-brief-overview">
                  <BriefText text={s.summary || "没有可用的本档摘要。"} />
                </p>
                {groups.filter((g) => !pool(g)).map(render)}
                {groups.some(pool) && (
                  <div className="time-brief-pools">
                    {groups.filter(pool).map(render)}
                  </div>
                )}
                {s.comparison_note && (
                  <p className="sub">{s.comparison_note}</p>
                )}
              </div>
            )}
          </Fold>
        );
      })}
      {member && memberPoint?.id === member.id && (
        <DeskSlotMembers
          snapshot={memberPoint}
          code={member.code}
          close={() => show(null)}
        />
      )}
    </>
  );
}
