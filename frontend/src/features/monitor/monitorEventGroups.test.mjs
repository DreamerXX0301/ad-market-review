import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import ts from 'typescript';
import React from 'react';
import {jsx,jsxs} from 'react/jsx-runtime';
const code=ts.transpileModule(await fs.readFile(new URL('./monitorEventGrouping.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ES2022}}).outputText;
const {groupMonitorEvents}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const base={instrument_id:'600885.SH',name:'宏发股份',type:'pressure_breakout',title:'越过压力',last_seen_at_ms:100,latest_price:33.29,unread:true};
const early={...base,event_id:'earlier',first_seen_at_ms:90,sources:[{episode:'0940',lower:32.98,upper:33.21}]};
const later={...base,event_id:'later',first_seen_at_ms:120,last_seen_at_ms:200,latest_price:33.35,sources:[{episode:'1040',lower:32.98,upper:33.21}]};
const other={...base,event_id:'other',instrument_id:'600001.SH',first_seen_at_ms:110,last_seen_at_ms:500,unread:false};
const rows=[early,later,other];
const before=structuredClone(rows),groups=groupMonitorEvents(rows);
assert.equal(groups.length,2);
assert.equal(groups[0].instrument_id,'600885.SH');
assert.equal(groups[0].event_count,2);
assert.equal(groups[0].unread_count,2);
assert.equal(groups[0].latest_price,33.35);
assert.deepEqual(groups[0].events.map(e=>e.event_id),['later','earlier']);
assert.equal(groups[0].types[0].count,2);
assert.deepEqual(rows,before);
assert.deepEqual(groupMonitorEvents([...rows].reverse()),groups);
assert.equal(groupMonitorEvents([early])[0].event_count,1,'filtered windows must not regain excluded episodes');
assert.equal(groupMonitorEvents([early,{...early,last_seen_at_ms:101,unread:false}])[0].event_count,1,'one event version only');
assert.equal(groupMonitorEvents([early,{...early,last_seen_at_ms:101,unread:false}])[0].unread_count,0);
const mixed=groupMonitorEvents([early,{...later,type:'risk_breakdown',title:'风险线失守'}]);
assert.equal(mixed[0].types.length,2);
assert.deepEqual(groupMonitorEvents([]),[]);
const latestQuote={today_change_pct:-2.4,today_price:31.7,today_observed_at_ms:300,today_quote_reason:null};
const quoteRows=[{...early,change_pct:1.49,...latestQuote},{...later,change_pct:1.68,...latestQuote}];
const withToday=groupMonitorEvents(quoteRows)[0];
assert.equal(withToday.today_change_pct,-2.4);
assert.equal(withToday.change_pct,1.68,'historical reminder return remains independent of current return');
assert.deepEqual(withToday.events.map(e=>e.change_pct),[1.68,1.49]);
assert.ok(withToday.events.every(e=>e.today_change_pct===-2.4));
assert.equal(groupMonitorEvents([quoteRows[0]])[0].today_change_pct,-2.4,'filtered earlier episode retains latest saved quote');
const missingToday=groupMonitorEvents([{...early,change_pct:8,today_change_pct:null,today_quote_reason:'无当日采样'}])[0];
assert.equal(missingToday.today_change_pct,null,'grouping never substitutes historical reminder quote');
console.log('Monitor grouping preserves distinct episodes, scopes reads to filtered records, chooses latest sample and keeps event evidence unchanged');

// Drive the real grouped component with just its state hook and table boundary
// isolated. The shared Table suite already covers mounting details by page.
const componentSource = ts
  .transpileModule(
    await fs.readFile(
      new URL("./MonitorEventGroups.tsx", import.meta.url),
      "utf8",
    ),
    {
      fileName: "MonitorEventGroups.tsx",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ES2022,
        jsx: ts.JsxEmit.ReactJSX,
      },
    },
  )
  .outputText.replace(/^import .+;\n/gm, "")
  .replace("export default function", "function");
const Table = () => null;
const EmptyIcon = () => null;
let expanded;
const componentScope = {
  _jsx: jsx,
  _jsxs: jsxs,
  _Fragment: React.Fragment,
  useMemo: (compute) => compute(),
  useState(initialize) {
    expanded ??= initialize();
    return [
      expanded,
      (next) => {
        expanded = typeof next === "function" ? next(expanded) : next;
      },
    ];
  },
  Table,
  groupMonitorEvents,
  ChevronDown: EmptyIcon,
  ChevronUp: EmptyIcon,
  Badge: EmptyIcon,
  MonitorTypeBadge: EmptyIcon,
  MonitorSignalPrice: EmptyIcon,
  monitorTodayChangeColumn: { key: "today_change_pct" },
  monitorVolumePace: () => "",
  num: String,
};
const MonitorEventGroups = Function(
  ...Object.keys(componentScope),
  `${componentSource}\nreturn MonitorEventGroups;`,
)(...Object.values(componentScope));
function find(node, predicate) {
  if (Array.isArray(node))
    return node.map((child) => find(child, predicate)).find(Boolean);
  if (!React.isValidElement(node)) return undefined;
  return predicate(node) ? node : find(node.props.children, predicate);
}
const label = (node) =>
  React.Children.toArray(node.props.children)
    .filter((child) => typeof child === "string" || typeof child === "number")
    .join("")
    .trim();
const button = (node, title) => {
  const element = find(
    node,
    (child) => child.type === "button" && label(child) === title,
  );
  assert.ok(element, `button exists: ${title}`);
  return element.props;
};
const tableProps = (tree) => find(tree, (node) => node.type === Table).props;
const manyRows = [
  ...rows,
  ...Array.from({ length: 15 }, (_, index) => ({
    ...other,
    event_id: `event-${index}`,
    instrument_id: `6010${String(index).padStart(2, "0")}.SH`,
  })),
];
const original = structuredClone(manyRows);
const read = [],
  evidence = [];
const render = (visibleRows = manyRows) =>
  MonitorEventGroups({
    rows: visibleRows,
    metadataColumns: [],
    busy: false,
    onMarkRead: (items) => read.push(items),
    onEvidence: (item) => evidence.push(item),
  });
const manualId = early.instrument_id;
const group = (table, id) => table.rows.find((row) => row.instrument_id === id);
const rowAction = (table, id, title) =>
  button(
    table.columns
      .find((column) => column.key === "actions")
      .render(undefined, group(table, id)),
    title,
  );
const expandedIds = (tree) => {
  const table = tableProps(tree);
  return table.rows
    .filter((row) => table.renderExpandedRow(row))
    .map((row) => row.instrument_id);
};

let tree = render();
assert.equal(button(tree, "全部收起").disabled, true);
assert.deepEqual(expandedIds(tree), []);
rowAction(tableProps(tree), manualId, "展开 2 条").onClick();
assert.deepEqual(expandedIds(render()), [manualId]);

tree = render([other]);
button(tree, "全部展开").onClick();
tree = render([other]);
assert.equal(button(tree, "全部展开").disabled, true);
assert.deepEqual(expandedIds(tree), [other.instrument_id]);
assert.deepEqual(
  new Set(expandedIds(render())),
  new Set([manualId, other.instrument_id]),
  "expand all uses the filtered groups and preserves previously opened hidden groups",
);
button(tree, "全部收起").onClick();
assert.deepEqual(
  expandedIds(render()),
  [],
  "collapse all also clears hidden groups",
);

button(render(), "全部展开").onClick();
tree = render();
const table = tableProps(tree);
assert.ok(table.rows.length > table.pageSize);
assert.deepEqual(
  expandedIds(tree),
  table.rows.map((row) => row.instrument_id),
  "bulk expansion covers groups on later pages",
);
assert.equal(button(tree, "全部展开").disabled, true);
rowAction(table, manualId, "收起记录").onClick();
tree = render();
assert.equal(button(tree, "全部展开").disabled, false);
assert.deepEqual(
  expandedIds(tree),
  table.rows
    .filter((row) => row.instrument_id !== manualId)
    .map((row) => row.instrument_id),
);
assert.deepEqual(read, [], "expansion never marks reminders read");
assert.deepEqual(evidence, [], "expansion does not open evidence dialogs");

rowAction(tableProps(tree), manualId, "展开 2 条").onClick();
const afterManual = tableProps(render());
const detail = afterManual.renderExpandedRow(group(afterManual, manualId));
const firstCard = find(detail, (node) => node.type === "article");
assert.deepEqual(
  React.Children.toArray(find(firstCard, (node) => node.type === "dl").props.children)
    .map((field) => label(find(field, (node) => node.type === "dt"))),
  ["首次触发", "最近记录", "价位区间"],
);
assert.equal(
  find(firstCard, (node) => node.props.row === later).props.historical,
  false,
  "the expanded quote uses the individual event and selected session",
);
button(
  detail,
  "查看 1 项依据",
).onClick();
rowAction(afterManual, manualId, "本组标已读").onClick();
assert.deepEqual(evidence, [later]);
assert.deepEqual(read, [[later, early]]);
assert.deepEqual(
  manyRows,
  original,
  "display changes never mutate the source reminders",
);
console.log(
  "Monitor bulk expansion respects filters, pages, manual toggles and independent reminder actions",
);
