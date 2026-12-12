# 主线复盘 · 错例与规则对照

`review-learning-v1` 是主线复盘响应的 `learning` 只读投影。页面组件 `ReviewLearning` 接受 `ReviewLearningData`，在已有结果内切换窗口、记录类型和复算日期。使用说明见[复盘学习评价](../docs/复盘学习评价.md)。

## 边界与日期

- `app.services.review_learning.build(conn, frame, body, tracking) -> dict` 复用调用方已开始的只读业务 SQLite 事务和已核验的 V2 正式收盘帧。核对版本、交易日、档位及快照标识。唯一数据读取为 `review_ledger.history(conn, frame, limit=60)`，不取当前榜替代原判断，不发起任务，不写入或访问行情库。
- 先排除所选日之后的记录，再取最多 60 个留存收盘，每日最多 3 个方向。末日必须是所选交易日。若留档提供的 `previous_date` 与上条日期不符，只保留从断点开始的最近一段并说明原因。没有完整日历依据时不向更早日期扩窗。收盘空榜计入日期，无效收盘单列缺档。
- 一条样本对应判断日、完整 `key` 和 `round_id`。沿用原账本对来源、冻结归属、轮次、可比报价和严格下一市场日的核验。计分只接受布尔 `predicted`，以及 `outcome` 为 `met` 或 `not_met` 的客观同轮结果，且 `判断日 < next_date <= 所选日`，`next_date` 与紧邻的下一条有效收盘日期相同。没有次日结果的所选日不展示未来字段。
- 未到期 `pending`、证据不足 `unknown`、无明示判断 `unpredicted` 相互排斥，均不计分、不训练。空榜不产生判断。现行原规则对上榜者提出延续假设，未上榜不能推成否定判断。历史回放不代表当时生成过预测。

## 逐日对照

按判断日升序计算一次，再截取最后 20 和 60 个收盘，按原判断的 `replay` 分为 `live` 当时记录和 `replay` 事后回放。窗口内不跨组补足天数。两窗口的重合日期共用同一份计算，不在 20 日起点重置学习。最多 60 日内从无先例开始，移动截止日时最早可用的历史也会滚动。

| 字段 | 冻结的试验规则 |
| --- | --- |
| `baseline` | 原档对次日同轮延续的明确假设 |
| `candidate` | 对判断日 D，只回看前 `lookback=20` 个留存收盘中同记录类型、同原排名、同预测方向的可评条目。反馈日须严格早于 D。当先例 `prior >= min_prior=5` 且 `2 × prior_errors > prior` 时反向，其余沿用原判断 |
| `always_negative` | 相同样本全部判不延续，正确数等于 `scored - met`，漏判数等于 `met` |

当时记录组的反馈若标记 `next_replay` 或实际核验时间 `checked_at_ms` 的北京时间日期与次日收盘日不一致，则标注 `late_feedback`，仅用于回看结果，不教给后来的当时记录。回放组按历史交易日模拟逐日揭晓，仅在组内使用。判断日本身才揭晓的结果、当前方向次日排名、核心、队伍和后续切换均不参与当日候选规则。

三行共享同一批 `scored` 条可评记录。每行包含正确 `correct`、找回真实延续 `true_positive`、判断延续但未达标 `false_positive`、判断不延续却达标 `false_negative`。应满足

- `correct + false_positive + false_negative = scored`。
- `true_positive + false_negative = met`。延续召回展示 `true_positive / met`，无真实延续时没有分母，显示横杠。
- `changed` 为候选改判次数。若候选正确数高于原判断、仍未超过全部判不延续，页面明确指出，并同步给出召回及漏判。每组可评日不足 `min_days=20` 标记 `insufficient`。超过该数也仅描述样本，样本不均衡、同日相关性及事后回放均不能用来证明提升。无收益比较，不发布或自动应用规则。
- 界面同时列出总体正确率 `correct / scored` 和延续找回率 `true_positive / met`，显示百分比及原始分子、分母。百分比只为显示取一位小数。逐日复算默认覆盖本窗口同组的全部日期，可切换单日和检查项。汇总保持所选窗口原值，表内小计随筛选更新。可比较列在所有匹配项上按原始值排序后分页，空值置后。

## 返回结构和错例

`state` 为 `available`、`partial`、`empty`、`unknown` 或 `pending`，`reason` 为原因或空。缺少所选日记录或身份不符时仅返回状态和原因。全为空榜为 `empty`，仅待次日为 `pending`，没有可评分项且有证据缺口为 `unknown`。已能计分但不足 60 日或有不可核条目为 `partial`。正常最后一日等待反馈不单独触发缺档。

- 有记录时返回 `version, as_of, lookback, min_prior, min_days, windows, daily`。每个窗口有 `size, start, days, live, replay`。两组均给出留存日 `days`、空榜日 `empty_days`、缺档日 `unknown_days`、可评日 `scored_days`、`total = scored + pending + unknown + unpredicted`、实际延续 `met`、三行计分、`changed, insufficient, checks, switch_unverified`。
- `daily` 按日期升序给出 `date, replay, gap, total`、三种排除数量、`issues`、`switch_unverified` 和可评 `items`。每条含原身份、名称、原排名、`predicted, candidate, prior, prior_errors, next_date, met, reason, late_feedback`，并保留下表证据。逐日按相同条件统计即可重算各窗口。反馈说明和证据短句最多各 120 字。
- `checks` 各项返回 `count` 和 `known`，分别为成立次数和该项可核分母，同一条可以有多项。逐条对应字段为布尔值或空。无分母不报零比例。

| 检查项 | 可核分母与成立条件 |
| --- | --- |
| `dropped_met` | 已核次日掉出前三的方向中，原轮仍延续。排名缺失不能推定掉榜 |
| `risk` | 次日原核心负反馈可核的方向中有负反馈，`risk_note` 保留原核心事件或缺口说明 |
| `team_loss` | 原独立响应只数 `original_count > 0`，且交集 `retained` 介于零和原数之间。严格少于一半记流失。另给 `next_count` 与 `change_reason`，不作资金流解释 |
| `early_switch` | D 原榜首掉出次日榜，D+1 新榜首的完整来源代码不在原榜，两次原判断同组且均可评。D 原轮在 D+1 仍达标而新榜首在 D+2 未达标，标记疑似切换过早。`replacement` 给出接替者身份及其核验日、结果。新榜首证据未齐只记 `switch_unverified`，不影响 D 的次日评分 |

切换只描述榜首变化，不证明实际发生过操作或旧方向在第三日继续走强。重开轮次不接续旧轮，疑似切换也不把同一代码的换轮当作新题材。
