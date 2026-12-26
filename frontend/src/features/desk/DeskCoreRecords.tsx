import { useState, type ReactNode } from "react";
import { slotCutoff } from "./stockTrendTarget";
import { useApi } from "../../lib/api";
import { ErrorBox, Loading } from "../../components/UI";
import RelatedTags from "./RelatedTags";
import { ArrowUpRight } from "lucide-react";
import { num, integer, dateTime } from "../../lib/format";
import { marketPageLink } from "../../components/marketViewDate";
import type { ManualWorkspace as Model } from "../core-observation/ManualCoreObservation";
import {
  knownNumber,
  manualDayPath,
  sessionCadence,
  type ManualSlot,
  groupFirstPositive,
  memberInGroup,
  manualEvidenceTime,
  manualTime,
  manualStatus,
  type ManualSession,
  type ManualItem,
  type ManualMember,
  type ManualQuote,
} from "../core-observation/coreManualApi";
import {
  ReadingMark,
  SignedReadingText,
  CloseLabel,
  closeLevelTone,
} from "../core-observation/ManualReadingMarks";
import {
  stageNames,
  basisName,
  priceLevel,
  closeBoards,
  intradayBoards,
  observedLevelReading,
} from "../core-observation/ManualCoreRecords";
import { IntradayPaths } from "../core-observation/ManualSessionReading";
import { Change, Head, Note, DataRows, Reading, Fold } from "./Prototype";
import { Field, Sheet, Pills } from "./DeskControls";
import {
  orderCore,
  dropFromHigh,
  official,
  reasonText,
  scopedSlots,
  hotTopics,
  slotWindow,
  corePeers,
} from "./coreData";
type Stock = (
  row: ManualMember,
  rows?: ManualMember[],
  through?: string | null,
) => ReactNode;
type Props = { model: Model; session: ManualSession; stock: Stock };
const text = (s?: string | null) =>
  s ? <SignedReadingText text={s} /> : <>—</>;

