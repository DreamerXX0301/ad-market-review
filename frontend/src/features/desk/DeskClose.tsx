/** 04-details and 35-cycle. All tabs share a verified close point, never another date's archive. */
import { useThemeRoute, type ThemeTarget } from "./useThemeRoute";
import { useState, type MouseEvent, type ReactNode } from "react";
import { ArrowRight, ArrowUpRight, RefreshCw, Sparkles } from "lucide-react";
import { Modal } from "../../components/UI";
import { integer } from "../../lib/format";
import { marketPageLink } from "../../components/marketViewDate";
import { aiEntryLocation, closeOrigin } from "../ai/aiNavigation";
import { useAIIdentifier } from "../ai/useAIIdentifier";
import type { Review } from "../market/MainlineReview";
import DeskRound from "./DeskRound";
import CloseProof from "./DeskCloseProof";
import type { DeskFrame, EventLink } from "../market/IntradayMainline";
import { FocusMembership, type Position } from "../market/ReviewFocus";
import { boundHeight } from "../market/ReviewHeight";
import { ClosePair, Rotation, Yesterday, when } from "./DeskCloseEvidence";
import {
  closeLedger,
  clockValue,
  currentRoles,
  currentRisks,
  FrozenTags,
  frozenIndex,
  roleText,
  topicKey,
} from "./mainlineEvidence";
import ReviewLearning from "../market/ReviewLearning";
import ReviewForecast from "../market/ReviewForecast";
import DeskEvolution from "./DeskEvolution";
import { boundThemes } from "../market/ReviewThemes";
import TopicMembersDialog from "../market/TopicMembersDialog";
import { deskPanels, type DeskPanel } from "./navigation";
import { CycleColumn, FrameBadge } from "./DeskCycle";
import { CycleHeight } from "./DeskEvidence";
import DeskBranches from "./DeskBranches";
import type { OpenStock } from "./DeskRanks";
import { Change, DataRows, DialogFoot, Note, Seg } from "./Prototype";
import { boundReview } from "./deskData";
import { mainlineHref } from "../market/mainlineRoute";
import "./DeskMainline.css";

