import { useState } from "react";
import { ArrowRight, ArrowUpRight } from "lucide-react";
import type { Row } from "../../lib/api";
import { integer, num } from "../../lib/format";
import { BriefText } from "../market/IntradayBriefCard";
import { closeStateLabel } from "../market/noonClosePresentation";
import { noonLines, noonNumber, noonRows } from "../market/noonPresentation";
import { Change, Note } from "./Prototype";
import { stageHref, stageLabel } from "./navigation";
import {
  afternoonSlots,
  noonCount,
  noonObjective,
  noonSectorCode,
  noonSubject,
} from "./noonData";
import { CheckStatus, type NoonCheck } from "./DeskNoonClose";
import type { NoonStockCells } from "./DeskNoonEvidence";
import DeskSlotMembers from "./DeskSlotMembers";
import { NoonSectorDialog } from "./DeskNoonArchive";

function WatchOutcome({ row, sector }: { row: Row | null; sector: boolean }) {
  if (!row) return <span className="noon-gap">未匹配同一条核验记录</span>;
  return (
    <div className="noon-watch-facts">
      <span>
        收盘 {num(noonNumber(row.close_price), sector ? 3 : 2)}{" "}
        <Change value={row.close_change_pct} />
      </span>
      <span>
        午后 <Change value={row.afternoon_change_pct} />
      </span>
      {!sector && <small>{closeStateLabel(row)}</small>}
      {row.reason && <small className="noon-gap">{row.reason}</small>}
    </div>
  );
}

function Reference({ row, sector }: { row: Row; sector: boolean }) {
  return (
    <div className="noon-watch-facts">
      <span>
        {sector ? "午间点位" : "午间价"}{" "}
        <b>{num(noonNumber(row.latest_price), sector ? 3 : 2)}</b>
      </span>
      {sector ? (
        <span>
          成员可比 {integer(noonCount(row.member_coverage?.valid))} /{" "}
          {integer(noonCount(row.member_coverage?.total))}
        </span>
      ) : (
        <>
          <span>开盘 {num(noonNumber(row.open))}</span>
          <span>已见高 {num(noonNumber(row.high))}</span>
          <span>已见低 {num(noonNumber(row.low))}</span>
        </>
      )}
    </div>
  );
}