export function CoreProof({
  item: r,
  day,
  close,
  stock,
  members,
  active,
}: {
  item: ManualItem;
  day: string;
  close: () => void;
  stock: Stock;
  members: ManualItem[];
  active?: ManualSlot;
}) {
  const peers = corePeers(r, members, active);
  const q = official(r, day),
    ob = r.close_observation,
    pull = r.pullback,
    prior = r.prior_movement,
    auction = ob?.auction_to_close;
  return (
    <Sheet title={r.name + " · 走势依据"} close={close}>
      <div className="spread wrap">
        {stock(r)}
        <b>
          {day} · {q ? "正式收盘" : r.sampled_at ? "盘中留样" : "报价待核验"}
        </b>
      </div>
      {r.hot && (
        <section className="stack core-evidence">
          <div className="spread wrap">
            <h3>入选热点依据</h3>
            <span className="tag">当日 {r.hot.first_slot} 首入</span>
          </div>
          <RelatedTags row={hotTopics(r)} date={day} />
          {r.hot.origins.map((g) => (
            <Fold
              key={g.source_id + g.name}
              title={
                g.name +
                (g.member.height ? " · " + g.member.height + " 板" : "")
              }
              meta={g.date + " · " + manualEvidenceTime(g.available_at)}
              expanded
            >
              <p>
                {g.reason}。{g.member.event && "原涨停原因 · " + g.member.event}
                {g.member.change_pct != null && (
                  <>
                    入选时涨幅 <Change value={g.member.change_pct} />
                  </>
                )}
              </p>
              <small className="sub">
                原始证据 {g.source_id} · {g.source_sha256}
              </small>
            </Fold>
          ))}
        </section>
      )}
      <Reading
        items={[
          ["正式收盘", num(q?.price), <Change value={q?.change_pct} />],
          ["最近采样", num(r.price), manualEvidenceTime(r.sampled_at)],
          ["采样高点", num(pull?.peak_price), pull?.peak_slot],
          [
            "采样高点至终点",
            <Change value={pull?.change_pct} />,
            basisName(pull?.basis),
          ],
          ["当日最高", num(ob?.high)],
          ["高点至收盘", <Change value={dropFromHigh(r, day)} />],
        ]}
      />
      <p className="sub">
        首次留样上涨 ·{" "}
        {r.first_positive_slot
          ? r.first_positive_slot +
            (r.first_positive_state === "observed_after_nonpositive"
              ? " · 由非正转正"
              : " · 首见，起点待核")
          : r.first_positive_state === "not_seen"
            ? "留样中未见上涨"
            : "报价待核验"}
      </p>
      <Fold
        title="同档行业与题材对照"
        meta={
          active
            ? active.slot + " · 同池 " + peers.length + " 只可比"
            : "暂无可比档位"
        }
        expanded={peers.length > 0}
      >
        {peers.length ? (
          <>
            <DataRows
              rows={peers}
              size={6}
              caption="同档对照"
              sortBy={[
                (r) => r.item.name,
                (r) => r.names.join("、"),
                (r) => r.item.change_pct,
                (r) => r.gap,
              ]}
              rowKey={(row) => row.item.instrument_id}
              heads={["股票", "共同归属", "当档涨幅", "相差（百分点）"]}
              cells={(row, _, ordered) => [
                stock(
                  row.item,
                  ordered.map((peer) => peer.item),
                ),
                <span className="ui-wrap">{row.names.join("、")}</span>,
                <Change value={row.item.change_pct} />,
                <span
                  className={row.gap > 0 ? "up" : row.gap < 0 ? "dn" : "flat"}
                >
                  {row.gap > 0 ? "+" : ""}
                  {num(row.gap)}
                </span>,
              ]}
            />
            <small className="sub">
              差值按对照股减去 {r.name}{" "}
              的当档涨幅计算。只比较池内同档报价和同源归属，不代表整个板块。
            </small>
          </>
        ) : (
          <p className="sub">
            同档可核报价或原行业题材归属不足，未用其他时点代替。
          </p>
        )}
      </Fold>
      {ob && (
        <div className="report-chunk">
          <h3>
            <CloseLabel observation={ob} />
          </h3>
          <p>{text(ob.detail)}</p>
          {ob.last_sample_slot && (
            <small>
              末档 {ob.last_sample_slot} · {num(ob.last_sample_price)} 元
            </small>
          )}
        </div>
      )}
      {pull && (
        <p className="sub">
          {pull.peak_slot} 采样高点 {num(pull.peak_price)} 元 → {pull.end_slot}{" "}
          {basisName(pull.basis)} {num(pull.end_price)}{" "}
          元。全天最高价单独取正式日线。
        </p>
      )}
      {q && (
        <div className="ui-links">
          {closeBoards[q.board_type || ""] || "板况待核验"}{" "}
          {q.board_count && q.board_count > 0 ? q.board_count + " 板" : ""} ·
          正式发布 {q.published_at ? dateTime(q.published_at) : "时间待核验"}
        </div>
      )}
      {auction && q && (
        <Fold title="竞价至收盘" meta={auction.verdict}>
          <Reading
            items={[
              ["前收", num(auction.previous_close)],
              [
                "竞价",
                num(auction.auction_price),
                <Change value={auction.auction_pct} />,
              ],
              [
                "正式收盘",
                num(auction.close_price),
                <Change value={auction.close_pct} />,
              ],
              ["涨幅变化", num(auction.change_pp) + " 个百分点"],
            ]}
          />
          <p>{text(auction.detail)}</p>
          <p className="sub">
            竞价 {auction.auction_snapshot_id} · 收盘 {auction.close_generation}
          </p>
        </Fold>
      )}
      <Fold title="价位与判定" meta="手动线与自动参考" expanded>
        {priceLevel("手动支撑", r.support)}
        {priceLevel("手动压力", r.resistance)}
        {ob?.level_references?.map((level, i) => (
          <div className="report-chunk" key={i}>
            <b>
              <ReadingMark tone={closeLevelTone(level.state)}>
                {level.label} · {num(level.lower)}
                {level.upper !== level.lower ? " – " + num(level.upper) : ""}
              </ReadingMark>
            </b>
            <p>{text(level.detail)}</p>
            <small className="sub">
              {level.basis === "automatic" ? "自动价位" : "上一交易日参照"} ·{" "}
              {level.basis_date} · {level.source_id} {level.batch_id}
            </small>
          </div>
        ))}
        {ob?.level_reference_note && (
          <p className="sub">{ob.level_reference_note}</p>
        )}
      </Fold>
      {prior && (
        <Fold
          title="采样前的价格表现"
          meta={prior.basis_date || "依据日待核验"}
        >
          <Reading
            items={[
              ["近 3 日", <Change value={prior.returns_3d_pct} />],
              ["近 5 日", <Change value={prior.returns_5d_pct} />],
            ]}
          />
          <div className="elastic">
            {prior.closes?.map((item) => (
              <span className="tag" key={item.date}>
                {item.date} · {num(item.price)}
              </span>
            ))}
          </div>
          <small className="sub">{prior.reason || prior.source_id}</small>
        </Fold>
      )}
      {r.session_reading?.latest ? (
        <IntradayPaths members={[r]} />
      ) : (
        <Note>没有可核验的连续留样。缺少档位时不插值。</Note>
      )}
    </Sheet>
  );
}

