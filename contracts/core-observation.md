# 独立核心观察

主线、手选关联、轮动、回顾、推演和抱团共用[只读分析接口](core-pulse.md)。用户确认加入时使用下方的手动池写入接口。手选、自动判断与已冻结留档各自保留。

## 手动股票池、当日热点与分档观察

前缀 `/api/v1/core-observation`。日期默认上海服务日期。手动池只接收本地证券主表可核验的 A 股，兼容沪深北证券 ID。同一股票可以跨组，报价只请求一次。池内最多 100 只、最多 100 个分组。组名去掉首尾空白后 1—80 字，不区分大小写去重。股票删除只影响随后冻结，组删除只解除归属。空组、未分组、超限与缺档分别保留。

| 方法和路径 | 请求与返回 |
| --- | --- |
| `GET /manual-pool` | `{revision,capacity,group_capacity,today,default_date,items:[{instrument_id,name,group_ids}],groups:[{id,name,origin?}]}` |
| `POST /manual-pool` | `{revision,instrument_id,group_ids}` |
| `POST /manual-pool/collect` | `{revision,instrument_ids,group_id,new_group}` 四键必填。选 1 至 100 个互不重复的证券 ID。已有组 ID、新组名至多一项非空，两项均为 `null` 时只补新股票。成功返回完整当前池。 |
| `PATCH /manual-pool/{instrument_id}` | `{revision,group_ids}` |
| `DELETE /manual-pool/{instrument_id}?revision=` | 删除活跃池成员 |
| `POST /manual-groups`、`PATCH /manual-groups/{id}` | `{revision,name}` |
| `DELETE /manual-groups/{id}?revision=` | 解除归属并保留仍在池内的股票 |
| `GET /manual-settings`、`PUT /manual-settings` | PUT `{revision,sampling_enabled?,auction_enabled?,interval_minutes?,include_hot?}`，至少提交一个布尔项。返回 `{revision,sampling_enabled,auction_enabled,interval_minutes,include_hot,hot_capacity,max_quote_requests_per_day,capacity,pool_count,selection_state,selection_reason,sampling_state,sampling_reason,auction_state,auction_reason,auction_scope}` |
| `GET /manual-session?date=` | `{date,state,reason,as_of,groups,items,slots,summary,auction,hot_scope}` |
| `GET /manual-cadence?date=` | 指定独立观察日，返回 `{date,slots:[{slot,interval_minutes}]}`。主线页标题只需要每档原节奏。留样档按核验通过的冻结版本，其他档按对应时刻的设置修订。缺少该档的价格或成员不推断为零。完整留样、手选留档及个股证明仍按需读 `manual-session`。 |
| `GET /manual-session?date=&compact=true` | 最近有效档保留完整内容，其他有记录的档标记 `compact=true`，仅保留原股票、分组、价格和涨幅。逐股、竞价和完整档附原归属 `related` |
| `GET /manual-session?date=&roster=true` | 名单读法，`roster_only=true`。保留逐档覆盖、状态、原始时点、有效成员的最新证据和可比口径。只读核验所需的近期明细，省略逐股整日路径、竞价和分组汇总，不可把省略字段当作缺报。 |
| `GET /manual-session?date=&roster=true&proof=证券代码` | 在同一份名单里仅为指定个股还原完整逐档核验。`proof` 必须为合法 A 股代码且带 `roster=true`。名单读法与 `slot` 互斥，非法组合返回 422。 |
| `GET /manual-session?date=&slot=HH:MM` | 只返回对应完整档 `{date,slot}`，不存在时 `slot=null` |
| `GET /manual-session-revision?date=` | `{date,settings_revision,version}`，轻量核对名单、终态回执、竞价、缺档时间和发布版本变化 |
| `GET /manual-suggestions?date=&cutoff=` | `{date,cutoff,state,reason,items}`，可选截止时点为所选日北京时间 `HH:MM`，仅显示当时已可知的证据。建议附 `id,name,topic_id,round_id,source_id,source_sha256,observed_at,available_at,stage,reason,members` |
| `POST /manual-suggestions/adopt` | `{date,cutoff?,suggestion_id,name,instrument_ids,revision}`，按同一可知截止核对原建议后在同一短事务建组并只加所选股票 |

`collect` 用本地证券目录在事务外核验身份。短事务内校验业务锁、当前版本、组名与容量。新股添加一条，已有股票只追加尚未加入的目标组。重复提交相同归属不递增版本。任何一项失败整批回滚，版本或容量冲突返回 409，调用端重读后由用户再次确认。此操作不修改自动热点、历史名单、采集设置或自选。

「观察名单」取 `manual-pool` 当前手选与所选日 `manual-session` 的并集，按 `instrument_id` 去重。手选分组始终取当前池，历史来源按原日冻结的身份与归属显示。同股可以同时属于手选和自动热点。历史独有成员不占当前手选容量。无留样时仍可查看手选，不能推断过去已入池。

跟随最新时，观察池按自身留样周期更新。显式固定盘中档位时，只从已收到的成功或部分成功档重建当时可见的成员和分组 ID，截止到北京时间所选分钟结束，午间截止 11:30。行内证据使用同一范围。较上档变化需要同一时段、相同采样间隔、相邻且都有报价。对应的 [`pulse/hand`](core-pulse.md) 只补充行情与角色，不决定名单归属。

增删改和采纳成功均返回刷新后的原对象。池版本与采集设置版本分别比较，冲突返回 409 并重读；两个采集开关各有独立执行版本，修改其中一项不会撤销另一项。新安装和恢复副本默认关闭两项，旧五股授权不继承；池、分组和历史留存保留。建议来自按当时原归属和独立多股响应核验的 V2 盘中主线初现或复核事件，同名、已采纳与高度重叠建议去重。建议本身只读，采纳不会打开采集开关。分组的来源、轮次与当时证据随采纳写入后续冻结。

`today` 始终为实际上海服务日。工作台未手选日期时使用 `default_date`，在开盘前和休市日保留最近有留档或已发布行情的日期。北京时间 09:30 起切至已核验的交易日。若同日手动池已绑定并核验终态竞价且有有效逐股结果，可提前切换。日期选择器支持手选实际今日和恢复自动跟随。历史成员和组按原冻结读取，当前名单编辑及采集授权仍按各自实际日期和版本执行。`GET /manual-session` 无日期参数时仍读取服务日。

候选组列表保持接口顺序，题材名称仅筛选当前响应。截止时点由服务端核验，前端仅展示日期和截止时点与当前选择相符的响应。成员复核显示该建议返回的名单与可知时刻，来源原始理由按需展开。历史建议的采纳沿用复核时的日期、截止时点和建议 ID，写入当前观察池。

### 采样授权与热点范围

- 只有同时提交 `sampling_enabled=true`、整数 `interval_minutes=1|5` 和布尔 `include_hot` 才能选择新频率或自动热点。残缺、类型错误的组合返回 422。旧授权、新安装及停用后再用旧格式开启均按 5 分钟、仅手动池处理。竞价单独保存，保留现有盘中策略。恢复副本中的新授权默认关闭。旧研究模式的 410 和五股任务冻结规则不变。
- 迁移 060 保留旧批次与原样本。新分钟档版本为 `core-observation-manual-1m-v1`，采样授权按修订绑定。唯一 worker 在登记与执行时核对授权、日期、窗口、冻结池及热点快照摘要，设置改动只影响后续档位。单个时间点只允许一档，原任务不会改频、扩池或追补历史。
- `include_hot=true` 时先读交易日开盘前可核验的上一交易日收盘、对应代际的成员目录和当时已经留存的 V2 盘中主线。前日连板按板高、成交额降序和代码取前 6 只，盘中多股独立响应按可知时刻及候选规则去重，至多 3 组、每组最多 2 只。原证据变更才更新当日热点快照。最多 12 只候选，手动股优先，同股合并，合计不超过 100 只。没有候选时只留缺口，绝不以当天收盘或最新成员回填。自动热点不写入手动池、不改变竞价范围。
- `hot_scope={count,included,gaps,recorded_at,previous_date}` 说明最近快照的候选与实际纳入数量。单股 `hot={first_slot,origins,topics,total}` 留下首次纳入、来源、摘要及归属。紧凑回放和原档详情的 `related={topics,total}` 从各档当时已知的代际核验，最多返回 10 项，完整数量另记。池内涨幅差以百分点计，只比较同一有效档、同源代码及成员日期或同一主线证据与轮次的个股。
- 完整交易日按间隔最多 48 或 240 个批量报价请求。剩余额度未知，来源明确返回认证、权限或限流拒绝时当日后续报价停止。1 分钟是留样间隔，主线仍按独立的盘中快照更新。前台分钟模式每 4 秒只核对版本，变更后重读，检查失败退回 30 秒间隔。网页刷新不会触发报价。

