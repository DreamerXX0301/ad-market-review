/** The prototype's three topic workspaces share checked IDs, not an observation day. */
import { useRef, useState } from "react";
import { Database, Plus, X } from "lucide-react";
import { ErrorBox, Loading } from "../../components/UI";
import { ApiPageActivity, type Row } from "../../lib/api";
import type { TopicsModel } from "../topics/Topics";
import { Title } from "./Prototype";
import { Pills } from "./DeskControls";
import DeskTopicDirectory from "./DeskTopicDirectory";
import { DeskTopicMaintenance, DeskTopicMembers } from "./DeskTopicMembers";
import {
  TopicEdit,
  TopicHistory,
  TopicLink,
  TopicOptions,
  TopicArchive,
} from "./DeskTopicTools";
import "./DeskTopics.css";

const tabs = [
  ["directory", "题材目录"],
  ["members", "联合查股"],
  ["edits", "查股与维护"],
] as const;
type Tab = (typeof tabs)[number][0];
export type TopicActions = {
  model: TopicsModel;
  selected: Row[];
  to: (tab: Tab, id?: string) => void;
  edit: (t: Row | null) => void;
  archive: (t: Row) => void;
  history: (t: Row) => void;
  link: (stocks: Row[], targets: Row[], after?: () => void) => void;
};
type Panel =
  | { kind: "edit"; row: Row | null }
  | { kind: "archive" | "history"; row: Row }
  | { kind: "options" }
  | { kind: "link"; stocks: Row[]; targets: Row[]; after?: () => void };

export default function DeskTopics({ model: m }: { model: TopicsModel }) {
  const [tab, show] = useState<Tab>("directory"),
    [panel, open] = useState<Panel | null>(null);
  const position = useRef(0),
    back = useRef<HTMLElement | null>(null);
  const selected = m.selectedIds.flatMap((id) => {
    const item = m.catalog.find((v) => v.topic_id === id);
    return item ? [item] : [];
  });
  const close = () => open(null);
  function to(next: Tab, id?: string) {
    if (tab === "directory" && next !== tab) {
      position.current = window.scrollY;
      back.current =
        document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    if (id) m.setSelectedIds([id]);
    if (next !== tab) {
      show(next);
      requestAnimationFrame(() => {
        window.scrollTo({
          top: next === "directory" ? position.current : 0,
          behavior: "instant",
        });
        if (next === "directory" && back.current?.isConnected)
          back.current.focus({ preventScroll: true });
      });
    }
  }
  const actions: TopicActions = {
    model: m,
    selected,
    to,
    edit: (row) => open({ kind: "edit", row }),
    archive: (row) => open({ kind: "archive", row }),
    history: (row) => open({ kind: "history", row }),
    link: (stocks, targets, after) =>
      open({ kind: "link", stocks, targets, after }),
  };
  return (
    <div className="ui-view ui-topics" data-ui-page="topics">
      <div data-page="topics">
        <Title
          title="题材库"
          sub={
            "当前业务日 " +
            (m.bootstrap.data?.data_date || "待初始化") +
            "　·　目录观察日独立，查股按当前归属。"
          }
        >
          <div className="elastic">
            <button
              type="button"
              className="btn"
              onClick={() => open({ kind: "options" })}
            >
              <Database size={15} />
              同步与登记
            </button>
            <button
              type="button"
              className="btn gold"
              onClick={() => actions.edit(null)}
            >
              <Plus size={15} />
              新增题材
            </button>
          </div>
        </Title>
        <div className="stack scope-top">
          <section className="card">
            <div className="read-card">
              <div className="spread">
                <div className="elastic">
                  <span className="tag amber">
                    已选 {m.selectedIds.length} / 20
                  </span>
                  {selected.map((r) => (
                    <button
                      key={r.topic_id}
                      type="button"
                      className="pill"
                      aria-label={"移除" + r.name}
                      onClick={() => m.toggle(r.topic_id)}
                    >
                      {r.name}
                      {r.archived ? " · 已归档" : ""}
                      <X size={13} />
                    </button>
                  ))}
                  {!!m.selectedIds.length && (
                    <button
                      type="button"
                      className="link"
                      onClick={() => m.setSelectedIds([])}
                    >
                      清空
                    </button>
                  )}
                </div>
                <Pills
                  label="题材工作区"
                  items={tabs}
                  value={tab}
                  change={to}
                />
              </div>
            </div>
          </section>
          {m.error && <ErrorBox message={m.error} />}
          {m.bootstrap.error && (
            <ErrorBox message={m.bootstrap.error} retry={m.bootstrap.reload} />
          )}
          {m.result.error ? (
            <ErrorBox message={m.result.error} retry={m.result.reload} />
          ) : m.result.loading && !m.result.data ? (
            <Loading />
          ) : (
            <>
              <div hidden={tab !== "directory"}>
                <DeskTopicDirectory {...actions} />
              </div>
              <ApiPageActivity.Provider
                value={m.workspaceActive && tab === "members"}
              >
                <div hidden={tab !== "members"}>
                  <DeskTopicMembers
                    key={JSON.stringify([
                      m.selectedIds,
                      m.bootstrap.data?.data_date,
                    ])}
                    {...actions}
                  />
                </div>
              </ApiPageActivity.Provider>
              <ApiPageActivity.Provider
                value={m.workspaceActive && tab === "edits"}
              >
                <div hidden={tab !== "edits"}>
                  <DeskTopicMaintenance {...actions} />
                </div>
              </ApiPageActivity.Provider>
            </>
          )}
        </div>
        {panel?.kind === "options" && (
          <TopicOptions
            model={m}
            close={close}
            edit={() => actions.edit(null)}
          />
        )}
        {panel?.kind === "edit" && (
          <TopicEdit
            row={panel.row}
            model={m}
            close={close}
            saved={(r) => {
              if (!panel.row) to("edits", r.topic_id);
              close();
            }}
          />
        )}
        {panel?.kind === "link" && (
          <TopicLink {...panel} model={m} close={close} />
        )}
        {panel?.kind === "history" && (
          <TopicHistory row={panel.row} close={close} />
        )}
        {panel?.kind === "archive" && (
          <TopicArchive model={m} row={panel.row} close={close} />
        )}
      </div>
    </div>
  );
}