function QuoteEvidence({ row: r }: { row: ManualQuote }) {
  const obs = r.observation,
    board = r.intraday_board;
  return (
    <div className="report-chunk">
      <div className="spread wrap">
        <h3>
          {r.name} · {num(r.price)} <Change value={r.change_pct} />
        </h3>
        <span className="sub">
          {manualEvidenceTime(r.sampled_at) || "采样时间缺失"} ·{" "}
          {r.clock_quality === "batch_time_only"
            ? "仅批次时间"
            : manualStatus(r.state)}
        </span>
      </div>
      {obs ? (
        <>
          <ReadingMark tone={obs.tone}>{obs.label}</ReadingMark>
          <p>{text(obs.detail)}</p>
          <small className="sub">
            {observedLevelReading(obs, "本档").filter(Boolean).join(" · ")}
          </small>
        </>
      ) : (
        <p>{reasonText(r.reason) || "没有可核验的本档走势。"}</p>
      )}
      {board && (
        <p>
          {intradayBoards[board.state] || "盘中板况待核"} ·{" "}
          {manualEvidenceTime(board.observed_at)} · {board.source_id}
        </p>
      )}
      <small className="sub">
        来源 {r.source_id || "待核验"} · 原始指纹 {r.source_sha256 || "待核验"}
      </small>
    </div>
  );
}

