import type { NoticeWindow } from "./stockTapeModel";

export type NoticeLabel = {
  label: string;
  tone: "risk" | "watch" | "progress" | "info";
  /** In the chart summary only. Same topic can recur on several dates. */
  disclosed?: string;
};
type Notice = NonNullable<NoticeWindow["items"]>[number];

// Historical summaries and negated statements can name a penalty or a
// filing without reporting one. Avoid making a new adverse event out of them.
function regulatoryExplanation(title: string) {
  const topic =
    /处罚|立案|纪律处分|通报批评|公开谴责|监管|责令改正|警示函|关注函|问询函/;
  if (!topic.test(title)) return false;
  const denial =
    /不存在|不涉及|不构成|不予|未予|免予|免于|未(?:曾|受|被|收|接|有|遭|发生|涉及)|从未|并无|没有|有无|是否|无(?:行政|处罚|违法|违规|立案|监管)|撤销|终止调查/;
  return (
    denial.test(title) ||
    (/(?:近|过去)[一二三四五六十0-9]+年/.test(title) &&
      /说明|情况|记录/.test(title))
  );
}

/** Literal disclosure topics only. A title cannot establish causation, who
 * was sanctioned, the size of a transaction, or its effect on the price. */
export function noticeLabels(title: string): NoticeLabel[] {
  if (typeof title !== "string" || !title || title.length > 1000) return [];
  const t = title.normalize("NFKC").replace(/\s+/gu, "");
  if (
    /法律意见书|核查意见|管理办法|管理制度|自查报告|示范文本|操作指引|独立意见/.test(
      t,
    )
  )
    return [];
  if (/澄清|辟谣/.test(t)) return [{ label: "澄清说明", tone: "info" }];
  const tags: NoticeLabel[] = [];
  const add = (label: string, tone: NoticeLabel["tone"] = "info") =>
    tags.push({ label, tone });

  if (!/转债|债券|基金/.test(t) || /股票交易|股价/.test(t)) {
    if (/(?:不存在|未发生|未出现|不属于|未达到|未触及).{0,24}异常波动/.test(t))
      add("波动说明");
    else if (/(?:股票交易|证券交易|股价)(?:价格)?严重异常波动/.test(t))
      add("严重异动", "watch");
    else if (/(?:股票|股价|交易|证券)(?:交易)?(?:价格)?异常波动/.test(t))
      add("交易异动", "watch");
  }

  if (regulatoryExplanation(t)) add("监管说明");
  else if (/行政处罚事先告知|行政处罚及.*事先告知|拟行政处罚/.test(t))
    add("处罚事先告知", "risk");
  else if (/行政处罚决定书|受到行政处罚|行政处罚及市场禁入决定/.test(t))
    add("行政处罚", "risk");
  else if (
    /立案调查|立案告知书|被.{0,20}(?:证监会|证监局|证券监督管理委员会)立案/.test(
      t,
    )
  )
    add("立案披露", "risk");
  else if (/纪律处分|公开谴责|通报批评/.test(t)) add("纪律处分", "risk");
  else if (/警示函/.test(t)) add("警示函", "risk");
  else if (/监管警示/.test(t)) add("监管警示", "risk");
  else if (/责令改正|行政监管措施/.test(t)) add("监管措施", "risk");
  else if (
    /延期.*回复|延迟.*回复/.test(t) &&
    /问询函|监管函|监管工作函|关注函/.test(t)
  )
    add("延期回复", "watch");
  else if (/监管(?:工作)?函|监管工作意见/.test(t))
    add(/回复|答复/.test(t) ? "监管回复" : "监管函", "watch");
  else if (/问询函|关注函/.test(t))
    add(
      /回复|答复/.test(t)
        ? "问询回复"
        : t.includes("问询函")
          ? "问询函"
          : "关注函",
      "watch",
    );
  if (
    /(?:不存在|不涉及|没有|无(?!法)|不触及|未触及).{0,20}(?:终止上市|退市风险|强制退市)/.test(
      t,
    )
  )
    add("退市说明");
  else if (/撤销.*(?:退市风险警示|其他风险警示)|解除.*风险警示/.test(t))
    add("风险警示变更");
  else if (
    /退市风险|退市整理|强制退市/.test(t) ||
    (t.includes("终止上市") && !/转债|债券|基金/.test(t))
  )
    add("退市风险", "risk");
  else if (
    /被实施其他风险警示/.test(t) &&
    !/可能|未被|不会|不再|不涉及|不存在/.test(t)
  )
    add("其他风险警示", "risk");
  else if (/风险提示|风险警示/.test(t)) add("风险提示", "watch");

  // Eligible shares can start trading without any shareholder selling.
  if (
    /限售(?:股|股份|流通股).{0,16}上市流通/.test(t) &&
    !/暂不|尚未|未能|无法|推迟|延期|暂缓|取消|终止|撤销/.test(t)
  )
    add("限售流通", "watch");

  for (const action of ["减持", "增持"] as const) {
    if (!t.includes(action) || t.includes("增减持")) continue;
    const reduction = action === "减持";
    const related = t.includes(reduction ? "增持" : "减持")
      ? t
          .split(/暨|并|及|、|同时/)
          .filter((part) => part.includes(action))
          .join("暨")
      : t;
    const phase = related.slice(related.indexOf(action));
    const before = related.slice(0, related.indexOf(action));
    if (
      /(?:无|没有|未有|不存在|未制定)(?:任何|进一步|相关|股份)?$/.test(
        before,
      ) &&
      /计划|意向|安排/.test(phase)
    )
      add("无" + action + "计划");
    else if (
      reduction &&
      /违规减持|违反.{0,12}不减持.{0,12}承诺/.test(related)
    ) {
      if (
        /不存在|不涉及|并无|未发生|未违反|未违规|没有|是否|涉嫌|未发现|无违规/.test(
          related,
        )
      )
        add("减持说明");
      else add("违规减持", "risk");
    } else if (
      reduction &&
      /不减持.{0,14}承诺.{0,10}(?:届满|到期|期满)/.test(related) &&
      !/尚未|即将|延期|延长/.test(related)
    )
      add("不减持承诺到期");
    else if (related.includes("不" + action)) add("不" + action);
    else if (
      ["未", "未实施", "未进行", "未实际", "未通过交易所"].some((prefix) =>
        related.includes(prefix + action),
      )
    )
      add("未" + action);
    else if (/终止|取消|不再实施/.test(related)) add(action + "终止");
    else if (/权益变动报告书|更正|补充说明/.test(related)) add(action + "说明");
    else if (/未完成|未实施完毕|未实施完成|未能完成/.test(related))
      add(action + "未完成");
    else if (/未(?:能|实际)?(?:实施|执行|启动|开始)|暂缓实施/.test(related))
      add(action + "未实施");
    else if (
      /不涉及|不存在|并无|未发生|未披露|没有|是否|有无|无意|未有|暂未/.test(
        related,
      )
    )
      add(action + "说明");
    else if (/实施完毕|完成/.test(phase) || related.includes("完成" + action))
      add(action + "完成", reduction ? "info" : "progress");
    else if (/实施结果|结果公告/.test(phase)) add(action + "结果");
    else if (/届满|到期|期满/.test(phase)) add(action + "期满");
    else if (/进展|过半|已实施|累计/.test(phase))
      add(action + "进展", reduction ? "watch" : "progress");
    else if (/预披露|计划/.test(phase) || related.includes("拟" + action))
      add(action + "计划", reduction ? "risk" : "watch");
    else add(action + "披露", "watch");
  }
  if (
    /回购/.test(t) &&
    /股|回购方案|回购报告书/.test(t) &&
    !/质押式回购|债券回购|逆回购/.test(t)
  ) {
    if (/限制性股票|股权激励|激励计划/.test(t)) add("激励回购");
    else if (/回购注销|注销.*回购|回购.*注销/.test(t)) add("回购注销");
    else if (/终止|取消|未实施|未回购|不回购|未完成|尚未|无回购|未进行/.test(t))
      add("回购变更");
    else if (/回购.*(?:进展|首次)|首次回购/.test(t))
      add("回购进展", "progress");
    else if (/回购.*(?:完成|结果|完毕)/.test(t)) add("回购结果");
    else if (/回购.*(?:预案|方案|提议|计划|报告书)|提议.*回购/.test(t))
      add("回购方案", "watch");
  }
  if (!/说明会|交流会|路演|预约披露|不存在|不涉及|未达到|未披露/.test(t)) {
    if (/业绩.*(?:修正|更正)|修正.*业绩/.test(t)) add("业绩修正", "watch");
    else if (/业绩预增|净利润预增/.test(t)) add("业绩预增", "progress");
    else if (/业绩预盈/.test(t) && !/无法|未能|不再/.test(t))
      add("业绩预盈", "progress");
    else if (/业绩预减|净利润预减/.test(t)) add("业绩预减", "risk");
    else if (/业绩预亏|业绩首亏|业绩续亏|预计亏损/.test(t))
      add("亏损预告", "risk");
    else if (/扭亏为盈|业绩扭亏/.test(t) && !/无法|未能|不能|难以|尚未/.test(t))
      add("扭亏披露", "progress");
    else if (/业绩预告|业绩快报/.test(t))
      add(t.includes("业绩快报") ? "业绩快报" : "业绩预告", "watch");
  }
  return tags;
}

export function noticeFeed(items: Notice[] = []) {
  const rows = items.map((item) => ({
    ...item,
    tags: noticeLabels(item.title),
  }));
  const tagged = rows.filter((item) => item.tags.length);
  const unique = new Map<string, NoticeLabel>();
  for (const row of tagged) {
    for (const tag of row.tags) {
      const previous = unique.get(tag.label);
      if (!previous || row.published_date > (previous.disclosed ?? ""))
        unique.set(tag.label, { ...tag, disclosed: row.published_date });
    }
  }
  const rank = { risk: 0, watch: 1, progress: 2, info: 3 };
  const highlights = [...unique.values()].sort(
    (a, b) =>
      rank[a.tone] - rank[b.tone] ||
      (b.disclosed ?? "").localeCompare(a.disclosed ?? ""),
  );
  return { rows, tagged, highlights };
}