type Side = "primary" | "challenger";
type Panel = Exclude<DeskPanel, "chart" | "coverage">;
type Selection = { key: Panel; theme?: string; side?: Side | "market" };
type Props = {
  linked?: boolean;
  data: Review;
  date: string;
  snapshotId: string;
  initialChapter?: Panel;
  initialTheme?: string;
  onStock?: (id: string) => void;
  onBrowseClose?: OpenStock;
  archive?: ReactNode;
  close?: () => void;
  latestDate?: string;
  reload?: () => void;
  loading?: boolean;
};
const menu = [
  ["focus", "主线观察"],
  ["ledger", "昨日判断"],
  ["rotation", "轮动线索"],
] as const;
function BoundClose({
  data,
  point,
  date,
  linked = false,
  onStock,
  onBrowseClose,
  archive,
  initialChapter = "focus",
  initialTheme,
  reload,
  loading,
  close,
  latestDate,
}: Props & { point: NonNullable<Review["point"]> }) {
  const focus =
    data.focus && !("unverified" in data.focus) ? data.focus : undefined;
  const ledger = closeLedger(data);
  const rotation =
    data.rotation && !("unverified" in data.rotation)
      ? data.rotation
      : undefined;
  const learning =
    data.learning &&
    !("unverified" in data.learning) &&
    data.learning.as_of === date
      ? data.learning
      : undefined;
  const themes = boundThemes(data.themes, point);
  const heights = boundHeight(data.height, point);
  const [stack, update] = useState<Selection[]>([
    { key: initialChapter, theme: initialTheme },
  ]);
  const nested = stack.length > 1;
  const [side, choose] = useState<Side>(
    focus?.challenger &&
      (!focus.primary || focus.challenger.topic.key === initialTheme)
      ? "challenger"
      : "primary",
  );
  const [members, showMembers] = useState(false);
  const [original, view] = useState<{ link: EventLink; name: string }>();
  function inspect(
    e: MouseEvent<HTMLAnchorElement>,
    r: Parameters<DeskFrame["topic"]>[0],
  ) {
    if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || e.button !== 0)
      return;
    e.preventDefault();
    view({
      link: {
        date,
        slot: "close",
        snapshotId: data.snapshot_id,
        topic: r.topic.key,
        round: r.round_id,
        kind: "evidence",
      },
      name: r.topic.name,
    });
  }
  const row = focus?.[side];
  const tags = frozenIndex(heights, point);
  const [target, setTarget] = useState<ThemeTarget>();
  const writeRoute = useThemeRoute(date, "close", linked, (at) => {
    setTarget(at ?? undefined);
    update((s) =>
      at
        ? [s[0], { key: "themes", theme: at.key }]
        : s.some((p) => p.key === "themes")
          ? s.slice(0, 1)
          : s,
    );
  });
  const back = () => {
    if (stack.at(-1)?.key === "themes") {
      writeRoute(false);
      setTarget(undefined);
    }
    update((s) => s.slice(0, -1));
  };
  const open = (key: Panel, theme?: string, range?: Selection["side"]) => {
    if (key === "themes") {
      setTarget(undefined);
      writeRoute(true, theme);
    } else if (
      stack.at(-1)?.key === "themes" &&
      stack.some((p) => p.key === key)
    ) {
      setTarget(undefined);
      writeRoute(false);
    }
    update((s) => {
      const i = s.findIndex((p) => p.key === key);
      return [...(i < 0 ? s : s.slice(0, i)), { key, theme, side: range }];
    });
  };
  const set = (patch: Partial<Selection>) =>
    update((s) =>
      s.map((v, i) => (i === s.length - 1 ? { ...v, ...patch } : v)),
    );
  const link = (r: Pick<Position, "topic" | "round_id">) =>
    mainlineHref({
      date,
      slot: "close",
      snapshotId: data.snapshot_id,
      topic: r.topic.key,
      round: r.round_id,
      kind: "evidence",
    });
  const topic: DeskFrame["topic"] = (r, at, label, className) => (
    <a
      className={className}
      href={mainlineHref({
        date: at.date,
        slot: at.slot,
        snapshotId: at.snapshot_id,
        topic: r.topic.key,
        round: r.round_id,
        kind: "evidence",
      })}
      onClick={(e) => inspect(e, r)}
    >
      {label || r.topic.name}
    </a>
  );
  const stock = (id: string, name: string) =>
    onStock ? (
      <button type="button" className="link ink" onClick={() => onStock(id)}>
        {name}
        <ArrowUpRight size={13} />
      </button>
    ) : (
      name
    );
  const createId = useAIIdentifier();
  const ask = (panel: Panel) => {
    const target = {
      kind: "market" as const,
      asOf: date,
      marketStage: "close" as const,
      origin: closeOrigin(panel, date),
    };
    return (
      <a
        className="btn"
        href={aiEntryLocation(target)}
        onClick={(event) => {
          if (
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey ||
            event.button !== 0
          )
            return;
          event.preventDefault();
          const id = createId();
          if (!id) return;
          const href = aiEntryLocation(target, id);
          close?.();
          window.location.hash = href;
        }}
        title="只带入交易日和时点，不自动发送"
      >
        <Sparkles size={15} />
        准备问题
      </a>
    );
  };
  const source = (
    <div className="ml-source">
      <div>
        <span>行情 {date} · 15:00 收盘</span>
        <span>{point.available_at.slice(11, 19)} 可知</span>
        <span>{data.replay ? "事后回放" : "当日留存"}</span>
      </div>
      {archive}
    </div>
  );
  const membership = focus && (
    <FocusMembership data={focus} point={point} dateInHeading />
  );
  const action = (key: Panel, label = String(deskPanels[key][0])) => (
    <button type="button" className="btn small" onClick={() => open(key)}>
      {label}
    </button>
  );
  const summary = (r: Position) => {
    const roles = currentRoles(r, point);
    const risks = currentRisks(r, point);
    const prior = ledger?.items?.find(
      (i) => i.key === r.topic.key && i.round_id === r.round_id,
    );
    return (
      <section className="ml-evidence" aria-label={r.topic.name + "角色证据"}>
        <div className="ml-evidence-head">
          <div>
            <h3>{r.topic.name} · 角色证据</h3>
            <p>按最近一次角色记录核对，收盘报价单列。</p>
          </div>
          <div className="wrap">
            <a
              className="btn small"
              href={link(r)}
              onClick={(e) => inspect(e, r)}
            >
              核对原档与轮次
            </a>
            {onStock &&
              /^\d{6}\.TI$/i.test(r.topic.code) &&
              r.topic.key === "fuyao:" + r.topic.kind + ":" + r.topic.code && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => showMembers(true)}
                >
                  查看板块成员 <ArrowRight size={14} />
                </button>
              )}
          </div>
        </div>
        <DataRows
          key={r.round_id + r.topic.key}
          caption="角色证据"
          classes="table-pinned ml-roles"
          heads={["股票", "角色", "证据时点", "当档涨幅", "收盘涨幅"]}
          rows={roles}
          rowKey={(a) => a.instrument_id}
          related={(a) => <FrozenTags items={tags.get(a.instrument_id)} />}
          sortRelated={(a) => topicKey(tags.get(a.instrument_id))}
          sortBy={[
            (a) => a.name,
            roleText,
            (a) => clockValue(a.last_at),
            (a) => a.change_pct,
            (a) => data.close_stocks?.[a.instrument_id]?.change_pct,
          ]}
          align={{ 0: "left", 1: "left", 2: "right", 3: "right", 4: "right" }}
          cells={(a) => [
            stock(a.instrument_id, a.name),
            roleText(a),
            when(a.last_at, date),
            <Change value={a.change_pct} />,
            <FrameBadge closing quote={data.close_stocks?.[a.instrument_id]} />,
          ]}
          empty={r.role_gap || "本档角色待核"}
        />
        {roles.length > 0 &&
          (r.role_gap || roles.length !== r.roles.length) && (
            <Note>
              {r.role_gap || "部分角色时点未通过本档核验，暂不列示。"}
            </Note>
          )}
        {prior?.risk && !risks.length && (
          <Note warm>
            原跟踪股出现负反馈。方向延续与原跟踪股的风险分别核验。
          </Note>
        )}
        <CloseProof
          row={r}
          focus={focus}
          point={point}
          roles={roles}
          risks={risks}
          quotes={data.close_stocks}
          stock={stock}
        />
      </section>
    );
  };
  function content(p: Selection) {
    const k = p.key;
    if (k === "branches")
      return (
        <DeskBranches
          data={themes}
          selected={p.theme}
          change={(theme) => set({ theme })}
          history={(key) => open("themes", key)}
          replay={data.replay}
          onStock={onStock}
          onBrowseClose={onBrowseClose}
          alternatives={
            <a
              className="link"
              href={marketPageLink("intraday", date)}
              onClick={close}
            >
              核对盘中留档
            </a>
          }
        />
      );
    if (k === "themes")
      return (
        <DeskEvolution
          linked={linked}
          data={themes}
          initialPanel={target?.panel}
          initialTheme={p.theme}
          quotes={data.close_stocks}
          branches={(key) => open("branches", key)}
        />
      );
    if (k === "learning")
      return (
        <div className="ui-view ml-learning">
          {learning ? (
            <ReviewLearning data={learning} />
          ) : (
            <Note>{data.learning?.reason || "缺少对应日期的规则证据。"}</Note>
          )}
        </div>
      );
    if (k === "forecast")
      return <ReviewForecast data={data.forecast} date={date} />;
    return (
      <div className="ui-view" data-ui-page="close">
        <div className="stack ml-close">
          {(k === "height" || k === "compare") && source}
          {k === "height" ? (
            <CycleHeight
              point={point}
              focus={focus}
              heights={heights}
              side={p.side || "market"}
              select={(side) => set({ side })}
              inspect={onStock}
            />
          ) : k === "compare" ? (
            <>
              {membership}
              <div className="ec-stage">
                <div className="ec-pair">
                  {(["primary", "challenger"] as const).map((s) => (
                    <CycleColumn
                      key={s}
                      side={s}
                      row={focus?.[s]}
                      height={heights?.[s]}
                      point={point}
                      quotes={data.close_stocks}
                      topic={topic}
                      inspect={(code) => onStock?.(code)}
                      onHeight={() => open("height", undefined, s)}
                    />
                  ))}
                </div>
              </div>
              {focus?.reason && <Note>{focus.reason}</Note>}
              <div className="elastic">
                {action("branches")}
                {action("themes")}
                {ask(k)}
              </div>
            </>
          ) : (
            <>
              <div className="ml-toolbar">
                <Seg
                  label="复核内容"
                  items={menu}
                  value={k}
                  onChange={(key) => set({ key })}
                />
                <div className="wrap">
                  {action("height")}
                  {action("learning")}
                </div>
              </div>
              {source}
              {k === "focus" ? (
                <>
                  {focus && row ? (
                    <>
                      {membership}
                      <ClosePair
                        focus={focus}
                        point={point}
                        quotes={data.close_stocks}
                        heights={heights}
                        selected={side}
                        select={choose}
                        height={(s) => open("height", undefined, s)}
                        onStock={onStock}
                      />
                      {focus.reason && <Note>{focus.reason}</Note>}
                      {summary(row)}
                    </>
                  ) : (
                    <Note>
                      {focus?.reason ||
                        data.focus?.reason ||
                        data.reason ||
                        "没有可核验的主观察与挑战者。"}
                    </Note>
                  )}
                </>
              ) : k === "ledger" ? (
                <Yesterday ledger={ledger} data={data} onStock={onStock} />
              ) : (
                <Rotation rotation={rotation} data={data} onStock={onStock} />
              )}
              <div className="ml-tools">
                {action("compare", "双栏对照")}
                {action("branches")}
                {action("themes")}
                {action("forecast")}
                {ask(k)}
              </div>
              <div className="spread">
                <small className="meta">
                  本档扫描 {integer(data.topics_scanned)} 个方向，可比{" "}
                  {integer(data.topics_comparable)} 个。空榜仅限本档覆盖范围。
                </small>
                {reload && (
                  <button
                    className="link"
                    type="button"
                    onClick={reload}
                    disabled={loading}
                  >
                    <RefreshCw size={14} />
                    重新读取
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    );
  }
  return (
    <>
      {content(stack[0])}
      {close && (
        <div className="ui-view">
          <DialogFoot close={close} label="返回复盘台">
            <a
              className="link"
              href={marketPageLink("intraday", date) + "&slot=close"}
              onClick={close}
            >
              进入盘中观察核对原档 <ArrowUpRight size={14} />
            </a>
          </DialogFoot>
        </div>
      )}
      {nested && (
        <Modal
          title={deskPanels[stack.at(-1)!.key][0] + " · " + date}
          onClose={back}
          wide
          escapeUnderStock
        >
          <div
            className="modal-body desk-review-detail desk-cycle-panel"
            key={stack.at(-1)!.key}
          >
            {content(stack.at(-1)!)}
            <div className="ui-view">
              <DialogFoot
                close={back}
                label={"返回" + deskPanels[stack[stack.length - 2].key][0]}
              />
            </div>
          </div>
        </Modal>
      )}
      {original && (
        <DeskRound
          link={original.link}
          name={original.name}
          bound
          close={() => view(undefined)}
          backLabel="返回主线复盘"
        />
      )}
      {members && row && onStock && (
        <TopicMembersDialog
          topic={{
            ...row.topic,
            topic_code: row.topic.code,
            topic_id: "fuyao-" + row.topic.code,
          }}
          date={date}
          latestDate={latestDate}
          onStock={onStock}
          onClose={() => showMembers(false)}
        />
      )}
    </>
  );
}
export default function DeskClose(props: Props) {
  const data = boundReview(props.data, props.date, props.snapshotId);
  if (!data?.point)
    return (
      <div className="ui-view">
        <Note warm>
          {data?.reason || "收盘来源与所选日期、快照或可知时点不一致。"}{" "}
          {props.archive}
          {props.reload && (
            <button
              className="link"
              onClick={props.reload}
              disabled={props.loading}
            >
              重新读取
            </button>
          )}
        </Note>
      </div>
    );
  return (
    <BoundClose
      key={[
        props.date,
        props.snapshotId,
        props.initialChapter,
        props.initialTheme,
      ].join("/")}
      {...props}
      point={data.point}
    />
  );
}