export default function NoonWatch({
  date,
  workbench,
  payload,
  samples,
  stock,
  check,
  reviewing,
  canCompare,
  onReview,
  onReplay,
}: {
  date: string;
  workbench?: Row;
  payload: Row;
  samples: Map<string, Row>;
  stock: NoonStockCells;
  check: NoonCheck;
  reviewing: boolean;
  canCompare: boolean;
  onReview: (review: boolean) => void;
  onReplay?: (id: string) => void;
}) {
  const [members, showMembers] = useState("");
  const [chart, showChart] = useState<Row | null>(null);
  const sample = samples.get("noon");
  const slots = afternoonSlots(samples);
  const review = reviewing && canCompare ? check.review : null;
  const lines = noonRows(workbench?.afternoon);
  if (!lines.length || !workbench)
    return (
      <Note>
        {noonLines(payload.analysis?.afternoon).join(" ") ||
          "没有可用的午后观察条件。"}
      </Note>
    );
  const groups = [
    {
      label: "个股观察",
      sector: false,
      prompt: "对照开盘与午间已见高低价，核对午后表现和最终池状态。",
    },
    {
      label: "方向观察",
      sector: true,
      prompt: "核对板块走势与留档成员广度是否同向。",
    },
  ];
  const targets = lines.filter((r) => r.kind !== "missing");
  return (
    <>
      {targets.length > 0 && (
        <div className="noon-overline">
          <h3>{reviewing ? "午后观察 · 事后核对" : "午后观察 · 午间原档"}</h3>
          {(canCompare || slots.length > 0 || reviewing) && (
            <button
              type="button"
              className="btn small"
              onClick={() => onReview(!reviewing)}
            >
              {reviewing ? "返回午间原档" : "事后核对"} <ArrowRight size={14} />
            </button>
          )}
          {reviewing && slots.length > 0 && (
            <nav className="wrap" aria-label="午后实采档位">
              <span className="meta">午后实采</span>
              {slots.map((slot) => (
                <a key={slot} href={stageHref(date, slot)} className="link">
                  {stageLabel(slot)} <ArrowUpRight size={13} />
                </a>
              ))}
            </nav>
          )}
        </div>
      )}
      {reviewing &&
        (canCompare ? (
          <CheckStatus check={check} closeId={samples.get("close")?.id} />
        ) : (
          <Note warm>未留存可匹配的收盘档位，保留午间观察。</Note>
        ))}
      {review && (
        <p className="sub">
          核验修订 {integer(noonCount(review.revision))} ·
          收盘涨幅相对前收，午后涨跌相对午间价。只并列客观结果，不判定观察是否兑现。
        </p>
      )}
      {groups.map(({ label, sector, prompt }) => {
        const records = targets.filter((r) => (r.kind === "sector") === sector);
        if (!records.length) return null;
        const scopes = [...new Set(records.flatMap((r) => noonLines(r.scope)))];
        return (
          <section className="noon-watch-group" key={label}>
            <div className="noon-watch-title">
              <h3>
                {label} · {records.length}
              </h3>
              <span>{prompt}</span>
            </div>
            {records.map((r, i) => {
              const row = noonSubject(r, workbench, date);
              const code = sector ? noonSectorCode(sample, row) : null;
              const objective = noonObjective(r, row, workbench, review);
              return (
                <div
                  className={"noon-watch-row" + (review ? " has-result" : "")}
                  key={i}
                >
                  <div className="noon-watch-name">
                    {!row ? (
                      <b>{r.label || "对象待核"}</b>
                    ) : sector ? (
                      <>
                        <button
                          type="button"
                          className="link"
                          disabled={!code}
                          title={
                            code
                              ? "查看午间板块 K 线"
                              : "缺少匹配的午间方向档位"
                          }
                          onClick={() => showChart(row)}
                        >
                          {row.name || row.instrument_id}{" "}
                          <ArrowUpRight size={13} />
                        </button>
                        <small>
                          {row.kind === "industry" ? "行业" : "概念"} ·{" "}
                          {row.instrument_id}
                        </small>
                      </>
                    ) : (
                      stock.name(row)
                    )}
                  </div>
                  <div>
                    {!sector && row && (
                      <small>
                        {r.kind === "negative_feedback"
                          ? "高位回落"
                          : r.kind === "prior_ladder"
                            ? "昨日接力"
                            : "昨日原关注"}
                      </small>
                    )}
                    <BriefText text={r.evidence || "本档未留存依据。"} />
                    {code && (
                      <button
                        type="button"
                        className="link noon-members"
                        onClick={() => showMembers(code)}
                        aria-label={"查看" + row?.name + "午间成分股"}
                      >
                        成分股 <ArrowRight size={12} />
                      </button>
                    )}
                  </div>
                  {row ? (
                    <Reference row={row} sector={sector} />
                  ) : (
                    <span className="noon-gap">
                      {r.condition || "未匹配同一份午间记录。"}
                    </span>
                  )}
                  {review && <WatchOutcome row={objective} sector={sector} />}
                </div>
              );
            })}
            <details className="noon-original">
              <summary>{label}原文与口径</summary>
              {records.map((r, i) => (
                <p key={i}>
                  <b>{r.label}</b>{" "}
                  <BriefText text={r.condition || "未留存核对条件。"} />
                </p>
              ))}
              {scopes.map((s) => (
                <p className="sub" key={s}>
                  {s}
                </p>
              ))}
            </details>
          </section>
        );
      })}
      {lines
        .filter((r) => r.kind === "missing")
        .map((r, i) => (
          <Note key={i}>
            {[r.label, r.evidence, r.condition, r.scope]
              .filter(Boolean)
              .join(" ")}
          </Note>
        ))}
      {members && sample && (
        <DeskSlotMembers
          snapshot={sample}
          code={members}
          close={() => showMembers("")}
        />
      )}
      {chart && sample && (
        <NoonSectorDialog
          topic={{ ...chart, topic_code: chart.instrument_id }}
          snapshotId={sample.id}
          initialView="chart"
          onStock={onReplay}
          onClose={() => showChart(null)}
        />
      )}
    </>
  );
}