### 档位与报价

- 唯一 worker 检查当日交易日历、行情依据、来源和空池。已有任务和竞价计划优先；队列空闲且日历已就绪时，先登记到点的采样，再按原窗口登记新的盘中快照和十分钟监控。上午 09:30—11:25、下午 13:00—14:55 每 5 分钟一档，共 48 档。已授权的 1 分钟档为 09:30—11:29 和 13:00—14:59，共 240 档。午休断开。档首 15 秒内登记、20 秒内验收，每档最多一次报价请求。错过、忙碌、停牌、被拒、来源缺报均留可辨认缺口。每档按登记时冻结姓名、归属、设置、日历、已发布代际和来源。配置变更、租约变化及迟到不得发布无效结果。改组对下一次冻结生效。日历准备有当日窗口及一次有界来源预算。
- 竞价在 09:25 前冻结股票、分组和授权，新自动任务使用 09:26—09:30 前终态窗口。已冻结任务沿用各自窗口。全局已有授权时优先维护原名单，手动池只共享已在名单内的报价和剩余容量，满额显示范围缺口。一日共用永久竞价日账，原任务范围保持冻结。单独核心任务不取短线基准或发现。
- `slots[].status` 可为 `pending/disabled/empty_pool/waiting_hot/source_blocked/calendar_unknown/closed/missed/queued/running/succeeded/partial/skipped/failed`。每档 `{slot,interval_minutes,status,reason,observed_at,groups,items,coverage}`。覆盖的 `expected/observed/missing` 按股票数计，无法证明应采范围时为 null。逐股来源没有证券时间时，`clock_quality=batch_time_only` 和 `sampled_at` 保留批次时点。
- `slots[].items[].observation` 包含 `direction/previous_slot/support/resistance/within_levels/oscillation_start_slot`。相邻方向须同一盘中交易时段、连续档、同来源且前收一致。越过参照须相邻档使用同一未复权手动画线及其修订。区间震荡须连续三个可比档、同一组有序冻结线、三点均在区间内且方向反转。价位状态附 `price/annotation_id/evidence_slot/evidence_price/evidence_basis`，缺判断依据保留待核。
- `items[]` 记录 `instrument_id,name,group_ids,sampled_at,clock_quality,price,change_pct,first_positive_slot,first_positive_state,auction,close,pullback,support,resistance,intraday_board,prior_movement,suspension`。首次正涨幅是留样报价相对来源前收大于零。同档并列，前档不连续、跨午休或基准变化时只记首见。未知数值返回 null。盘中板况附 `state,source_id,observed_at,board_count`，只取已核封板、炸板、回封或跌停。只有同一证券、报价时刻和价格能对账时，最近报价的 `quote_board` 或分档单股的 `intraday_board` 才贴在留档涨幅旁。独立盘口证据按原时点显示，正式收盘使用自身板池。板高缺证保留 null。
- `items[].close_observation` 在同日正式收盘可核验时返回 `state=official`、`open/high/low/open_to_close_pct`、冻结价位对照和 `within_levels/range_held`。价位判断复核同源、同参照和前收。盘中触价或越价用可比样本作为依据，或用开盘前已存在的同一画线与正式日高/日低对照。两条开盘前冻结线均可比、且正式日高日低均未越界时才标记 `range_held`。正式收盘不可用时，`state=pending` 并附末次有效留样。
- `summary.state` 为 `intraday/pending_close/closed/unavailable`。每组列出 `leader_ids,follower_ids,unknown_ids,change_min,change_max,change_basis,max_gainer_ids,max_pullback_ids,max_pullback_pct,max_pullback_basis,coverage,stage`。组内覆盖按已到期证券×档计，附 `expected_slots/observed_slots/missing_slots/close_observed`。同一期组间可跨组观察，先后表示在相应档位观察到上涨。回落的 `peak_price/peak_slot/end_price/end_slot/change_pct/basis` 使用最高已留样价格与正式收盘或末次留样。组最大回落取同口径可比成员的最小值，负值代表回落，零代表可核验的未回落，未知为 null，负值同幅并列。从 15:00 起等待已核同日正式发布，等待期间仍显示盘中口径。支撑和压力只使用采前冻结的同日未复权用户画线并注明参照时点。近 3/5 日依据首档冻结之前已发布的来源代际、连续市场日、真实收盘、未复权和公司行动核验。组的调整、扩散、加速和退潮从同来源同轮次有据阶段读取，缺证显示待核。阶段的 `as_of/source_id/source_sha256` 标识最近核验档。核验到同日原变化档时另返回 `milestone_at/milestone_source_id/milestone_source_sha256`。
- 每档 `observation` 附 `label/detail/strength/step_pct/vs_open_pct`。相邻档须通过同源、同前收和连续性检查。与之前至少两档、最多五档比较得到 `reference={basis:prior_samples,from_slot,to_slot,low,high,state}`，其中 `state` 为 `above/below/inside`。缺报价、跨午休或批次重新起算时截断。采样高低点只代表已观察到的价格范围。突破压力或跌破支撑另需采前已冻结的同一条价位线。
- 分档 `observation.tone` 对应本档最终结论。走强、突破或收复用 `positive`，走弱、跌破或受压回落用 `negative`，持平、震荡或仅触及价位用 `info`。本段首档及缺少报价时用 `unknown`。当档涨跌幅单独以昨收为基准。最近档 `session_reading.latest.tone` 与重点档 `points[].tone` 沿用各自原档判断。重点档另列 `sample_roles[]`（采样最高、最低）和 `verdict_label`（本档结论），`label` 保留含采样标记的完整描述。
- 盘后 `close_observation.label_parts[]` 为带 `text/tone` 的结论片段，分别标记开盘相对昨收、收盘相对开盘及已核板况等事实；低开高收等混合走势按各自基准显示。原 `label` 继续提供完整结论。当日竞价与收盘可比时，`auction_to_close.verdict` 为完整说明中的竞价到收盘结论，方向由 `change_pp` 表示。
- 分档走势的 `session_reading.path_parts[]` 按原文顺序返回 `{text,tone?}`，拼接后即为 `path_summary`。首末可比报价的涨跌、持平按两端实值标记。从采样低点至高点或反向的回升、回落仅在两者之间每一档连续可比时标记方向。缺档两侧分别观察到的高低点、来源变化和单档记录保留普通文字。
- 每股 `session_reading` 返回最近有效档 `latest`、同来源同前收采样范围 `sample_high/sample_low`、`path_summary`、覆盖 `coverage={expected,observed,segments}`，以及最多六个带时间、价格和依据的 `points`。收盘判读 `close_observation.label/detail/close_position_pct/from_high_pct` 描述正式收盘在同日日线区间的位置、相对日高回落和已核板况，同价日无区间百分位。与分档留样对比需同源且前收一致。组内涨幅比较使用同日正式收盘或同一最近采样档，返回 `comparison_slot/comparable_stocks`。这些投影复用当日已读记录。
- 盘后 `items[].close_observation.level_references` 将自动水平区、可重现的风险边界及突破参考与正式日高低收逐项对照。`basis=automatic` 绑定当日已完成的十分钟终档、冻结名单与配置、手动池相同已发布代际，重核入参 SHA，再按原算法重算前 130 个交易日以内的原价行情及公司行动；仅采纳回算值和保存依据一致的参照，已失效、无法复核的历史风险锚不参与。`basis=previous_session` 使用原代际严格前日高低，分别补充缺少的支撑侧或压力侧参照。前收不可比、价格单位或复权依据不同时不作对照。每条含 `kind/label/lower/upper/state/detail/basis_date/source_id`，自动参照另含 `batch_id`。`level_reference_note` 优先列出价格进入、跨过或收在区间内的一项。日线对照不推断触达时间。全部用同日已有留档，单次批量读取证券集合，缓存命中继续验证命名行情对象 SHA。
- `manual-settings.auction_scope` 展示当前模式 `shared/independent/legacy` 和容量。`last_frozen` 只取最近一份具有实际名单的原任务，核验任务参数 SHA、原手动池授权和纳入/遗漏名单；列出日期、模式、原全局占用、追加手动股前空位、原手动池入围及遗漏代码。范围未经核验时为空，当前设置和过去冻结分别展示。下一日名单以对应任务实际冻结为准。
- 正式收盘与同股同日已入围的有效竞价可核验时，`items[].close_observation.auction_to_close` 返回 `auction_snapshot_id/close_generation/previous_close/auction_price/close_price/auction_pct/close_pct/change_pp/detail`。同源人民币未复权价格以分对齐，竞价价需等于正式开盘，终态前收需等于已核公司行动后的正式可比前收。两个涨幅和百分点差用同一前收原价计算，`change_pp=(close_price-auction_price)/previous_close×100`。只有竞价留档时也可对照已发布的正式收盘，5分钟覆盖仍按原档计。无法核对的成员省略此字段。
- 已冻结的竞价成员另有 `auction.scope_state=included/outside/unknown`，分别表示纳入、明确未入围和原名单待核。逐股报价无效不改变原名单归属。
- `auction` 返回 `{state,reason,as_of,coverage,groups,items,source_snapshot_id}`。覆盖状态为 `disabled/waiting/empty_pool/shared_unbound/missed/pending/partial/available/unknown/closed`。逐股附 `state,reason,auction_price,auction_pct,pre_close_price,observed_at,clock_quality`，终态报价重新核验原件 SHA、冻结范围、日期和终态标记。
- 核心竞价逐股返回 `previous_session/expectation/comparison`。形态来自 09:25 前可取得的严格前一交易日正式未复权日线和原板池。一字要求已核封板且有效开高低收同价。分歧回封要求已核封板、日线有价差和原开板证据。大涨、大跌使用已核的 ±5% 分类线。放量板要求原板池确认及当日成交量达到严格前日可比量的 1.5 倍。反复开板尾盘回封观察要求原开板次数至少 3 次和可比封板时点，末次封板在 14:30 起。缺过程或数据冲突保持待核。
- `expectation.kind` 为 `range/directional/unknown`。区间沿用原冻结同股同类 Q25–Q75，方向使用昨收和已核的不同价位的日高或日低作为门槛。比较按实际分价和来源前收核对，来源竞价涨跌幅与分价对前收方向冲突时保留待核，冻结区间另核验来源代际和公司行动。`auction.next_reference` 独立于所选日实际终态，返回已核正式收盘 `basis_date`、严格下一交易日 `target_date`、依据范围和逐股预期。日历缺失时目标日期为 null，预期仍可查看。参考只使用当时已发布依据，采用当前池或对应日期的真实名单并标明范围。查看预期和终态不创建任务。 [上交所交易规则](https://www.sse.com.cn/lawandrules/sselawsrules2025/stocks/exchange/c/c_20260424_10816482.shtml) [深交所交易规则](https://www.szse.cn/lawrules/rule/trade/current/t20260424_620190.html)
- 核心竞价默认先显示所选交易日和分组的终态报价覆盖及逐股比较，同日有终态报价时优先显示该股。冻结历史区间包含上下界；只有昨收门槛且竞价高于昨收时计为符合高开条件，有可比的独立上方价格且竞价越过时才计为超预期。弱开预期按相反方向观察，平开独立标明。仅有中性前收、缺报或来源基准不可比的股票保留原因。下一交易日预期可在当日结论下展开，无当日成员时默认展开，未知目标日保持待核。
- 手动核心观察的个股 K 线页在顶部列出观察日、已发布图表截止日、周期及组内切股控件。事件参照与图表设置在图表上方。手动页窄屏默认收起图表工具、量价参考和行情测量，保留事件选择、周期和切股入口；主价格图与已有副图共用画布，在 390×780 首屏至少显示 200 像素高的主价格图。个股资料及自选通过图表下方的折叠区查看。前复权初始口径、图表日期上限、组内切股及返回定位沿用原行为。

## 旧核心研究留档契约

以下为旧投影、分钟试采、竞价预案及发现档的原契约，供读历史和核验原任务使用。应用保留原 GET 及提醒已读，旧研究的创建、修订、纳入、采样设置写入、日历准备及核心竞价设置写入返回 410。已授权的旧冻结任务沿用原五股上限、原来源及窗口，不再登记新的旧模式任务。

版本 `core-observation-v1`。本模块使用唯一行情worker已发布的不可变本地来源，独立于旧 `intraday-core-plan-v1`、策略跟踪、自选与手动画线。研究身份、行情事实、价格假设、盘中采样质量、收盘结果分开；没有自动买卖、仓位分配或已确认弱转强信号。旧规则历史不补成新规则当时已经存在的计划，产品不导入ignored报告中的固定案例。

## 日期、范围与持续档案

核心页日期独立，默认上海服务日期；显式 `date` 接受有效 `YYYY-MM-DD`。缺指定日结果返回真实空态，不以最新报价或0替代。`today_pool` 始终是实际服务日已知研究池，`research_pool` 是所选日已知池，二者分别标日期。历史日期不会自动跟随今日发布。

证券必须带交易所。沪深主板 `000/001/002/003.SZ`、`600/601/603/605.SH` 属 `mainboard_core`；`300/301.SZ` 只属 `growth_arbitrage`，不进入主板候选统计。科创、北交、错配交易所及裸六位代码拒绝。该范围不等于指定日正常10%制度已核验；ST由当前冻结目录名称/显式字段形成代理，历史ST、新股特殊制度和真实持仓不充分时不得补成正常身份或可执行交易。

持续档案最多200条，超限明确拒绝，归档仍保留且不因10日未入池删除。`candidate_id/instrument_id/scope/first_observed_date/created_at_ms` 固定；修改只追加事件并递增 `revision`。路径 `trend/emotion` 可同时选择。生命周期为 `trial/focus/divergence/repair/acceleration/negative_feedback/ebb/archived`，是研究优先级，不自动认证市场龙头或参与资格。

每次维护完整保存 `name/observed_date/direction/batch/paths/lifecycle/reason/evidence/falsification`。`evidence` 需要1—16条 `{date,title,detail,url?}`，链接只接受http/https，证据日期不晚于观察日期；`falsification` 为1—8条明确条件，不能只维护名字。单事件JSON最多32KiB。

`knowledge_date` 与 `recorded_at_ms` 由服务记录。历史资料今天录入，即使 `observed_date` 较早，也不进入过去已知池；读取同时要求 `effective_date<=date`、`knowledge_date<=date`。新修订不能把有效日期倒退到上一修订之前。事件、已发布快照、原始样本禁止覆盖/删除；后来再修复不会抹掉原轮次失败记录。

## 只读与维护接口

前缀 `/api/v1/core-observation`。HTTP行情事实读取只用SQLite小投影，不联网、不打开行情对象或worker分析库、不创建任务或自动纳入；采样就绪检查沿用来源配置及凭据存在性核验，不读取行情。维护写业务SQLite短事务并检查业务锁。

| 方法/路径 | 返回与作用 |
| --- | --- |
| `GET ?date=` | `date/today/revision/available_dates/available_date_count/available_dates_complete/kind/snapshot/candidates/mainboard_core/growth_arbitrage/market/directions/next_session_plan/close_result/source/research_pool/today_pool/today_pool_date/basis_snapshot/session_plan/discovery/preparation/sampling/observation_summary/briefing/research_background/overview`；无快照时 `snapshot=null,candidates=[]` 并给原因 |
| `GET /revision?date=` | `{date,today,revision}`，64位opaque摘要；日期必须有效且10字符 |
| `GET /pool?date=` | `{date,version,items,total,reason}`，按所选日已知性读取持续研究池 |
| `POST /pool` | 完整研究字段加 `instrument_id`；创建 `revision=1`，已有档案409，不重复开轮次 |
| `POST /pool/{id}/events` | 完整研究字段加正整数 `expected_revision`，不再提交instrument_id；冲突409，成功追加事件 |
| `GET /pool/{id}/history?limit=` | 最近修订及完整总数，limit 1—500，默认100；GET不修改档案 |
| `GET /discovery?date=` | 选日或此前最近依据日的发现投影；未准备时pending、空建议 |
| `POST /discovery/{id}/accept` | 仅 `{instrument_id,source_fingerprint}`；匹配已查看来源才创建trial档案，已有档案返回 `already_maintained`，不修改或复活归档。前端也可预填完整维护表单后由用户保存 |
| `GET/PUT /sampling/settings` | 读取或完整保存独立试采配置，见下文；保存不采行情 |
| `POST /sampling/prepare` | 仅 `{expected_revision}`；显式登记当前日历准备任务，不开启试采、不采股票、不接历史日期 |

主视图和revision使用同一个 `_revision` 小摘要口径。摘要在同一SQLite只读事务内读取：选日daily/session记录的计数、ID、时刻，实际引用的basis快照与可用discovery记录，今日及选日事件修订向量，runtime/采样设置与相关日历小记录，选日batch状态分组及样本计数/ID/时刻，以及首屏所需的邻近收盘投影与当日终态竞价来源摘要。摘要不选择或解码 `projection_json/payload_json/capture_json/quote_json/state_json`，不遍历历史文件。计数和ID同时参与，新增记录即使同毫秒或ID排序较小也改变revision；同毫秒配置文本变动同样可识别。当前已启用试采还纳入worker存活布尔及来源配置身份；不以每次心跳时刻制造持续重载。未来日期快照、发现和采样不污染旧选日摘要。

前端页面可见时每5秒读revision，变更再读所选日详情；隐藏/离页停止，恢复后检查，慢请求不重复叠加。此5秒是界面探针，和60秒试采及行情时效无关。主响应revision可作为首屏基线；跨事务稍后到达的采样会在下一探针触发再读，不把GET当同步行情。

## 前日候选与当日核验

`overview` 为 `core-observation-overview-v1`，返回观察日 `date`、前日 `basis_date`、下一已核市场日 `next_trade_date`、依据投影 ID 与发布时间、`state/reason/items`。日历缺证时对应日期为 null。前日由观察日开盘前留存的校验日历或相邻盘后冻结日历证明，今日可使用已核当日日历回执。前日候选只取该日 15:00 后至当日结束前发布且通过 SQLite 投影 SHA 的正式收盘版本，逐只校验当时记录时间、行情日和主板重点资格。按当日所存关注顺序取最多五只，观察日的收盘、新维护对象与盘中形态不会改变这份顺序。没有当时名单或时间证明时给出缺档提示。

| 行项目 | 依据与输出 |
| --- | --- |
| 依据日候选 | 证券、对象修订、短理由、依据价与涨跌幅、同日板况及按需展开的冻结候选资料。与依据日匹配的 `basis_candidate.primary_judgment` 在「冻结名单依据」展示原保持与失效条件，收盘后仍可查看。价格为元，涨跌幅为百分数。 |
| `auction` | 最早可对账的同股同代际预案和原 `plan_id`，配合 SHA、严格前收、终态和原公司行动可比证明。采集范围绑定其他计划时标明不可比。合法已留存原件可用于只读对照，原件清理后可用原计划对应的已核结果台账。分别给出缺预案、采集未授权、待终态、缺本股样本或口径不可比。 |
| `intraday` | 同日、同股、同对象修订、同依据市场和主快照代际的 5 分钟留存样本。注明采样档与单股时刻质量。价位可比后展示站上或回踩的实际档位。两档跌破须为同一连续时段的有效相邻档。单凭价位时承接待核，旧采样缺公司行动证据时只显示报价与缺口。 |
| `next` | 观察日正式收盘及已留存的下一市场日历。区分待正式收盘、核心投影缺档、本股报价缺档、已从同日正式投影核验的全天停牌（`suspended`）及下一日未核验。收盘前 `conditional` 可提供原依据日条件预案，收盘后在「当日正式收盘结果」独立展示 `close` 与同日 `judgment`。 |

页面沿用 `overview.items` 的正式冻结顺序。当日收盘发布只更新对应对象的结果。选中对象并列展示同观察日的 `next.close` 和原冻结参照，采样留在独立行。原条件取与 `quote.date` 一致的 `next.conditional` 或 `basis_candidate.primary_judgment`。只有相同参照价、形成日及确认尺度可共用价位。缺少明确的同口径可比证据时，工作台不从报价重算旧条件结果。收盘后的下一步只取同观察日 `next.judgment` 或既有证据缺口。原条件、留存采样和来源记录在所属行下单项展开，明确区别依据日、快照实际发布时间、来源批次、本机接收与逐股报价时刻。

研究池、发现记录和当前维护为各自可直达的阅读视图。历史列表以 `research_pool` 的有效日和应用已知日为边界，只有同候选 ID、证券和修订的投影可补充同日行情与分析。历史同日报价缺失保留未知。当前维护通过 `GET /pool` 读取今日档案，继续追加写入既有修订接口。固定同组比较读取原计划留存的 `plan.peers`，标明计划和报价日期；更广研究方向使用独立筛选。历史档案与发现记录按证券连接，并分列当前维护日期。

工作台、研究池、时段资料、日 K、当日提醒与采集设置共享核心观察的选日。日 K 只出现一个完整图表，工作台入口上限为 `overview.basis_date`，历史档案入口按已核验的行情日期截断。两处均以本地前复权为初始口径并显示观察日和图表截止。页内返回及浏览器后退恢复来处、筛选、展开和焦点。原有 `date/alert/instrument_id` 提醒深链仍定位精确事件，只有显式点击已读才写回。设置的两个授权按各自修订保存，仅保留用户明确选择的同步操作。诊断仍是只读当前作用域。

板况证据仅在同日同代际正式收盘发布中追加。`overview_setup_version` 参与该次准备的来源指纹，旧缓存允许在正式收盘当日重新准备。跨日准备沿用原历史留存，首屏继续按当日发布时间核验前日名单。前段正式 4/5 连板后，至少核验相邻两日同股未复权一字行情与明确未开板证据。放量分歧还需同日正式板况、开板或日高至收盘回撤，以及前段连板之前完整 5 个市场日中至少 3 日已核正常成交区间的股数中位数。缺常态基期时保留已核板况及普通成交量比的完整口径名称。前高与防守展示依赖原锚定价位、形成日和已核历史窗口。换手需要独立核验流通股本。

## 昨日事实、今日计划与不可变发布

`core_observation_snapshot` 的 `trade_date` 是已发布行情依据日。日线plan的 `generated_date` 表示研究as-of日，实际生成/发布时间以 `snapshot.published_at_ms` 为准；今天回看旧日资料不代表旧日当时已经发布该计划。今日盘前/盘中使用独立 `core_observation_session_plan`：`session_date=今日`、`basis_date=严格前一市场日`，`created_at_ms` 是实际生成时刻。必须有已核验当日日历及严格前日已发布行情；不以星期推交易日，不把今天维护的对象回填昨天快照。

session输入研究知识截至今日，`quote/history/facts/analysis` 价格截至昨日；`analysis.basis_date/facts.basis_date` 明示昨日，`plan.generated_date/target_date` 为今日，`plan.source_date` 为昨日。其 `close_result=null`，昨日资料另列 `basis_snapshot`。同日正式收盘发布后不再生成旧盘前计划；旧session保留档案，等待新的daily投影时保持空态。15:00后本地维护不补造新的当日session。

worker冻结池成员修订、行情head、发布回执与来源指纹，事务外读有界本地行情、计算并写内容寻址JSON，再在短事务重核源/池/业务锁，保存SQLite投影及research retention pin。日线、session和发现各自不可变、幂等；源或分类在准备中变化会阻止发布，未被引用的本次派生文件可安全清理。JSON快照最大8MiB，SQLite主投影最大4MiB，发现和背景各512KiB；超限报错，不悄悄截断证据。

行情原价与真实股数用于当日事实。本地结构价使用观察依据日锚的 `continuous_prices/event_affine`，不直接用较晚日期锚的供应商前复权历史；公司行动缺字段、覆盖不足、币种不符、严格前日报价缺失时可比性未知。完整K线复用正式个股行情接口按 `basis_date` 打开，公开候选history仅最近8个实际报价；完整输入源由既有不可变行情及pin封闭。指标、30市场日/年内收益及涨停次数沿用 `stock_summary` 口径；未知保留null、原因和已确认下界，不补0。

## 判断、方向与发现建议

纯引擎不访问市场或数据库。候选保留维护身份与事实，新增 `analysis.selection`（thesis、hypothesis_state、why_now、role_evidence、not_established），以及analysis的support、counter、falsification、participation、retention、process；另有 `plan`（生成/依据/目标日期、scenarios、confirm、falsification_reference、peers/peer_group）。价位必须可比且窗口按严格市场日完整；前5日低、前20日高、固定MA10等是观察参照，非经过收益验证的买卖规则或最大亏损保证。

候选 `board_status.source_text` 保留同日来源的几天几板描述，字段为 `{label,state,source_date,reason,window_sessions,limit_up_count,source_path}`（附source）。仅正式收盘已核sealed、同日原价和正成交量、完整事件身份/日期/价格与非隔离父记录匹配时使用已有 `retained_proof/source_board_events/board_text_for`；state为reported时只是来源文本，不等同连续高度。冲突为conflict、缺档为unknown，绝不由高度或日线推算N天M板；保护期无同源日期参照时保持unknown，不冷读补充历史。此展示版本纳入派生缓存指纹，不增加来源扫描或改变来源SHA闭包。

每条证伪注明作用层、具体条件、形成日及可选价格；尚未收复与收复后再失守分开。市场负反馈只减弱环境支持，不因少量跌停变化机械触发个股订单。归档/退潮/负反馈保留历史，不因局部均线未破恢复旧资格。日线曾上冲后收跌停只说明未保持，不能补造尾盘时序、抄底时刻或分钟修复已确认。`participation_eligible` 始终false；真实竞价、分钟保持、可成交性及持仓风险预算尚未闭合。

市场背景来自同代际 `market_page('emotion',basis,summary_only=True).market_outlook`，保留原stage、entry_gate、axes、事实、覆盖和 `provenance.input_fingerprint`。其沪深原口径不冒充主板专属统计，不由研究池推全市场周期。方向/批次是研究分组，不以同涨同跌证明资金带动；新主题、新批次、同股再修复不混称新市场周期。

离线发现版本 `core-observation-discovery-v1`。情绪路使用完整确认ladder来源及本地原因分组，非旧outlook已截前5或核心前2；来源不完整该路unknown。趋势路独立使用全留存证券范围的严格T/T-30价块，未知端点不排名。仅正向已核端点形成相对强度观察，不据过去上涨保证延续；不写入旧1000只盘中池。合并最多30条，情绪/趋势各预留15，重复合并补位，主板优先、创业套利最多5；源内候选数、已核端点数、unknown、eligible和truncated明示。建议含代码、名称、scope、方向、路径、selection_reason、dated evidence、falsification与source fingerprint。兼容接受接口仍是显式操作；常规流程改由下述唯一worker自动纳入和更新研究优先级，不自动认龙或下单。

## 自动纳入、阶段与可选纠正

自动账本版本 `core-observation-automation-v2`（旧v1事件继续保留），沿用049的不可变事件表，不修改旧迁移或增加schema。仅唯一worker在空闲本地准备后同步，HTTP不触发。自动纳入日和knowledge_date均为实际服务日；旧依据日的发现不能回填旧已知池。同步前核验实际CAS、行情head、SQL/题材修订、发现算法、发现ID/指纹及事实引擎SHA；已有阶段仅来自同池修订的事实投影。盘中pending发现不能借同head旧发现绕过保护。

发现批次最多30条全部作为候选持续核验；不再用主板3+2、创业板1+1或自动活动20条限制截掉候选。全档案仍最多200，满额时明确capacity/skipped原因，不删除旧档案或复活归档。重点资格由同依据日结构证据决定，可以超过5；首屏按前一交易日冻结名单展示最多5条，完整评估池在「研究池与档案」。主板分钟采样独立最多5只。退出重点以retained继续风险跟踪。

池条目增加只读 `management=automatic/manual`、`automation` 和 `observation_priority=focus/retained`。automation保存version、basis_date、source_fingerprint、stage/state/reasons/evidence、previous、failure及priority。人工API仍仅接收原研究字段，不允许伪造自动来源；纠正自动档案时由服务保留自动身份及原observation_priority并记manual_override_date。当日及行情依据尚未超过纠正日时保留纠正，新的依据日才重新核验。候选 `analysis.stage` 公开code/label/state/basis_date/reasons/evidence/previous/failure/context/boundary；人工纠正标manual_override，原自动结果另存automatic_assessment。`repair` 是新增研究阶段，unknown不回退成人工旧标签。

自动阶段依据严格市场日、同锚可比日线及正式板况：收盘跌停或失守此前5日结构低点列negative_feedback；同源已核连板可列日线acceleration；未破结构的走弱列divergence；趋势参照保持列focus；不足列trial或unknown。它们是可解释研究条件，未作交易收益验证，不认证完整市场/题材周期或分钟买点。市场及已列方向样本作为独立上下文，不用个股池反推全市场，也不把环境标签机械变成订单门槛。

失败冻结日期、参照高点、失败日低点、原始报价及锚；跨锚只在原价核验后重表达。原失败后两个连续完整市场日收盘收复冻结参照及本次MA10，才记录独立repair；仅反弹保持ebb。失败后至少5完整市场日，且最近两次连续完整收盘均低于原失败日低点，才自动archived；单纯经过固定天数不退出，缺证据不归档。同依据重复核验保持阶段与事件幂等，后来修复保留原failure。缺旧失败参照不能借一次上涨重获旧资格。

`observation_summary` 是所选日已知池的身份摘要，供无今日事实投影时阅读；summary_only=true、quote=null、facts.basis_date=null、当前stage=unknown、plan=null。旧来源日与阶段仅在 `source_basis_date/source_stage` 单列，不是今日行情；原 `no_snapshot` 的candidates仍为空，已有消费者语义保持。历史快照及研究池不带入未来修订。

研究池沿用重点侧栏和详情标签，判断与证伪、K线、次日计划、盘中处理、价位对照和历史路径分别展开；其余档案、发现与人工纠正可展开。完整K线仅点击该标签后加载，沿用冻结依据日上限及本地前复权。不能因切换标签或旧依据摘要生成新行情或新计划。

市场卡展示现有market.event_counts，要求date与依据日一致、confirmed_count为有效非负整数。complete=true时显示确认数，完整零值显示0；complete=false时仅显示「已核N · 部分覆盖」，有有效candidate_count/unknown_count时附来源候选及未核数量，明确是已核下界，不冒充完整数量。错日、缺计数或完整性状态未知时显示「待核验」。此字段保留原scope，不冒称主板专属统计；封板率缺同范围逐股核验结果时显示「待核验」及原因，不自行拼分母。来源日、原口径和所选日缺结果说明随卡展示。内容区按回放版的标题/日期、市场卡、次日预案、侧栏/详情顺序排布，方向队列与本地刷新状态移至工作台后；行情和判断契约不变。

## 系统总结与下一交易日预案

顶层 `briefing` 为系统基于冻结事实生成的有界说明，用户不需要填写观察理由、阶段或预案。包含version/date/basis_date/state/headline/focus/directions/sections/gaps/source_notice以及requires_manual_writing=false；sections为intraday、after_close、next_session，每项有title/status/summary/items。next_session只使用严格下一交易日next_trade_date，旧当日计划target_date保持原义；竞价必须取得目标日严格前日收盘及公司行动，旧依据不自动充当前收，该共同说明只列在 `sections.next_session.gaps`，不逐股占据首条观察条件。个股item点名instrument_id/name/direction，给assessment、primary_judgment、watch_next、levels、peers、evidence_date/current_evidence/priority；旧repair/downside/stabilization保留兼容与完整证据阅读，不再作为每只股票默认并列的三种主判断。

每个 `primary_judgment` 只表达一个主要研究问题，版本 `core-primary-judgment-v1`：

| 字段 | 约定 |
| --- | --- |
| `scenario/label` | 固定五种：`repair_holding`修复保持、`strength_continuation`强势延续、`risk_defense`风险防守、`stabilization_watch`等待止跌、`unverified`待核验 |
| `summary/reason` | 一句主判断、其依据；首屏显示主判断及简短依据，完整证据按需展开，不把修复、风险、止跌的相反可能性机械重列 |
| `basis_date/evidence_state` | 明确依据日；`verified_daily/background_only/unknown`区分该日完整事实、较早日线背景与缺资料。背景不宣称当日仍强或已修复 |
| `interpretation` | 新冻结说明为 `frozen_evidence`；旧投影只读追加的解释为 `retained_evidence`，不冒称历史当时已写出的新观点 |
| `key_condition/invalidation` | 各一个 `{state,text,price,reference_date,confirmation}`；前者支持继续观察主判断，后者取消或重评该判断。state为 `conditional/unavailable`，confirmation为 `daily_close/evidence_required`；缺资料时price/reference_date为null，不填虚拟阈值 |

决策先核对同依据日完整日线、同锚覆盖与系统stage；人工纠正只使用另存的automatic_assessment，不能代替系统事实。正式收盘跌停、结构失守及未解除的旧失败优先风险防守；正式独立修复后改为修复保持，不因保留失败档案而永远判风险。无旧失败的focus/acceleration为强势延续，优先使用实际已守住的突破、趋势或结构参照；即使同时收复前日高点也不把正常强势改叫止跌。只有已核此前转弱背景的divergence/trial才列等待止跌，使用该日真实低点观察后续完整低点与收盘改善；其他缺证状态为待核验。

原失败已核冻结参照优先于新一日较低参照。风险防守的失效条件是此后两个连续完整市场日收盘均高于原参照及本次同锚MA10后重新评估，不是继续下跌条件，也不表示风险消失或原轮次恢复。修复保持/强势延续以有效参照继续保持为观察条件、后续完整收盘不再保持为取消条件；等待止跌以低点不再下移且收盘改善为观察条件、新低为取消本轮低点保持观察的条件。数值仅来自该依据日已核且可比的冻结来源，保留原形成日期；不是已验证买卖阈值。

新生成next_session的assessment直接采用该股primary.summary，section.summary按实际scenario分组点名，避免全部股票同一句模板。当前有效采样的真实读数与三时刻只在intraday单列，不改变日线主判断，也不把未核当日公司行动的旧复权参照与分钟原价硬比较；单次报价不能证明持续承接或修复成功。五类主要判断均不改变参与资格、选股、策略、跟踪、回测或采样调度。

当今日新建研究身份尚无当日事实投影，但已发布旧行情可核验时，唯一worker可生成顶层 `research_background:{version,date,basis_date,candidates,market,briefing,source,source_fingerprint,content_sha256,...}`。它只存业务SQLite的 `core-observation-background-v1` 运行投影，最大4MiB、全部已知非归档候选及最多3只归档风险（全档案上限200）；不写daily/session/discovery CAS、不回填依据日已知池，也不作为历史计划。候选 `background_only=true`、`quote.date=basis_date`、`facts.basis_date=basis_date`；严格来源分析放 `basis_analysis`，`analysis.stage` 仍为当前unknown。当前 `no_snapshot/candidates=[]` 不变，`observation_summary` 可携带这些明确标日期的背景候选；三时段总结使用其可核价位和结构说明后续条件，`current_evidence=false`，盘中报价仍须独立的当前有效采样。

背景投影的读取和版本摘要只查SQLite；仅 `date==today` 且head、basis、今日池修订、业务来源指纹和内容SHA匹配时可见；依据日题材override摘要同时进入读取guard与今日版本小向量，归类修改立即使旧背景失效。worker计算在事务外，保存短事务内复核日期、来源、池和原子guard。切历史、新日期、换代际或修订池后旧投影不可借用，等待唯一worker重建；读取不准备背景、不联网、不创建任务。

日线 `source.next_session_calendar_version=core-next-session-calendar-v1`，可选 `next_session_calendar_receipt` 冻结收盘观察日当天已核的正式日历摘要（date/state/source_id/source_sha256/days）。价格日历截至收盘时，该证据仅补充严格下一交易日计划目标，不扩展价格、指标或历史信号日期。receipt进入来源指纹、缓存版本及最终原子核验；准备期间变化则不发布混合结果。跨日重建仅可复用该日已冻结且通过CAS核验的同源证据，不能读取后来运行日的新receipt补写过去；旧历史投影没有当时日历时继续保留未知。休市回执或未覆盖下一日的来源不能授予收盘计划目标。

正常日线与session由唯一worker计算并冻结总结；旧projection缺字段时，只使用其已留存projection作纯函数兼容解释，不重写旧快照或读取未来行情。旧总结已有正文时，只追加缺失的primary_judgment及共同gaps，保留原assessment、watch_next、section.summary和历史原观点；解释的对象及依据日不匹配时保留待核验，不借其他日期或对象的价位。HTTP读取不写库、建任务或打开行情库。

`no_snapshot`仍无今日行情与正式计划，但总结会使用所选日已知池、已留存旧依据与发现投影，列出现在先核验哪些对象、来源为何、哪些修复/下跌/止跌证据缺失。旧依据明确标日期，不能据旧涨幅声称今日偏强或继续下跌；缺价不生成数值关键位，下一交易日未核验不猜日期。方向只对比有据研究分组，不把名称相似、单股涨跌或小样本当完整题材和资金带动。另以retained_risks单列最多3只已降级/归档的风险复核项，保留具体风险、原失败参照及下一核验；不占5只重点、不进入分钟名单、不恢复旧档案。

## 唯一worker空闲维护

`core_observation_runtime.idle_maintenance()` 在已授权调度及claim后、队列仍空的唯一worker空闲分支运行。每60秒廉价核查head、池/event修订、发布回执、分类、停牌源stat及缓存指纹；未变不重建全市场发现。有queued/running任务或业务锁立即退出，guard在每步及最终SQLite提交内复核，完成时再查新维护，不能吞掉并发变更。先冻结事实，再以短事务同步自动账本；最多两轮本地重建，guard只接受本事务精确before/after修订向量，不把并发人工改动当作自身写入。

09:25—15:05保护期不冷扫描全情绪、完整排名或长历史指标。发现复用同一行情代际且来源、算法、归类匹配并已核验CAS的物化背景，未预热时保留pending/unknown。候选评估版本为 `core-candidate-evaluation-v3`，保护期内优先读5只重点采样对象，并每25只一批读取整个候选池（最多200只）的最近65个市场交易日及公司行动证据。日期、来源、正成交量及可比性条件仍须核验。长历史指标仅复用匹配缓存，未预热保留null。非保护时段每5只一批完整评估。旧版可替换运行投影由worker按评估版本重新准备，历史留存仍按原证据读取。来源核验沿用不可变SHA闭包检查，分钟试采仍最多5只。

完整发现及长历史预热放非保护空闲；同head无新维护时只准备一次。试采启用时，本地准备还让开每分钟00—19秒接收窗和50秒后的下一分钟边界。此让位是调度余量，不是硬实时抢占或时效承诺。`preparation` 是只读运维投影，和sampling、close_result分开。

## 盘中自动跟随与60秒采样验证

配置键仍为 `core-observation-sampling-v1`。新建默认关闭、`mode=validation_only`、`selection_mode=automatic_focus`、revision=0、interval_seconds=60、instrument_ids=[]。新PUT完整接收 `{expected_revision,enabled,mode,selection_mode,instrument_ids}`；自动模式不提交逐股名单，固定模式最多5只。旧无selection_mode的已存配置和旧冻结任务保持原固定名单语义，不因升级扩大授权；需用户明确切换才跟随重点。

常规界面只提供「盘中自动观察」总开关和只读有效名单；持续池自动入选/降级/退出与盘后总结不依赖该开关。开启自动模式后，由唯一worker按当日已知主板system_observation_priority=focus、未负反馈/退潮/归档的对象（含系统独立核验后的手工候选）冻结每一槽名单和修订，最多5只。已移出重点的对象不进入新批次，新增重点可进入下一槽；旧批次名单永不改写。空池等待，不要求补选或借历史/创业板名单填数。GET设置追加selection_mode、effective_instrument_ids、selection_members、selection_date、selection_state与selection_reason，仅读SQLite、不发任务或取行情。

启用仍核验正式行情、来源配置和唯一worker可用性；保存只登记配置意图，不立即采样。自动模式的持续授权允许唯一worker在当日08:30—15:00空闲时准备一次有界日历任务，复用已有已核回执；失败、超时或显式取消/暂停不重复创建，同日不靠轮询重试。固定旧模式保留原显式日历入口。已核交易日与严格前日head是实际采样前提，缺失则等待并给原因，不能按星期认定交易日。恢复关闭全部模式，旧任务不继续。

试采时隙为09:30—11:29及13:00—14:59，共240档，每60秒。只在当前分钟00—14秒登记，接收限计划时刻起20秒内；不补历史、不抢占正在运行任务，不因失败/暂停/取消复制批次。每档最多一个小批、一次股票快照请求，独立batch/sample表，三时刻 `source_time_ms/received_at_ms/quote_time_ms` 分开；单股时刻缺失保持unknown。相邻批次不同时间戳只验证采样质量，不证明连续交易或买卖触发；重复、乱序、迟到及无效报价不累计保持。

一分钟采样质量核验使用固定时钟下界：来源批次及已有逐股时刻可早于计划分钟边界最多5秒，但不得早于本日09:30或13:00对应会话起点；不借用竞价或午间报价。接收仍必须在原20秒窗口，来源仍须早于截止且不能晚于接收5秒；逐股时刻、回放防重及单调高水位保留原门禁。11:29与13:00不累计连续批次。容差应用于新采样核验，已留存的 `state.valid/reason/continuity`、历史批次终态和提醒证据不重算或改写，不补采。

主视图 `sampling.execution` 是所选日只读执行摘要：最多读取240个批次小字段及1200条样本时钟/原核验状态，不解析 `capture_json`、不扫描全历史、不打开行情库或联网。字段为：

| 字段 | 含义 |
| --- | --- |
| `date`、`batch_count` | 所选日、已有批次总数 |
| `succeeded_batch_count/partial_batch_count/failed_batch_count/skipped_batch_count/pending_batch_count` | 原台账各终态及queued/running总数；完成请求不等于报价通过核验 |
| `sample_count/valid_sample_count` | 已保存单股样本总数、原 `state.valid=true` 数；不按新规则重评历史 |
| `elapsed_slot_count/missing_slot_count` | 仅当前日、开关开启且已核日历为交易日时，计算本次配置更新时间之后已过20秒接收截止的标准分钟档数、其中未登记批次的档数，最多240；已核休市为0。日历未知、关闭开关、历史授权不明或未来日为null；不按星期推算，不把本次开启前的全天分钟算漏采 |
| `scope/reason` | 档数统计范围及中文说明；scope为 `authorized_current_day/calendar_unknown/closed_day/disabled/historical_authorization_unknown/future_day`。原始批次/样本计数始终按所选日保留，档数统计不能解释为采集失败或补跑要求 |
| `last_received_at_ms/last_source_time_ms` | 该日实际保存样本的最近接收/来源批次时间，毫秒；无样本为null，不能据此称当前报价有效 |
| `last_reason` | 最新批次原单股核验原因，缺失时使用原批次原因，否则null |

`sampling.last_batch` 追加原冻结 `requested_count` 与该批原有效样本 `valid_count`；既有 `slot_key/status/completed_at_ms/reason` 保留。`sampling.samples` 仍只列最新批次，`quote.latest_price/change_pct` 可作为明确标时刻、原核验结果的留存读数展示；无效或过期读数不覆盖候选日线 `quote.close`，不冒充当前价、修复或参与信号。最新名单与旧批次名单可能不同，未覆盖对象单独说明。

当前 `minute_signals_verified=false`、`signal_status='not_evaluated'`，`soft_confirmation_enabled=false`。原分钟质量层继续验证时效与批次连续性。独立的5分钟观察状态见下节。应实测schedule/provider/source-age/persistence耗时、漏档与限流，不把CPU样例当生产验收。

`POST /sampling/prepare` 保留高级兼容入口，只登记当前日历任务，开关可保持关闭。自动模式由原总开关授权唯一worker登记当日任务，不要求每天手动点击。任务冻结head、配置revision、来源授权及最长30秒接受期限；同日已核回执可复用，否则仅一次真实日历请求，各httpx阶段超时不超过5秒，不宣称硬总墙钟中断。请求前持久化尝试授权，崩溃不增加重试许可；失败不重复联网、不把休市当交易日。日历任务不采股票，分钟快路径只读其own或既有正式回执。通用任务创建不能绕过两类operation授权；pause/retry/resume拒绝，cancel和过期批次终止，已提交样本只补任务收尾不重采。

## 恢复与边界

049独立保存candidate、event、daily snapshot、session plan、discovery、sample batch及sample共7表。标准备份/恢复核验三类CAS文件与SQL投影、SHA/字节和research pins；本模块不增加凭据拷贝，沿用原标准恢复与外置密钥边界。恢复保留观察证据，强制关闭分钟配置、推进配置revision、停止旧分钟/日历任务，旧分钟不续跑或重采；新授权必须由用户重新明确开启。

HTTP读取、刷新、展开、检查revision均不取行情或标记成交。没有真实来源、正式日历、完整统计窗口、指定日成员、竞价/分钟、监管原文、筹码或持仓成交证据时对应字段保持unknown/未核验；不从当前题材回填历史、不由名称相似建立同题材、不把成交额当资金净流入、不将试采质量升级为盈利或可执行证明。

启用采样且查看今日时，版本摘要覆盖最近收口的5分钟窗口、实际批次及样本、快照和机会事件序号。同一窗口内无新增记录或其他语义变化时，整分钟跨越保持相同版本。


## 核心观察主动提醒（schema50）

`core_observation_alert_event` 是独立不可变追加台账，递增 `sequence`、唯一 `event_id/dedupe_key`；正文、原始证据、观察时间与记录时间不因后续行情改变。`core_observation_alert_read` 单独保存显式已读，`core_observation_alert_state` 仅为唯一worker的可替换状态。提醒不是交易指令，不改变候选参与资格或 `minute_signals_verified=false`。

## 5分钟日线关键位观察（`core-observation-5m-v1`）

`GET /core-observation` 顶层 `intraday_5m` 返回 `version,date,basis_date,session_plan_id,latest_window_end,replay,items`。每项含 `candidate_id,instrument_id,name,primary_judgment,mode,key_level,defense_level,prior_high,latest_sample,distance_pct,window_end,window_state,close_5m,state,reason,confirmation,action_verification`。实时看板最多5只当日采样对象，采样关闭或名单为空时取最多5只主板重点。收盘已发布、当日15:05后或查看历史日时，使用该日最后一个通过冻结参数核验的成功/部分成功批次名单，并匹配采样时已发布且行情代际相同的当日计划。历史回放不套用现行配置。此时 `replay=true`，每股取该日截至该股最后一个有有效留存样本的已收口窗口，仍保留中间缺档。看板的 `latest_window_end` 取各股最大值。价位为元，`distance_pct` 是百分数。参照包含 `price,source,reference_date`。该投影只读当日 SQLite 计划与样本。

- 48个窗口结束于09:35至11:30和13:05至15:00，每5分钟一个。窗口按结束时刻或最后一分钟批次采样成功/部分成功时收口。取窗口内最后一条有效原价；无样本的收口窗为 `unknown`，`close_5m=null`，中断连续确认。午休前后分开计连续窗口。
- 日线锚来自严格前一交易日的 `session_plan`。冻结依据日至观察日区间的公司行动检查，复用该代际本地行动表，并将分钟样本的扶摇原价前收与冻结收盘在0.005元内对账。行动资料未知、区间出现行动或原价前收不一致时显示「除权或公司行动待核验」。显式有检查的计划须核验日期、行动覆盖与行动列表。`action_verification=company_action_coverage` 表示检查及报价前收核验通过。旧计划缺少该字段时，仅在原价前收与冻结收盘对账通过后评估，标记 `previous_close_agreement`；不匹配或缺有效前收时保持待核验。计划候选和摘要均未保存对应主判断时，使用该候选留存的同日证据重新派生。
- `breakout` 取依据日收盘尚未站过且最近的修复、原失败修复或突破参照。依据日收盘或此前收口读数不高于参照后，连续两个收口价严格高于参照加0.005元即确认。日线主判断已有保持参照时走 `holding`，可按同样方法突破依据日前高，或先触及保持位乘1.005及以下，再由连续两个收口价严格站回保持位加0.005元。平开持续高于保持位而无上述动作时等待。
- 防守位依次取主判断失效价、5日结构低点或依据日低点。最近收口价严格小于防守位减0.005元时为 `invalidated_today`。可比且有效但尚未确认时为 `waiting`，已确认时为 `triggered`，关闭采样、未收口、缺样本或缺可比依据时为 `unverified`，保留单行原因。
- 唯一worker在任务登记前和dispatch收尾按同一投影计算。核对计划发布时间、正式前日代际、采样成员修订、配置、日历、来源授权和任务参数SHA。最新窗口确认时写 `core_5m_trigger`（`watch`），按日期、股票、来源和类型幂等，同股同日最多1条。证据保留两个窗口的收口价和样本标识、三个时刻、参照来源，回踩分支保留触及样本。任一确认样本缺逐股时刻，合并标记 `batch_time_only`；两条均有逐股时刻才标记 `security_time`。今日走弱只更新看板状态。

## 核心观察主动提醒（续）

提醒记录、更正与采样依据中的 `*_ms` 是 Unix 毫秒时间戳。列表、悬停提示、原记录和采样详情统一按 `Asia/Shanghai` 显示，缺少证券时间时不得用批次时间代替。HTML `datetime` 保留同一时刻的 UTC 表示。

唯一worker以正式 `daily_close` 投影评估 `core_joined/core_downgraded/core_exited`。旧分钟价格线索、开关、缺档恢复和名单更正保留在历史台账。新开关及采样健康变化通过 `health` 展示。首次启动或恢复建立工作基线，避免重放基线前的观察；普通重启复用去重键。

| 方法/路径 | 作用 |
| --- | --- |
| `GET /alerts?date=&limit=100&event_id=&instrument_id=` | 只读指定日提醒，limit为1—200；默认上海今日 |
| `GET /alerts/summary` | 仅计今日机会，返回该范围总数、未读数和最新5条。机会为 `watch` 的 `core_5m_trigger` 或正向竞价 `above_reference/positive_open`。无worker提醒流时返回空摘要 |
| `POST /alerts/read` | 显式 `{event_ids:[...]}`，1—100个身份；幂等返回updated/already_read/missing，不修改原事件 |

读取历史提醒时，`GET /alerts` 可按可选 `event_id` 与 `instrument_id` 缩小同日范围；两个条件同时给出时取交集。分页截取前先按条件过滤，条数与未读数也采用相同范围。GET 保留更正指向，读状态由显式回执写入。

工作台日期选择器标明核心观察自己的日期作用域。按日列表提供各条提醒的短摘要。按原观察日、事件及证券定位到单条原提醒时，默认展示记录时间、状态、当时可知的事实及下一观察条件。「详情与依据」展开原文及留存的出处、参照和采样字段。批次读数中未核验的逐股报价时刻保持未知。

list与summary包含 `date/today/server_now_ms/stream_id/latest_sequence/total/unread_count/items/health`。item含event_id、sequence、trade_date、可空instrument_id、name、type、severity(info/watch/risk/data)、title、detail、watch_next、evidence、evidence_strength、source_key、dedupe_key、observed_at_ms、created_at_ms、read_at_ms、unread。历史查询返回实际查询日，不伪装今日通知；打开列表不自动已读。

`health:{state,label,attention,worker_alive,enabled}` 为纯SQLite当前状态，不写成历史事件、不计未读。正式交易窗口内worker心跳过期可立即显示中断状态；当前来源开关/凭据引用、严格前一交易日、日历和名单未就绪分别等待。非采样时段保持待命，未知日历不猜测交易日。只解最多两档当前参数并与实际成员修订比较，不能用同数量旧名单冒称新范围正常。

恢复保留事件与显式已读，清空worker可替换状态并撤销自动采样授权；下一worker建立新stream与baseline，不重放旧通知。核心竞价与五分钟价格观察在本页留存原依据和独立已读状态。顶栏 [统一铃铛](workspace-api.md#行情提醒铃铛与盘后日报) 展示证据齐备的十分钟盘中确认，并独立保留核心采样健康状态。


## 候选评估、归属与竞价衔接（schema51）

- 候选投影增加`system_observation_priority`、`attention_assessment`和`attention_order`。assessment区分focus/candidate/risk/insufficient，保留依据日、理由、缺数时保留旧判断的说明；manual原研究字段不被系统改写，手工focus标签不授予系统重点。attention_order按有据修复、加速、结构保持、缺数保留、候补排列，同类代码稳定破同，不是强度评分或市场核心认证。
- `attention_selection`显示首页/分钟各5的独立限制及全池状态数量。`sampling.selection_exclusions`给每只未采样原因；分钟满额不产生重点退出提醒，逻辑重点变更独立留存。旧fixed授权不扩大。
- 唯一worker在保护时段按上文有界读取全池近期行情，非保护时段准备长历史指标。已核背景可复用。API只读已发布投影，取行情和推进评估由worker负责。
- `candidate.classification`含行业/概念来源代码、归属依据日、来源快照日、成员观测日与覆盖状态。只用指定日留存目录，不用较新快照回填；归属缺档只让归属unknown，不清空已核报价。概要可隐藏交易资格标签，完整items仍可展开。
- 卡片价格与涨幅使用同一quote/basis；不能解析研究理由里的数字充作报价。`close_summary`按日线阶段、板况原件和量能分别说明，不由收涨停推定大烂板、秒板或盘中承接。市场情绪与个股阶段独立。
- 完整价位证伪集中存analysis.falsification（背景为basis_analysis）；plan通过falsification_reference引用，不重复大段证据。plan.peers只列4个固定对照，peer_count/peers_truncated说明范围，完整组仍在directions及peer_group可查。
- `auction`与独立`GET /auction`返回所选日plans/results及真实已生成的next_plans。`GET/PUT /auction/settings`使用独立配置和expected_revision/expected_auction_revision，默认关闭，最多跟随5只。启用自动盘中观察时，用户可明确勾选并保存核心竞价联动，页面按独立修订提交竞价授权，单项失败显示保存结果。该授权不改原全局竞价开关。触发、确认、失效按有来源的price/percent/volume/direction/minute_hold/data_availability分类条件成对展示，终态对照保留met/not_met/unknown与原依据。
- 具体竞价冻结、同股同形态真实历史Q25–Q75研究范围、无样本时结构门槛及结果提醒遵循[竞价契约](auction-snapshots.md)。历史不足不写固定+3/+6%预测；9:30开盘价不作为9:25终态，缺终态只提醒资料状态。标准恢复将核心竞价enabled置false并递增授权修订，原不可变预案和结果保留。


### 名单重建与提醒更正

提醒内部membership保存系统assessment状态。缺数insufficient且有既有资格时，保留此前的通知资格，不把投影准备中、算法升级或跨日缺档写成行情降级；新手工候选缺证据不纳入重点。只有新结构证据或明确退出才生成相应变化。

历史已存在的 `membership_reconciled` 继续通过 `evidence.supersedes_event_ids` 附加 `superseded_by`，按旧日读取更正内容、时间和原已读状态。

五分钟原档的 `observation.level_references[]` 描述采样时已经知道的价位。自动位使用本档登记前已经完成、原授权池包含该股的最近十分钟监控批次，在相同未复权代际、前收、配置和原件下重算对账；`batch_id/monitor_slot/available_at_ms` 标明出处。只有连续、同口径、参考区未变的两档报价才描述越过上沿、跌破下沿、受压回落或从支撑区回升；两次折返且连续四档始终在已验证支撑与压力之间才描述该区间的震荡。档间没有逐笔路径。某侧缺自动位时仅在来源与前收可比时显示已发布的昨高或昨低（`basis=previous_session`），不能升级为自动支撑/压力。缺报价、不可比、日内停采或者较晚才授权的监控，不用后面的结果回填。每档、最近档和重点档共用该档原有的 `label/detail`。

## 原档接收统计

手动核心观察会话的 `delivery` 在压缩明细前按原始全池统计。排除未来、未授权、空池、待热点、日历待核、休市和仍在 20 秒有效窗内的未完成档。`due` 为分母，有至少一只有效报价才计接收，用本地有效回执的最晚时刻减计划时刻，0 至 5000 毫秒含边界计 `within_5s`，更迟但仍在有效窗内计 `late`，无可信接收时刻计 `no_receipt_time`。来源时间另列。其余分为 `unregistered`、`blocked`、`pending`、`invalid`。另列累计有效与应采股次，不把单只有效当作全池齐全。连续缺口在午休、停用等非应采区间断开，两档起提示。请求失败仅留固定类别，禁止写入异常正文。

每个证券沿相同交易日、同一冻结采样版本向前找上一条真实记录，包括无效档和断开后的最近记录，保留原先的水位与防倒序判定。不可用其他证券、日期、频率或后来的报价补缺。