export function CoreFive({ model: m, session, stock }: Props) {
  const delivery = session.delivery;
  const [filter, set] = useState("saved"),
    [chosen, choose] = useState("");
  const slots = scopedSlots(session, m.group),
    saved = slots.filter((a) => a.state === "saved"),
    gaps = slots.filter((a) => a.hasGap);
  const latest = [...saved].reverse().find((a) => a.observed > 0);
  const entries = slots.filter(
    (x) =>
      filter === "all" ||
      (filter === "missing" && x.hasGap) ||
      x.state === filter,
  );
  const selection =
    entries.find((x) => x.slot.slot === chosen) ||
    entries.find((r) => r === latest) ||
    entries[0];
  const first = groupFirstPositive(session, m.group);
  const cadence = sessionCadence(session.slots);
  const selected = selection?.slot;
  const request = useApi<{ date: string; slot: ManualSlot | null }>(
    selected?.compact
      ? manualDayPath("session", session.date) +
          "&slot=" +
          encodeURIComponent(selected.slot)
      : null,
  );
  const detail = selected?.compact
    ? request.data?.date === session.date &&
      request.data.slot?.slot === selected.slot &&
      !request.error
      ? request.data.slot
      : null
    : selected;
  const shown = (detail?.items || []).filter((row) =>
    memberInGroup(row, m.group),
  );
  const windowed = slotWindow(entries, selection);
  return (
    <section className="card pad stack">
      <div className="spread wrap">
        <h2>{cadence}档位</h2>
        <Field
          label="档位范围"
          short
          value={filter}
          change={(v) => {
            set(v);
            choose("");
          }}
          items={[
            ["saved", "有记录的档位 · " + saved.length],
            ["missing", "待采样或缺报 · " + gaps.length],
            [
              "off",
              "未授权或休市 · " + slots.filter((a) => a.state === "off").length,
            ],
            ["all", "全部档位 · " + slots.length],
          ]}
        />
      </div>
      <Reading
        items={[
          ["在选分组", m.records.length + " 只"],
          ["已留档", saved.length + " / " + slots.length],
          [
            "最近股票覆盖",
            latest ? latest.observed + " / " + (latest.expected ?? "—") : "—",
          ],
          [
            "最近有效档",
            latest?.slot.slot || "—",
            manualEvidenceTime(latest?.slot.observed_at),
          ],
        ]}
      />
      {delivery && delivery.due > 0 && (
        <details className="core-delivery">
          <summary>
            全池接收 · 5 秒内 {delivery.within_5s} / {delivery.due} 档 · 未登记{" "}
            {delivery.unregistered} 档
          </summary>
          <p>
            已到期或已完成的授权档按计划时刻计时，至少一只有效才算收到。
            累计有效 {delivery.observed_stocks} / {delivery.expected_stocks}{" "}
            股次。 最近有效接收{" "}
            {manualEvidenceTime(delivery.last_received_at) || "时间待核"}。
          </p>
          <p>
            超过 5 秒 {delivery.late} 档，未取得有效报价 {delivery.invalid} 档，
            来源停采 {delivery.blocked} 档，处理中 {delivery.pending}{" "}
            档，时刻待核 {delivery.no_receipt_time} 档。最长连续缺口{" "}
            {delivery.longest_gap} 档。
          </p>
          {delivery.last_reason && (
            <p>
              最近一次缺口 · {delivery.last_reason.slot} ·{" "}
              {delivery.last_reason.message}
            </p>
          )}
        </details>
      )}
      <div className="ui-links">
        {session.reason ||
          "档位按原批次冻结分组核验，采样时间与证券报价时间分别记录。"}{" "}
        {gaps.some((s) => s.state === "saved") &&
          "部分留档同时计入有记录与缺报。"}
      </div>
      {entries.length && selection ? (
        <>
          {entries.length > 48 && (
            <div className="spread wrap">
              <Field
                label="跳转到"
                short
                value={selection.slot.slot}
                change={choose}
                items={entries.map(
                  (x) =>
                    [
                      x.slot.slot,
                      x.slot.slot + " · " + manualStatus(x.slot.status),
                    ] as const,
                )}
              />
              <button
                className="btn small"
                type="button"
                onClick={() =>
                  choose(
                    latest?.slot.slot || entries[entries.length - 1].slot.slot,
                  )
                }
              >
                最近有效档
              </button>
            </div>
          )}
          <div
            className="core-dots"
            role="group"
            aria-label={cadence + "时间轴"}
          >
            {windowed.map((x) => (
              <button
                type="button"
                aria-pressed={selection === x}
                key={x.slot.slot}
                className={
                  "btn small" +
                  (selection === x ? " solid" : x.hasGap ? " gap" : "")
                }
                onClick={() => choose(x.slot.slot)}
                title={
                  manualStatus(x.slot.status) +
                  " · " +
                  (x.slot.reason || x.observed + " 只有效报价")
                }
              >
                {x.slot.slot}
              </button>
            ))}
          </div>
          <div className="spread wrap">
            <h3>
              {selection.slot.slot} · {manualStatus(selection.slot.status)}
            </h3>
            <span className="sub">
              有效 {selection.observed} / {selection.expected ?? "—"} 只 ·{" "}
              {manualEvidenceTime(selection.slot.observed_at) || "采样时间未附"}
              {selection.slot.receipt_lag_ms != null &&
                ` · 计划后 ${(selection.slot.receipt_lag_ms / 1000).toFixed(2)} 秒收到`}
            </span>
          </div>
          {selection.slot.reason && <Note warm>{selection.slot.reason}</Note>}
          {selected?.compact && request.error ? (
            <ErrorBox message={request.error} retry={request.reload} />
          ) : !detail ? (
            request.loading ? (
              <Loading />
            ) : (
              <Note>原档暂不可核验。</Note>
            )
          ) : shown.length ? (
            <>
              <DataRows
                caption="原档报价"
                sortBy={[
                  (r) => r.name,
                  (r) => r.price,
                  (r) => r.change_pct,
                  (r) => r.observation?.step_pct,
                  (r) => first.get(r.instrument_id),
                  (r) => r.observation?.label || manualStatus(r.state),
                  (r) => r.sampled_at,
                ]}
                related={(r) => (
                  <RelatedTags row={hotTopics(r)} date={m.date} compact />
                )}
                key={selection.slot.slot}
                rows={shown}
                rowKey={(r) => r.instrument_id}
                heads={[
                  "股票",
                  "档位报价",
                  "盘中涨幅",
                  "较上档",
                  "组内首见涨",
                  "走势",
                  "采样时刻",
                ]}
                cells={(r, _, ordered) => [
                  stock(
                    r,
                    [...ordered],
                    detail
                      ? slotCutoff(session.date, manualTime(detail.slot))
                      : null,
                  ),
                  num(r.price),
                  <Change value={r.change_pct} />,
                  <Change value={r.observation?.step_pct} />,
                  first.get(r.instrument_id),
                  <ReadingMark tone={r.observation?.tone}>
                    {r.observation?.label || manualStatus(r.state)}
                  </ReadingMark>,
                  manualEvidenceTime(r.sampled_at) || "—",
                ]}
              />
              <Fold
                title="原档与走势依据"
                key={"proof-" + selection.slot.slot}
                meta="时间、价位与来源指纹"
              >
                {shown.map((r) => (
                  <QuoteEvidence key={r.instrument_id} row={r} />
                ))}
              </Fold>
            </>
          ) : (
            !selection.slot.reason && (
              <Note>所选分组在本档没有已冻结的成员记录。</Note>
            )
          )}
        </>
      ) : (
        <Note>
          {session.reason || "所选范围没有相符档位。"}{" "}
          <button
            className="link"
            type="button"
            onClick={() => {
              set("all");
              choose("");
            }}
          >
            查看全部档位
          </button>
        </Note>
      )}
      {!!m.records.length && (
        <Fold title="逐股走势与首见涨" meta={m.records.length + " 只"}>
          <div className="elastic">
            {m.records.map((r) => (
              <span className="tag" key={r.instrument_id}>
                {r.name} · {first.get(r.instrument_id) || "未确认"}
              </span>
            ))}
          </div>
          <IntradayPaths members={m.records} />
        </Fold>
      )}
      <div className="elastic">
        <button
          type="button"
          className="btn solid"
          onClick={() => m.setSection("settings")}
        >
          采集设置
        </button>
      </div>
    </section>
  );
}

export function CoreClose({
  model: m,
  session,
  stock,
  show,
}: Props & { show: (s: string) => void }) {
  const [sort, set] = useState("gain");
  const rows = orderCore(m.records, m.date, sort),
    summary = session.summary;
  const groups = (summary?.groups || []).filter(
    (g) =>
      m.group.kind === "all" ||
      (m.group.kind === "group" ? g.id === m.group.id : g.id == null),
  );
  const names = (ids?: string[]) =>
    ids
      ?.map(
        (id) => session.items.find((r) => r.instrument_id === id)?.name || id,
      )
      .join("、") || "—";
  const ordered = [...groups].sort((a, b) => {
    const gain = sort === "gain",
      x = gain ? a.change_max : a.max_pullback_pct,
      y = gain ? b.change_max : b.max_pullback_pct;
    if (!knownNumber(x) || !knownNumber(y))
      return Number(!knownNumber(x)) - Number(!knownNumber(y));
    return gain ? y - x : x - y;
  });
  return (
    <section className="card">
      <Head
        title="盘后总结"
        side={<span className="tag">{manualStatus(summary?.state)}</span>}
      >
        <Pills
          label="排序依据"
          value={sort}
          change={set}
          items={[
            ["gain", "收盘涨幅"],
            ["high", "高点至收盘回落"],
            ["pullback", "采样最大回落"],
          ]}
        />
      </Head>
      {rows.length ? (
        <DataRows
          key={sort}
          caption="观察组收盘核对"
          sortBy={[
            (r) => r.name,
            (r) => official(r, m.date)?.price,
            (r) => official(r, m.date)?.change_pct,
            (r) => dropFromHigh(r, m.date),
            (r) => r.pullback?.change_pct,
            (r) =>
              r.group_ids
                .map((k) => session.groups.find((g) => g.id === k)?.name)
                .filter(Boolean)
                .join("、") || "未分组",
            (r) => r.close_observation?.label,
            null,
          ]}
          {...(m.chartDate === m.date
            ? {
                topics: {
                  day: m.date,
                  symbol: (r: ManualItem) => r.instrument_id,
                },
              }
            : {
                related: (r: ManualItem) => (
                  <RelatedTags row={hotTopics(r)} date={m.date} compact />
                ),
              })}
          rows={rows}
          heads={[
            "股票",
            "收盘价",
            "涨幅",
            "高点至收盘",
            "采样高点至终点",
            "分组",
            "收盘判定",
            "走势依据",
          ]}
          rowKey={(r) => r.instrument_id}
          cells={(r, _, ordered) => {
            const close = official(r, m.date);
            return [
              stock(r, [...ordered]),
              num(close?.price),
              <Change value={close?.change_pct} />,
              <Change value={dropFromHigh(r, m.date)} />,
              <div className="ui-kv end">
                <Change value={r.pullback?.change_pct} />
                <small>{basisName(r.pullback?.basis)}</small>
              </div>,
              r.group_ids
                .map((k) => session.groups.find((g) => g.id === k)?.name)
                .filter(Boolean)
                .join("、") || "未分组",
              <div className="ui-wrap">
                {r.close_observation ? (
                  <CloseLabel observation={r.close_observation} />
                ) : (
                  "待核验"
                )}
              </div>,
              <button
                type="button"
                className="btn small"
                onClick={() => show(r.instrument_id)}
              >
                走势依据
              </button>,
            ];
          }}
        />
      ) : (
        <div className="padx pb">
          <Note>{summary?.reason || session.reason || "暂无该组盘后总结"}</Note>
        </div>
      )}
      <div className="footnote">
        高点至收盘按同日未复权收盘价除以最高价减一。采样回落按原档高点和终点单独核对，缺档保持未知。
      </div>
      {!!ordered.length && (
        <div className="padx pb stack">
          <h3>组内相对表现</h3>
          {ordered.map((g) => (
            <Fold
              title={g.name || "未分组"}
              key={g.id || "-"}
              meta={
                <>
                  {basisName(g.change_basis)} ·{" "}
                  {stageNames[g.stage?.state || ""] || "阶段待核验"}
                </>
              }
            >
              <Reading
                items={[
                  ["可比成员", integer(g.comparable_stocks), g.comparison_slot],
                  [
                    "组内最高",
                    <Change value={g.change_max} />,
                    names(g.max_gainer_ids),
                  ],
                  ["组内最低", <Change value={g.change_min} />],
                  [
                    "采样最大回落",
                    <Change value={g.max_pullback_pct} />,
                    names(g.max_pullback_ids),
                  ],
                ]}
              />
              <p className="sub">
                组内首见涨 {g.first_positive_slot || "未确认"} · 先见{" "}
                {names(g.leader_ids)} · 随后 {names(g.follower_ids)}。回落终点{" "}
                {basisName(g.max_pullback_basis ?? undefined)}。
              </p>
              <p>
                题材阶段 · {stageNames[g.stage?.state || ""] || "待核验"} ·{" "}
                {g.stage?.reason || "暂无额外判定"}
              </p>
              <small className="sub">
                采样覆盖 {integer(g.coverage?.observed)} /{" "}
                {integer(g.coverage?.expected)} · 正式收盘{" "}
                {integer(g.coverage?.close_observed)} 只 ·{" "}
                {g.stage?.as_of || summary?.as_of}{" "}
                {g.stage?.source_id || summary?.source_snapshot_id}{" "}
                {g.stage?.source_sha256}
              </small>
            </Fold>
          ))}
        </div>
      )}
    </section>
  );
}

export function CoreAuction({ model: m, session, stock }: Props) {
  const [target, set] = useState("selected"),
    [symbol, select] = useState("");
  const view = session.auction,
    next = view?.next_reference;
  const future = target === "next",
    same = next?.target_date === m.date;
  const source = future ? next : view;
  const day = future ? next?.target_date : m.date;
  const rows = (source?.items || []).filter(
    (r) => r.auction && memberInGroup(r, m.group),
  );
  const recorded = (r: ManualItem) =>
    !future && r.auction?.state === "observed";
  const chosen = rows.find((s) => s.instrument_id === symbol);
  const q = chosen?.auction,
    prev = q?.previous_session,
    e = q?.expectation;
  const outcomes = rows.filter(
    (r) =>
      recorded(r) &&
      r.auction?.comparison &&
      r.auction.comparison.state !== "unknown",
  );
  const compare = (r: ManualItem) => {
    const c = r.auction?.comparison;
    return recorded(r) && c ? (
      <span
        className={
          "tag " + (c.state === "above" ? "u" : c.state === "below" ? "d" : "")
        }
      >
        {c.label}
      </span>
    ) : r.auction?.scope_state === "outside" ? (
      "未入围"
    ) : future ? (
      "待对照"
    ) : (
      "终态待核"
    );
  };
  return (
    <section className="card">
      <Head title="竞价校对">
        <Pills
          label="目标日"
          value={target}
          change={(v) => {
            set(v);
            select("");
          }}
          items={[
            ["selected", "观察日"],
            ["next", same ? "当日预期" : "下一交易日"],
          ]}
        />
      </Head>
      <div className="padx pb stack">
        <div className="ui-links">
          {future
            ? "依据日 " +
              (next?.basis_date || "待核验") +
              " · " +
              (next?.scope || "盘前研究")
            : view?.preview
              ? "当日竞价预期"
              : "当日竞价终态对照"}{" "}
          · 目标日 {day || "待核验"}
          {!future && view?.as_of && " · " + manualEvidenceTime(view.as_of)}
        </div>
        {(!source || source?.reason) && (
          <Note>
            {source?.reason ||
              session.reason ||
              "尚未读取该范围的竞价预期与原始凭据。"}
          </Note>
        )}
        <Reading
          items={[
            ["本组成员", rows.length + " 只"],
            ["竞价可对照", future ? "—" : rows.filter(recorded).length + " 只"],
            ["预期对照", future ? "—" : outcomes.length + " 只"],
            [
              "已入围待核",
              future
                ? "—"
                : rows.filter(
                    (r) =>
                      r.auction?.scope_state === "included" && !recorded(r),
                  ).length + " 只",
            ],
          ]}
        />
        {!!outcomes.length && (
          <div className="elastic">
            {[
              ["above", "超预期"],
              ["within", "符合预期"],
              ["below", "低于预期"],
              ["flat", "平开"],
            ].map(([k, v]) => (
              <span
                key={k}
                className={
                  "tag " + (k === "above" ? "u" : k === "below" ? "d" : "")
                }
              >
                {v}{" "}
                {
                  outcomes.filter((r) => r.auction?.comparison?.state === k)
                    .length
                }
              </span>
            ))}
          </div>
        )}
        {rows.length ? (
          <DataRows
            caption="核心竞价核对"
            sortBy={[
              (r) => r.name,
              (r) => r.auction?.previous_session?.label,
              (r) =>
                r.auction?.pre_close_price ??
                r.auction?.previous_session?.close,
              (r) => (recorded(r) ? r.auction?.auction_price : null),
              (r) => (recorded(r) ? r.auction?.auction_pct : null),
              (r) => r.auction?.expectation?.label,
              (r) =>
                recorded(r)
                  ? r.auction?.comparison?.label
                  : r.auction?.scope_state === "outside"
                    ? "未入围"
                    : null,
              null,
            ]}
            related={(r) => (
              <RelatedTags row={hotTopics(r)} date={m.date} compact />
            )}
            key={target}
            rows={rows}
            rowKey={(r) => r.instrument_id}
            heads={[
              "股票",
              "前日依据",
              "前收",
              "竞价价格",
              "竞价涨幅",
              "预期",
              "判定",
              "来源",
            ]}
            cells={(r, _, ordered) => [
              stock(r, [...ordered]),
              r.auction?.previous_session?.label,
              num(
                r.auction?.pre_close_price ??
                  r.auction?.previous_session?.close,
              ),
              recorded(r) ? num(r.auction?.auction_price) : "—",
              <Change value={recorded(r) ? r.auction?.auction_pct : null} />,
              r.auction?.expectation?.label,
              compare(r),
              <button
                className="btn small"
                type="button"
                onClick={() => select(r.instrument_id)}
              >
                冻结依据
              </button>,
            ]}
          />
        ) : (
          <Note>本组没有可核验的竞价条目。</Note>
        )}
        <div className="elastic">
          <a className="btn solid" href={marketPageLink("auction", m.date)}>
            查看 {m.date} 早盘竞价 <ArrowUpRight size={15} />
          </a>
        </div>
        {!future && view?.source_snapshot_id && (
          <p className="sub">竞价快照 {view.source_snapshot_id}</p>
        )}
      </div>
      {chosen && q && (
        <Sheet title={chosen.name + " · 竞价冻结依据"} close={() => select("")}>
          <div className="spread wrap">
            {stock(chosen, rows)}
            <span className="sub">目标日 {day || "待核验"}</span>
          </div>
          <h3>
            {prev?.date || "前日"} · {prev?.label || "前日表现待核"}
          </h3>
          <p>{text(prev?.reason)}</p>
          <Reading
            items={[
              ["前收", num(prev?.close), <Change value={prev?.change_pct} />],
              ["参考价", num(e?.reference_price), e?.reference_operator],
              ["区间下沿", <Change value={e?.lower_pct} />],
              ["区间上沿", <Change value={e?.upper_pct} />],
            ]}
          />
          <div className="report-chunk">
            <b>{e?.label || "原预期待核"}</b>
            <p>{text(e?.reason)}</p>
            {e?.strength_reference_label && (
              <p>
                {e.strength_reference_label} {e.strength_reference_operator}{" "}
                {num(e.strength_reference_price)}
              </p>
            )}
            <p>
              {compare(chosen)}{" "}
              {text(!future ? q.comparison?.reason || q.reason : q.reason)}
            </p>
          </div>
          <small className="sub">
            {!future &&
              "竞价快照 " +
                (view?.source_snapshot_id || "待核验") +
                " · " +
                manualEvidenceTime(q.observed_at)}{" "}
            前日依据 {prev?.source_id || "待核验"} · 预期来源{" "}
            {e?.source_id || "待核验"}
          </small>
        </Sheet>
      )}
    </section>
  );
}
