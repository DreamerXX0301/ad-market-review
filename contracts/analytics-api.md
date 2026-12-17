# Analytics API v1

炸板结构、题材分布和昨日炸板反馈的追加只读字段见[炸板研究契约](broken-board-analysis.md)。

根路径 `/api/v1`。成功直接返回业务对象；列表通常为 `{items,total}`，错误为 HTTP 4xx/5xx 与 `{detail}`。数值未知为 null，条件为 true/false/null；百分比 `3.2` 表示 `3.2%`。所有 GET 只读本地已发布数据，不触发来源取数。工作区写接口见 [Workspace API](workspace-api.md)。

## 日期、身份与覆盖

`GET /data/status` 的 `summary` 与 `/bootstrap` 的 `data_summary` 保留 `storage_bytes`，含义为本实例 `published` 中已计量普通文件的逻辑字节，新增 `storage_accounting` 明细。`scope=active_published_root`；`logical_bytes/allocated_bytes/file_count/complete` 与六个 `categories`（`current_market/old_market/shared_market/supplement/backtests/metadata_other`）使用同一遍只读文件遍历，分类逻辑字节与文件数严格加总，`storage_bytes=logical_bytes`。当前行情按本实例SQLite主行情head识别，其他已有行情代际单列，旧代际不表示可删除。`shared_market` 单独计量 `market-objects` 的跨版本共享对象，一个对象只按文件计量一次；代际自身的清单与独有文件仍计入 current/old。前端兼容旧API的五类构成，但不能遗漏共享对象后声称总量完整。统计排除staging、符号链接及特殊文件；扫描失败时 `complete=false`，数值只是已计量小计。`allocated_bytes` 为可取得的每文件 `st_blocks*512` 之和，未知为null，不去重硬链接或共享块，不等于独占占用或可释放空间。界面默认十进制GB，详情列GiB与字节；业务库、raw、work、其他运行版本及备份不在此统计内。页面读取不递归统计其他实例或备份，不进行内容SHA重算或清理。

- `date`/`as_of` 必须属于已发布范围内的完成市场交易日；未来、无效格式或越界日期拒绝。盘面日期不会修改业务时钟。
- 股票/指数使用完整证券 ID，例如 `000001.SH` 与 `000001.SZ`；板块使用已核验目录的完整来源 `topic_code`。
- `data_coverage` 含 `label/start/end/basis/notice/selected_date_available/partial/available_dates`。basis 是可读口径；日期列表仅表示明确留存日，不保证中间连续完整。
- 主行情、来源涨跌停池、资金、异常名单和成员快照分别披露范围。缺来源不填零，不以抓取时间冒充数据日。

`GET /data/status` 的每个 `datasets[]` 新增 `coverage_progress`：`label/observed_count/expected_count/percent/unit/dimension/basis/state/reason`。`row_count` 仍表示已留存物理记录，与完整度分子分开；只有同一口径分母明确、分子不超过分母且分母大于零时 percent 才是 0–100，其他为 null。

新建在线补充、首次及增量同步的公开资金请求冻结 `fund_request_budget_version=public-fund-budget-v1`，随已授权题材/板块后续链原样传递。缺少该字段的旧任务及其重试保持旧两轮预算；不改写旧参数、任务哈希或暂停/取消状态。新预算最多3在途、两轮共享200逻辑请求/600传输尝试/60秒异步截止目标；同类connection/schema/5xx/限流/拒绝连续5次停止本轮后续请求。第二轮只请求暂时失败的明确代码；首轮目录暂时失败时，恢复目录后允许首次请求，永久数据缺口不重拉。首个已确认目录冻结代码/名称/分类指纹，二轮目录变化保留首轮分母、记录和缺口并标partial，不能因目录缩小而完整。覆盖保留 `logical_request_count/actual_transport_attempt_count/peak_inflight_requests/source_circuit_open/source_failure_kind/stop_reason/local_cache_validation_seconds` 等计数。逻辑请求按首次实际发起HTTP计，传输尝试按应用HTTP调用计，不代表DNS/TCP包数；未发起的代码单列，未请求不作零或完整。异步等待、响应体、退避及在途取消受共享截止约束，暂停会等待请求取消收尾；同步本地IO和平台DNS收尾可能超时，因此 `whole_phase_hard_deadline_guaranteed=false`，不承诺整个补充任务60秒结束。未知版本拒绝，不降级或自动取数。

`coverage_progress.coverage_status/coverage_label` 区分 `covered`（当前范围已覆盖）、`partial`（当前范围有缺口）、`unknown`（覆盖待核验）、`on_demand`（按需计算）；`scope_complete` 对前两者为 true/false，其余为 null。判断完整使用原始整数分子与分母相等，不能由显示百分比四舍五入推定。上述状态和标签同时复制在 dataset 顶层，供覆盖卡展示。

`status` 兼容保留不可变快照原始发布质量，同时通过 `snapshot_quality/snapshot_quality_label/snapshot_quality_note` 明确其来源和范围。某一当前维度100%可以与发布时整体 `partial` 并存：例如当前目录成员组完整不证明历史每日成员归属完整。不得因此修改快照质量或任务状态，也不能把按需指标计算当作下载未完成；任务终态单独读取任务接口。

日历比例限冻结窗口已核验来源交易日（早期来源推导不冒充完整官方历史日历）；证券名录比例为本次名录中的上市日期字段完整度；题材比例为同代际目录中来源明确完整的成员组；盘面比例限当日涨停、跌停、炸板三来源池，不包含异动及历史事件全集。逐股日行情缺上市/退市日期或应有总量、公司行动缺来源总事件数时保持未知；按需计算的日/周/月技术指标不将输入行情条数冒充已可用指标数。统计只读快照元信息、目录和来源回执，不扫描全历史行情、不取数。

`GET /data/status.coverage_check` 只读当前代际的小型本地核验报告摘要。股票上市日期分母剔除指数。显式核验后，日行情可返回“已知上市范围报价出现率”：分子为有效期内已留存市场日的唯一有效报价，分母为已知上市/退市区间与已留存日历形成的证券交易日机会；未知身份不进入分母。无报价机会可能是真实停牌、来源缺报或身份变化，出现率不能等同全市场数据完整率，也不能为了100%补造价格。

`GET /data/coverage/check` 读取计划与完整核验报告（逐股无报价日列表最多20,000个日期，截断明确标注）；GET不建任务、不写表、不扫描全量日K。`POST /data/coverage/check {plan_id?,request_key?}` 创建唯一worker执行的 `source_check/operation=local_coverage_check`，校验当前文件SHA/结构、有效期报价日期和公司行动已提供字段，不访问凭据或联网，不修改任何发布快照的内容/quality。报告绑定行情代际、发布heads、文件stat和来源SHA；输入变化后不复用。 公司行动报告分别提供 `window_rows/window_ready/window_schema_verified/window_invalid_rows` 与 `file_rows/file_ready/file_invalid_rows`；`ready/invalid_rows`兼容全文件状态。特殊负送转不擅改原值，保留 `file_special_rows/window_special_rows/outside_window_special_rows`，`special_items/invalid_items`合计最多20条含股票、日期、范围与原因；窗口外特殊行动不描述为当前窗口损坏。公司行动的本地字段核验与来源全市场应有总量分别披露，缺外部总量始终不计算虚构完整率。

核验报告的 `market_pools` 与 `repair_plan` 按近一年逐日记录两种互斥批次。每条含 `date/pool_kind`，涨停和跌停分别计数。已留存且核验不完整的批次列入 `unverified_batches`，无可用留档的列入 `missing_batches`。两者都复用已校验的逐日索引。索引校验失败时返回 `evidence_error`，两个列表均为 null。此时通过 `coverage_plan_id` 请求修补会在读取凭据和建任务前返回 409。旧报告缺少的字段保留未知。`market_pools.start/end` 为核对窗口，日历不足时 start 为 null，仅能列出已知交易日的批次，不能声明窗口完整。

`repair_plan` 指向已有的 `/sync/market-supplement`。新计划复用已核验的完整批次，联网请求近一年缺失或不完整的来源池和目标日封板明细。新建任务按当前政策核对目标日龙虎榜，不回补历史龙虎榜、板块 K 线或行业净流入。手动提交携带 `coverage_plan_id` 和计划中的 `year_history/sector_history/recent_days`，创建与执行前检查冻结代际，过期或改变范围拒绝。旧冻结任务维持原范围。日 K 无报价与上市日期缺失须独立核验。

`GET /data/status` 与 `GET /sources` 的 `public_supplement` 共用当日留档。封板、板块指数与净流入的行数在没有对应记录时为 null，实际留存的空列表才计 0。`annual_*` 和 `annual_down_*` 对应年内涨停和跌停，`start_known` 后缀表示年初日历是否可核。近一年从上年同日的次日（闰年 2 月 29 日按上年 2 月 28 日算）至目标日，`rolling_year` 含 `start/end/up/down`，日历不覆盖整个窗口时为 null。两类窗口均按市场交易日计算。已核完整为 `covered_days`，已取得但未验完整为 `observed_days - covered_days`，未取得为 `expected_days - observed_days`。三者之和为该窗口的应核交易日数。缺失字段不得按 0 计算，数量相互矛盾时不展示完整率，年初日历不足时可以展示已核数但分母未知。两个窗口重叠，不合并计数。

日K与分析行情共用同一 `report.daily.gap_diagnosis`，不创建两份缺口任务。它按连续市场交易日归并 `stocks[].episodes[]`，每段有固定 `gap_id`、起止日/天数、前后实际报价日、形态、`reason/impact/next_action` 和本地原始包对照；孤立、连续及至少5个市场日的较长连续形态均不证明停牌。摘要统计完整范围；明细最多20,000个日期、10,000段，`details_complete=false`明确截断。`GET /data/status`只带统计；完整核验GET才带股票及区间，读取不扫描Parquet或取数。

显式来源核验保存的回执仅在 `snapshot_id/source_signature/diagnosis_id` 全部匹配时，以派生视图附到区间 `source_verification`，携带来源、时间、结果、返回/未返回/差异日期和回执ID/SHA；原本地报告不改写。`source_no_quote`只说明该来源本次无报价，`confirmed_suspension`仍为null；旧回执标 `source_verification_stale`，不冒充当前结论。

上市名录独立披露 `catalog_count/listed_count/pending_listing_count/unknown_count`。已上市日期覆盖分母为已上市与身份未知之和；有可溯源证据且当前代际无真实成交报价的待上市证券剔除，未知仍占分母。逐股报价日聚合一次后复用上市分类；人工状态revision进入核验计划签名，改动即作废旧报告与来源对照，不在GET补查行情。

## 入口与检索

| 接口 | 返回与边界 |
| --- | --- |
| `GET /bootstrap` | 应用、当前业务日和已发布数据元信息 |
| `GET /overview?date=` 或 `/market/overview?date=` | 四指数、广度、总成交额、成交额排行、封板观察、连板反馈概览等 |
| `GET /market/indices?date=` | 指数页轻量读取，只含 `date/snapshot_id/indices/data_coverage/quality`；四指数报价与总览一致，不构建全市场股票面板、30日榜或年内涨停证明，不展开盘面补充历史 |
| `GET /instruments?query=&limit=&fuzzy=false` | 股票/指数专用检索。默认沿用原包含匹配。选择器传 `fuzzy=true`，在股票、指数范围复用名称、代码、全拼、首字母与轻度错字匹配，limit 为 1–100 |
| `GET /search?query=&limit=&stocks_only=false` | 股票、指数、行业、概念统一检索；空白返回空，limit 为 1–100。`stocks_only=true` 在排序截取前仅保留股票，复用相同名称、代码、拼音、首字母及容错匹配；默认行为不变 |
| `GET /instruments/{id}?as_of=` | 标的身份、所选日行情、可用题材/风险标签及缺口 |

页面壳使用 `GET /bootstrap?scope=navigation`，读取相同的业务日、行情代际、日历、指数、来源和行数等导航元信息，但不调用全库文件空间遍历；`data_summary.storage_bytes/storage_accounting` 为null，不能当作零占用。默认 `scope=full` 及 `GET /data/status` 继续执行原精确空间统计，响应兼容旧接口。`scope` 仅接受`full/navigation`。日期、初始化与增量锁门禁不因轻量读取放宽。

0.1.9的读取实现中，`GET /sources` 按当前凭据修订选取每项能力的最新本地核验记录，只解码被选中的证据；配置、修订和活动来源在同一SQLite读取快照中获取，凭据是否存在仍当次检查，不解密或返回Key，不缓存账号权限结论。`public_supplement` 保持原字段、日期与未知语义：只物化状态展示需要的当日池和资金字段及板块来源记录，但仍逐项验证完整补充索引的所有留存对象和嵌套引用。历史对象损坏仍使该状态未知，不能用裁剪读取掩盖来源缺口。`/bootstrap` 的来源列表不重复构建未使用的补充状态；容量统计继续遵循上述精确遍历口径。

**行情费用与账号验证**（本地管理，路径前缀 `/api/v1`）

- `GET /sources` 返回 `paid_collection_supported=false`。注册免费、免 Key 免费沿用原有范围。仅已适配固定小样且费用取决于账号的来源返回 `items[].probe_authorization={authorized,revision}`，其余为 `null`。修订号仅用于并发校验，不含密钥或密文引用。旧安装默认未授权，原有 `active/enabled/configured`、`billing_mode` 和逐项回执各自独立。
- `POST /sources/{source_id}/probe-authorization` 只接受 `{"authorized":true,"expected_revision":0}` 形式的严格布尔值与非负整数，传 `false` 撤销。返回更新后的 `{authorized,revision}`。开启需来源已启用且已保存凭据。未注册来源返回 404，不支持此授权或参数无效返回 422，修订冲突返回 409。仅写本机 `platform_setting`，不改变当前来源、已冻结任务、历史证据或 AI 授权，不调用供应商。
- `POST /sources/{source_id}/verify` 免费来源仍可空提交。账号来源须单独提交 `{"expected_revision":1}`，未授权返回 403，过期返回 409。每次点击仅允许服务端定义的个股、指数日 K 小样各一次，不能指定路径、增大范围或自动重发。等待后每次发送和证据写入均检查授权、凭据修订和增量锁。已发出的请求可能计费。保留此前已写入的回执，未适配的能力不能凭历史记录解锁。
- 停用、更换 Key 或撤销使旧授权失效。标准恢复工具只在副本重置此授权并推进修订，存在相关设置时报告 `market_probe_authorizations_reset` 条数。修订号须为非负安全整数，非法请求值或未定义字段返回 422。只有从未写入授权记录时才返回修订 0。
- 最大安全整数 `9007199254740991`（记作 M）保留给永久关闭状态。仅在当前修订小于 M−1 时才可开启。M−1 的有效授权仍可撤销至 M，已关闭时不再允许开启。旧记录到顶、越界或格式异常一律按关闭且修订为 M 读取。终止状态拒绝开启或携修订号验证（409），以 M 撤销仍返回关闭且修订为 M。更换 Key、停用、重复撤销和标准恢复都不回绕。旧备份中超出 M 的正整数在副本中收敛到 M，非法类型、非正修订或损坏的授权结构使恢复失败。免费来源不受影响。
- `/configure` 接受 `api_key/enabled/active` 和兼容旧版的文本 `tier`，标签无授权效力。账号验证不能用于采集、同步、重试或恢复。新建 `/sync/tasks` 只接收 `mode/window/request_key`。该接口及 `/sync/topics`、`/sync/market-supplement` 均拒绝指定来源或费用开关。当前没有付费行情采集适配器，不接受切换到付费采集。公开站点在路由分发前禁止访问 `/sources` 及其子路径。

统一检索支持名称/代码、全拼、拼音首字母及有界轻度错字建议。去空格后 query 最多 100 字，原始最多 512 字；按准确、前缀、包含、拼音/首字母、同音、近似名称排序，同层按类型平衡截取。名称和代码支持Unicode NFKC归一化；拼音不区分大小写，可含空格/分词连接符。拼音/首字母至少2字母；中文同音/错字至少3汉字，拼音错字至少5字母；近似仅允许一处插入、删除、替换或相邻交换，不模糊猜短首字母，不对数字代码纠错。

返回 `items/total/matched_by_kind/scope/current_catalog/historical_membership`。股票/指数有 `instrument_id/kind/target_type`；板块另有 `topic_code/topic_id/sector_kind`，`target_type=sector`。各行附`match_type/match_label/is_suggestion`，同音或错字结果必须标示“可能想找”，保留原名称、代码、类型，由用户明确选择；不自动修改查询、标的身份或输入框。空白不读目录；搜索不读行情面板、不联网。只缓存至多20000个不可变名称的拼音变换，每次重新取当前证券及已核验板块目录；更名、删除、目录冲突立即影响结果。当前目录只说明身份，不证明历史目录或成员。个股/研究专用`/instruments`入口与类型范围保持原契约。

总览指数的自身涨跌幅与 `amount_change` 分开：金额差按 T 与前一精确市场交易日金额（元）相减；缺前期或非法金额为 null。沪深总成交额不能将四个指数相加得到。

指数轻接口沿用总览的报价、指标预热、金额比较与行情覆盖口径；`date` 校验相同，缺指数数据保持原有未知，不取数或补造。完整总览接口和其他盘面日期作用域不变。

## 盘面页面

`GET /market/{kind}?date=` 支持 `emotion/sectors/ladder/gainers/abnormal/flow` 等页面分支；`limit/query/page/page_size/sort_by/sort_order/top_n` 仅在相应分支生效，以路由校验为准。

| 分支 | 主要口径 |
| --- | --- |
| emotion | 广度历史及 `sentiment` 的市场赚钱效应、昨日涨停样本今日价格反馈；无神秘总分 |
| sectors | 指定日来源指数涨幅/成交额；没有真实指数时可明确回退存档成员等权样本 |
| ladder | 来源连板梯队、首末封/开板等可用字段；反包、失败、20cm 分开，未核验核心不造龙头 |
| gainers | 精确 T/T−30 市场交易日端点、年内涨停证据、技术观察和风险提示 |
| abnormal | 指定日历史仅名单观察日精确匹配；显式latest读取最新已留存名单，两个范围不混用 |
| flow（旧接口兼容） | 历史留存资金只读；页面与趋势撤下，新手动任务不再采集 |

`GET /market/gainers` 的 `query` 支持股票名称、代码、行内行业或题材名称的文字匹配、全拼和首字母。代码仅匹配原值、前缀或子串。没有常规命中时可返回同音或轻微错字候选，并附 `search_match` 供页面标出“可能想找”。查询在原榜单范围内筛选后分页，沿用所选排序和未筛选前1000的分类统计。AI 原查询及精确分类身份不采用此模糊匹配。

三个汉字的查询仅与名称后两个字相同且读音不同时，不返回该名称的错字建议。

涨停梯队对前日已确认的候选额外核验缺席证据。若指定日有效未复权收盘与最高价同时精确匹配已核验相邻前收推得的常规涨停参考价，完整来源池缺席暂记冲突，保留于 `unverified_items`，同时返回 `limit_up_evidence.price_reference` 的前日、前收、档位和参考价。参考价依证券身份、上市期、公司行动和分价取整核验，不能确认当日涨停。节点回放复用此守卫。

涨停梯队和手工归类编辑器的 `search_names`，以及节点回放的 `topic_ladders.search_names`，按已返回的名称附上 `[全拼, 首字母]`。前端在各自交易日和视图的已留存样本中本地匹配，支持中文、拼音、首字母及近似名称。证券代码忽略输入空格与标点后按原值或片段匹配，数字不作纠错。搜索只筛选展示，不修改股票、题材身份或行情统计。

### 节点回放

`GET /market/ladder/nodes?date=YYYY-MM-DD&as_of=YYYY-MM-DD` 仅读当前发布代际及指定日留存来源池。节点日 `date` 为盘面共享观察日，`as_of` 默认为节点日，必须是从节点日至最新已发布日之间的留存市场交易日。响应回显 `date/as_of/latest_date/previous_date/snapshot_id`，`sessions` 为截止日内节点日后的前五个严格市场交易日。请求只读取这批日期及节点日之前两个交易日的相关来源和报价，不自动采集、不写入数据库，不使用当前题材回填历史。当前留存证据回放不代表节点当时已计算发布。

`state=observed|partial|unknown` 与 `reason` 描述可核验范围。`groups` 为空或包含唯一的 `regime=main_10`，即普通主板（10%）。样本需满足已核验收盘事件、源板高、相邻未复权价格、常规限价、有效身份及适用期。特别处理、新股例外和无法确认制度的样本不并入。前一交易日的主板梯队仅在可核验覆盖下判定 `highest_broken|highest_diverged|highest_advanced|unknown|no_highest`，最高梯队从2板起。并列最高股票全部保留；只有同组既有确认晋级又有确认断板才可标为分化。次高为不同板高且至少2板。样本资料不足时只展示已核验名单及原因。

`anchors/secondary` 给出前日高度、节点日状态及待核验原因、可比涨幅、前一日及当日分别对比各自严格前一日的股数成交量倍数和前日成交板型。节点日的 `cohorts` 按确认的1/2/3板冻结原名单口径，同一代际下延长 `as_of` 不替换成员。每个反馈日统计 `advanced/broken/unknown`，三者合计为该队列的已核验初始人数。晋级指连续从节点日每个交易日取得同制度、预期高度的连板；确认断板后在这条连板链保持断板，缺档使后续延续保持未知，除非其后证据明确证明已断。数据缺口与失效分开，未知样本保留在原分母。

高标和固定名单各行返回 `attribution={basis,labels,reason,observed_date,reason_match}`。自动归因的 `basis` 为 `limit_up_reason`、`membership_fallback` 或 `unknown`，`labels` 为字符串数组，`reason` 为留存原文或 `null`，`observed_date` 为来源观察日或 `null`。高标及次高标按前一交易日归因，固定名单按节点日归因。来源有实质原因时沿用当日主线的主要方向规则，并保留原文。暂无法归组的原因及事件催化单列为个股线索。只有原因缺失或全为占位词时，才取最多一个归属，优先同日来源行业，其次是该日档案中唯一可核验的行业或概念。成员采集日可以早于其存档对应的交易日，归属独立于上涨原因。缺资料保留 `unknown`。

`topic_ladders` 使用节点日全部已核验的普通主板板高，包括四板及以上。自动组至少两只股票。先用共同主要方向成组。主要方向有效但仅有单股的个股，若其来源原文中的其他已核验标签恰好命中一个已成组的主要方向，可以并入该组。每只股票最多入一组。`reason_match` 为 `primary`（主要方向）、`related`（原文明示的关联方向）或 `null`。`items[]` 标明 `basis=limit_up_reason|membership_fallback|manual` 和分板高的 `buckets[]`，每档含 `height/stock_ids`。原因方向与归属参考各自成组，按其各自的来源身份去重，同名也分开。`observed_date/members_complete` 可为 `null`。`stocks` 是成组股票的去重明细，字段为 `instrument_id/name/height/reason/reason_match`。未成组的原因在前日梯队或节点日首板至三板原队列中可作为个股线索。`coverage` 分列已核验样本数 `confirmed_count`、有来源原因数 `reason_count`、归属参考数 `fallback_count`、待归类数 `unclassified_count`。状态及 `reason` 说明来源覆盖，缺资料的样本不推定归因。延长反馈截止日不改变节点日的名单或归因日期。

每次读取重新核验所选行情、补充来源和对应交易日的题材存档。核验后可复用有界的盘面派生缓存。已发布盘面的本地预热附带默认节点回放，单独读取，缺失时按需补建。涨停梯队的客户端预读只请求所选节点日且 `as_of=date` 的默认回放，并沿用盘面读数的证据核验与容量上限。其他截止日按需读取。客户端可合并同路径的并发读取，收到行情、补充来源或相关存档变更通知时重新加载。

### 逐日题材调整

`GET /market/ladder/topic-adjustments?date=YYYY-MM-DD` 返回所选日可核验的收盘涨停样本和可选题材。`stocks[]` 包含股票代码、名称、板高、来源原因、自动方向、`mainboard/in_scope` 和可空的 `override`、`effective_override`。前者仅为当天可编辑记录，后者为收盘证据核验后的实际展示归属。只有沿用时，当天 `override=null`，新建覆盖仍提交 `expected_revision=null`，不能用前日版本撤销当天记录。`topics[]` 每项含 `topic_id/name/kind`。仍留存但已离开当前核验范围的调整可恢复自动归类。

`POST /market/ladder/topic-adjustments` 严格接收 `date/instrument_id/topic_id/name/kind/expected_revision`。选择已有项时提交真实 `topic_id`，`name/kind` 传空值。自定义项用 `topic_id=null` 和有效名称及类型 `concept|industry`。恢复时三项均为 `null`。新调整用 `expected_revision=null`，已有项的更新或恢复需提供该行当前 `revision`。版本冲突返回 409。成功返回 `date/instrument_id/override`，`override` 为 `topic_id/name/kind/revision` 或空值。

匿名浏览实例设置 `SHIXU_TOPIC_ADJUSTMENTS_ENABLED=0` 后，编辑器的读取与保存入口返回 403。涨停梯队与节点回放返回 `topic_adjustments_enabled=false`，界面仅在明确启用时显示调整操作。此开关不隐藏已有标注。梯队、当日主线、节点回放及收盘复盘的 `display_items` 仍可见展示名单、原始原因、手工家数和归属。匿名 `manual_override` 仅含 `topic_id/name/kind/source_date/effective_date/inherited/read_only=true`，不返回行版本或实际录入时间。匿名与完整展示的缓存凭据分开。

`market_node_topic_override` 仍以交易日和证券为唯一键。人机界面的收盘梯队、节点回放和复盘台共用展示规则。

- 所选日记录优先。只查所选日和严格前一交易日的记录。前日记录须同股、两日均有已核实收盘涨停、板高为正整数且今日恰好多一板，才沿用一日。断板、跳板、前日价格或板高缺失、未证实相邻日时不沿用。不生成次日记录。撤销当日记录后可重新沿用前日记录，撤销前日记录会停止其沿用。原始记录已离开核验范围时，只允许撤销。
- 完整本地实例的人工展示项保留 `topic_id/name/kind/revision`，另给出 `source_date`（手工指定的交易日）、`recorded_at_ms`（该版本实际写入时间）、`effective_date`（本次展示日）和布尔 `inherited`。补录只从写入后影响相应日期的回看，不能据此声称原快照时已知。梯队的 `items/rebound_items/twenty_cm_items` 与主线组成员可附 `manual_override`。失败、待核样本不推算归类。节点回放的前日锚点保留原归因。受影响的节点日个股归因标明 `basis=manual`，保留 `automatic/manual_override` 和来源原因。题材行可附 `manual_count`，对应成分可附 `manual_override`，人工组允许单只股票。普通主板范围及板高核验继续使用原规则。派生缓存绑定本次候选记录。预读使用 `/tasks/activity` 的 `read_revisions.dates[date].node_topics` 和 `prior_node_topics`。后者仅反映最近较早一日的编辑版本，用于失效提示，不能代替交易日历。保存后刷新梯队、编辑器、节点和收盘复盘的当前及后续展示，不刷新更早的日期。
- 仅在展示投影中应用沿用项。原标签与快照、历史成分、`topics/theme_counts`、前日锚点、策略及冻结评价保持原证据。受来源限制的节点读取及既有 AI 读取不引入沿用记录。

### 盘面浏览缓存与分层读取

- 批量盘面按交易日推进均线、EMA、KDJ、有效报价、缺口与预热状态，保存有界检查点。仅观察日生成涨幅、量比、30 日收益、盘中最高涨幅及其缺口说明等输出，交叉信号仍比较本日与前一有效状态。逐个交易日查询与从早期检查点直接推进应返回相同结果。历史事件单独使用严格的有效报价约束和检查点。
- 总览与行业概念共用已核验的历史参考目录。单次构建时，相同来源的成员、证券目录和指数月份可复用已解码分片，仍检查各代清单和实际对象。可选日期、原始采集日、缺档原因及异常名单的独立读取规则不变。容量和失效条件见[共享对象契约](market-storage-v1.md)。
- 盘面缓存仅保存有界的派生读模型。盘面总览、指数、市场情绪、行业与概念、涨停梯队、30 日涨幅榜、监管、龙虎榜及竞价、午评、盘中观察分别复用其已核验的行情、名单或快照计算。请求仍先确认观察日、发布代际和实际来源，题材归属、任务状态和其它可变业务信息按原接口读取。不同日期、名单范围或来源各自校验。缺档、冲突和未知保留原口径。
- 常规缓存按最近 7 个已发布交易日滚动，包含最新日。发布新的交易日时，最早一天滚出窗口并清理常规缓存。打开更早的观察日可为该日建立独立临时缓存，从第一块成功写入起保留 24 小时。命中、打开同日其他明细和源更新均不续期。临时缓存拥有独立文件和容量限制，核验失败或到期时从当前本地来源按需重建。
- 午评快照成功发布后可立即复用，盘中相邻档比较在该日正式收盘发布后才复用。实时请求仍读取当前快照。同一档缺少可信的上一档时继续返回未知。首次初始化及新盘后增量链完成并发布后先预热当日盘面块，再由唯一 worker 在空闲轮次按日分步补齐最近 7 个已发布交易日。启动时也检查这个窗口。复用有效的落盘块，缺块使用同日期本机归档重建，遇新行情版本停止旧轮次，避开竞价保护时段。预热不创建任务、追加取数或扩大既有任务范围。
- 市场情绪页面打开或切换日期时请求完整接口，自动展示炸板分析、连板反馈和广度历史。各派生块复用已核验的行情和事件，题材归属按实际日期重新读取。`GET /market/emotion?date=&summary_only=true` 继续支持只需核心字段的调用方。
- 个股、指数与板块图表和个股固定统计按同一交易日范围按需复用有界内存计算。图表分开核验证券、日期、周期、复权口径与实际行情来源。补充证据和用户编辑内容继续走各自的读取和验证，缓存不改变图表、策略与回测的计算口径。
- 盘中观察的收盘回看可在进程内复用原收盘代际的两日报价和公司行动筛选结果，命中前仍核验实际文件。盘中快照及简报按原归档读取，采集状态和控制配置实时读取。
- 近 30 日涨幅榜与总览前五共用固定日期的端点涨幅排名。全量榜的涨停依据另存紧凑派生缓存，两者随其他盘面文件保留至下次启动。题材归属、筛选和页面装饰每次按原路径读取。

`abnormal` 当前接入供应商的严重异动与重点监控 `state=current` 名单。首次主行情同步按每页30条读取完整分页，并分别保留名单 `abnormal_observed_date/abnormal_fetched_at`；后续题材库重发只复用已留存名单，必须保留原观察日与获取时间，缺失仍为未知，不得改成题材任务本次 `collected_at`。板块K线及盘面补充完成不代表另行取得监管历史全集或官方函件。

`GET /market/abnormal?date=&monitor_scope=historical|latest` 默认 `historical`，保持指定日精确匹配。`latest` 只从已登记且通过SHA核验的发布存档，按名单观察日、名单获取时间选择最新可读名单；不会联网或创建任务，不按较晚题材重发时间更新名单时点。页面默认显示明确标注的最新已留存名单，可切换指定日历史，不修改盘面共享日期。返回 `monitor_scope/requested_date/monitor_observed_date/monitor_fetched_at/quote_as_of`，名单日期与报价日期分开；例如周六24日首次采集、行情截至周五23日时，最新名单可为24日，股票报价与打开K线仍截至23日，23日历史名单仍未知。latest的顶层 `date` 为报价日，`requested_date` 保留原盘面选择日；其 `data_coverage` 可列非交易日观察日期，不冒称交易日历史档案。无合法观察日期的名单不可用，已核验空名单才返回已知空；损坏存档跳过并提示，降级旧档须披露旧观察日。其他分支不接受latest范围。

名单记录标识 `evidence_type=provider_monitor`、`official_document=null`。供应商记录的起止区间不等于交易所正式监管起止或解除证明；无匹配观察日保持“未留存/未知”，不表示没有发生监管。正式监管结束日没有权威材料时保持未知，不由来源标签、停复牌日期或预计期限补齐。

`sectors` 行包含 `quote_available/quote_source/quote_basis/members_available`。`quote_basis` 为 `provider_index` 或 `archived_member_sample`；没有成员时成员数、涨跌停家数为 null，但真实指数行情继续显示。顶层 `quote_coverage` 与 `membership_coverage` 分别返回，当前目录数量不称历史目录完整。

`GET /market/topic-members?date=&topic_id=`，或使用明确 `source_code/kind/source_name`，只读所选日可用的历史成员档案；找不到时明确不可用。不能按同名当前成员补档。

`GET /market/mainlines?date=&known_at_ms?` 与 `GET /market/mainlines/history?date=&instrument_id=&limit=&offset=` 读取独立的逐日手工主线审计；不改变 `ladder` 的行业、概念和原始来源原因。它们只读SQLite，date是合法ISO审计日期，即使当前行情目录已滚动也可读旧记录；无记录为空，不由当前概念补全。列表total是有修订的证券数，含撤销，不是涨停家数；这些接口仅保留既有手工数据的兼容读取，当前自动主线页面不消费该结果。写入、更正、撤销、来源转述/用户判断/待核验/冲突以及真实记录时间契约见[Workspace API：当日主线](workspace-api.md#当日主线归因手工证据-v01)。

`GET /market/ladder?date=` 返回只读 `system_mainlines`，自动页面不读取手工审计。版本 `algorithm_version=source-reason-directions-v5`、`source_kind=local_source_synthesis`，包含 `state=candidate|unavailable/date/snapshot_id/groups/other_groups/related_groups/individual_cues/missing_reason/coverage/reason/notice`。只复用本次已读同日确认收盘涨停行、唯一有效原始收盘与正成交量、绑定收盘事件证据；日期、行情代际、证券身份、原价、冲突或重复不一致时拒绝纳入，不以池价代替缺失报价。收盘梯队缓存键包含算法版本。

四个自动分区分别为重点方向`groups`、其他共同方向/事件组`other_groups`、未成组但有原文的`individual_cues`、真正空或占位原因的`missing_reason`。每只证券仅占一个分类位置，四个分区去重家数之和等于`coverage.confirmed_sample_count`。`coverage`保留`examined_row_count/eligible_reason_count/rejected_row_count/source_pool_complete/market_complete=false`，并分别给出`focus_count/other_count/individual_count/missing_reason_count`；拒绝行不伪造为缺原因证券，也不声称样本等于全市场。

来源原因按半角/全角加号拆分、trim并按原文顺序去重。明确含机器人、具身智能的正向标签可归“机器人相关”；只有物理AI或否认、不涉及等反向描述不强归。剩余股票的主归类用首个明确来源标签。有限的冰雪、煤炭、短剧漫剧、航空航天、AI 应用、PCB、光伏、零售和业绩标签归入对应家族，明确写出的“字辈”归入各自字辈，其余保留原标签。例如印制电路板归 PCB，光伏 BIPV 归光伏，覆铜板原文独立保留。

同一批已核样本内，整条标签满足 `([A-Za-z][A-Za-z0-9]{2,29})拟IPO` 且另有区分大小写、标识完全相同的正向「标识概念」标签时，可按 `same-day-ipo-concept-v1` 归入对应概念。只采用该日证据，否认、冲突和含混叙述不作桥接。原文和实际命中词不改。同一证券同组多个标签合并为一项。没有对应标签时不猜测。手工选择保留原有身份，自定义概念仅可与同名且唯一的来源方向合并展示。行业、不同归档代码及同名异源成员表各自保留。

`related_groups` 是独立的来源关联，读取原文中各位置的明确标签。至少两只确认样本、存在实际来源标签且有额外关联股才展示，最多 24 组，优先保留明确家族、字辈及原文明确写出的“商业航天”。航材、卫星等已列标签可归“航空航天”，只有原文写明“商业航天”才能计入单独的商业航天关联。业绩、股权及通用所有制等背景词不生成重复标签关联。每组按证券去重，同一证券可跨组，同键关联须覆盖原组全部成员且增加至少一只。关联不计入四个主分区的统计。同键手工成员在主归类和关联名单中均仅列一次，关联展示须对应相同的主归类键及手工版本。手工项不制造来源命中，`matched_tags=[]`。匹配标签、原始原因和日期照原值返回，归类不从公司名、当前目录或后续行情推断历史。

方向至少3只才可进重点，按家数降序、已核验最高板高降序、有效首封时间及名称稳定排序，最多3组，不硬凑。其余至少2只的共同方向及事件组进入`other_groups`，事件不进入重点。单例、长叙述及标签保护上限进入`individual_cues`，不能把它们误称来源未提供原因；真正空或占位原因才进入`missing_reason`。原文保护界限不影响原价/收盘事件核验。

组结构为`key/name/kind=direction|catalyst/grouping_rule/labels/count/max_known_height/high_stock_ids/members`。`labels`是组内实际命中的原文标签去重汇总，高度未知为null，高标不认证龙头。所有成员统一包含`instrument_id/source_reason/matched_tag/matched_tags/source/source_ref/closing_pool_refs`；`matched_tags`为此次规则实际命中的原文标签、按原文顺序去重，`matched_tag`为第一项或无命中时空值，不将族名冒充原文。`source_ref`绑定`date/snapshot_id/endpoint=/api/v1/market/ladder/field_path=items[instrument_id="…"].reason`；原因提供方缺据则`source=null`，不拿报价/封板详情来源代填。`closing_pool_refs`只保留收盘事件来源、路径及有据原始SHA，固定`purpose=closing_event_only`，不独立证明原因。

前端验证同日同代、完整ID、原文/标签绑定、四个主分区去重及家数，再单独验证来源关联。方向表同键使用较完整的名单并明确标为来源关联，按实际展示家数降序，家数相同再按已核验最高板高排序。下方仅展示未出现在任何可见方向名单的独立来源线索。全局高标独立从全部同日确认样本的`board_presentation.height`核验。正文展示方向、样本和原始原因，技术定位和SHA保留在API。既有SQLite手工记录及兼容API独立保留，旧修订不参与自动页面分类。点概念或行业名称时通过 `/market/topic-members` 读取所选日成员，绑定日期、行情代际、来源标识、类别和成员采集日。点归类名称只看本组可核涨停股，两种名单互不替代。系统仅使用本地已留存材料，不创建任务或迁移。

`gainers` 的检索/排序对完整候选集合执行后再分页，null 升降序都最后；年内次数下界不参与精确次数排序。`flow` 的近若干日是跨日趋势，不是全天盘中资金时序，也不推断机构真实决策。

完整总览的 `top_30d` 仍先按全量证券的已核验端点收益排名，再补齐前五行的涨停证据；为保持原始覆盖字段一致，只核验这些行所属的原始256证券批次。此小样结果与完整涨幅榜分开缓存，不能供完整榜检索、排序或分页复用；缓存按行情根/代际、观察日、实际补充文档指纹、停牌证据代际和完整/前五范围隔离，最多保留4个范围。来源事件的收盘核验每批最多256证券，只读取所需日期与收盘，保留重复日期、缺值和原有未知语义，不将全量OHLC或当前归属加入历史事件证明。

`gainers` 同时返回 `last_limit_up_date/last_limit_up_complete/last_limit_up_coverage/sessions_since_limit_up`，含义与成分股、个股统计一致；支持按 `last_limit_up_date` 对全部榜内候选排序后分页。它使用观察日之前的逐日来源涨停池与该证券当日唯一原始收盘批量核验，每批最多256只、仅从最早留存事件源日读取，不逐股调用详情或据涨幅推算涨停。不完整年内统计只在已确认次数大于0时展示下界；已确认0且仍有缺口展示待核验，完整核验的0仍显示0次。没有可核验封板分钟时此列只展示日期。

成员、个股摘要与涨幅榜的年内已确认次数下界，包含逐股同日原始收盘核验通过的 reference 历史池、年度池及公开补充池正例，跨源按日期去重，仅计观察日之前本年事件。补充正例不能把来源池缺席变为否定证据，也不能将不完整年度总数变成精确次数。

`sentiment.market/short_term` 含状态、范围、指标、样本与缺口。`sample_count` 为有效可比数，`observed_count` 为观察候选数，`unknown_count` 为差额；收益样本覆盖不等于来源全集完整。晋级率证据不全时为 null，已知价格反馈不冒充接力晋级结论。

### 情绪三轴上下文

`sentiment.model=dated-three-axis-context-v1`，原全体昨日涨停队列口径保留在 `market/short_term`，并返回 `legacy_cohort_model`。新增指数环境、制度分组和证据摘要；三轴对象不合成统一温度，也不确认离线六阶段。独立的顶层 `market_outlook` 温度及单日阶段见下节。

- `index_environment.indices[]` 按四个指数分别返回 `instrument_id/name/date/state/state_label/scope`、`sample_count/observed_count/unknown_count/coverage_pct`、窗口边界、缺失/重复日期、`window_fingerprint` 与同形 `metrics[]`。指标键是 `index_daily_return_pct/index_20d_return_pct/index_ma20_distance_pct/index_20d_volatility_pct`。后3项必须有T及T−20之间21个严格市场交易日唯一有效收盘，不能用最近21根替代；MA20按最后20个收盘，波动为20个日对数收益的样本标准差×100、ddof=1、未年化。当前日缺失不退回更早报价；来源冲突、无效日历或预热不足保留null。收益和相对MA可为负，波动不按0—100比例封顶。
- `short_term.metrics` 增加 `positive_ratio_pct`，分母为收益有效队列，不称完整队列正反馈率。`short_term.groups[]` 按P日有据身份冻结，含 `id/label/state/state_label/scope`、同形指标、`sample_count/observed_count/unknown_count/coverage_pct`、`candidate_count/confirmed_count/unverified_count`、`unallocated_candidate_count`、`cohort_source_complete/identity_complete/current_identity_unknown_count`、`promoted_count/failed_count/promotion_unknown_count`、`cohort_fingerprint`、`promotion_bounds_pct/positive_ratio_bounds_pct/median_bounds_pct` 和 `promotion_bounds_reason`。
- 分组ID为 `ordinary_10/twenty_20/thirty_30/st/listing/unknown`，返回 `default_group_id=ordinary_10` 供严格同制度分析使用，界面价格观察默认展示全部队列。普通组必须有P日明确非ST证据及上市阶段排除，不能从当前名称或涨幅猜测。T日身份不明或已变制度时，原组 `metrics` 中严格同制度子样本的T日收益/晋级保留未知；全体队列及下述 `cohort_price_feedback` 的独立价格观察仍保留有效价格。ST单列但不假定统一涨跌幅；上市前五个留存市场日作保守隔离，不声称各市场新股例外完全相同。存在P日未分组候选时，不能证明普通组完整分母。
- `short_term.groups[].cohort_price_feedback` 将昨日冻结分组的今日价格反馈与严格同制度接力分开，版本 `previous-group-price-feedback-v1`。含 `group_id/date/cohort_date/scope/price_basis/sample_count/observed_count/unknown_count/coverage_pct/state/state_label/cohort_source_complete/identity_complete/current_identity_unknown_count/metrics/notice`。内部核验成员保留独立 `price_return_pct`，不公开展开成员；今日制度身份未知或改变不单独剔除有效价格，缺价、停牌或公司行动不可比仍为null。均幅、中位数和价格正反馈按此独立样本计算，不能把今日继续涨停者的均幅称作昨日全队列均幅。
- 原组 `metrics` 保留严格同制度子样本语义；新价格对象不能替代晋级区间或被离线草案用作晋级证据。价格覆盖100%仅指P日已确认分组成员，不代表来源全集或分组完整。规则版本为 `descriptive-context-v2`，相应输入及队列指纹更新；历史手动留存记录原样保留，新保存按新指纹核验。界面以新对象展示价格反馈，严格接力与缺口按需展开；旧快照缺新对象时明确标为可比子样本观察。
- `promotion_bounds_pct={lower,upper}` 的单位是百分数，仅昨日全集和该组分母可证明时返回 `[A/N,(A+U)/N]×100`；未知不能取中点。U=0才有精确 `promotion_rate_pct`。缺完整分母返回null并解释。正反馈区间把收益未知分别按全负/全正计，中位数区间把未知放在排序两端；中位数某端无界时为null，不能当0。各组仅分配已确认P日成员，未确认候选另列 `unallocated_candidate_count`，不能把分组相加当原始来源全集。
- `provenance` 返回 `model/rule_version/trade_date/mode/label/input_snapshot_ids/input_fingerprint/computed_at`、`source_records[]`、`market_collected_at/first_known_at/known_time_complete/notice`。每个来源记录含交易日、池、来源路径、原有 `fetched_at/source_published_at/first_known_at/source_sha256` 及规范化内容指纹。原始SHA缺失时不拿派生指纹冒充原始SHA；抓取时间不重命名为首次可知。当前mode固定 `retained_retrospective`，缺逐日首知档案不声称历史当时可用。`computed_at`是本次真实计算时间，重复请求可不同；其余指纹只依赖对应日期留存输入。

六阶段研究纯函数见 `app.services.sentiment_stage_research`，未接入HTTP情绪阶段、策略筛选或自动任务。`observation_from_group`只适配已有证据；`evaluate_stage_candidate`输出草案版本、参数指纹、逐谓词真/假/未知、候选与未知候选、历史分位上下界；`advance_stage_state/replay_stage_candidates`处理严格相邻确认、滞回和缺日中断。默认普通10%队列至少10只、收益可比率至少80%，缺证据不补值；晋级30%—50%跨过40%时高热谓词未知。阶段仅为 `offline_research_only`、`validated=false` 的待验草案，来源集中补采只能按当前留存回看。`as_known`模式要求每个交易日自己的带时区截止时间及完整首次可知证明，晚到材料不能进入早期时点。首次确认日在第2个满足日，结果不回填第1日；未知时只保留有日期的历史确认，不把旧阶段延续成当前。

### 市场温度与下一交易日条件预案

`GET /market/emotion?date=` 另增顶层 `market_outlook`，版本 `dated-market-outlook-v1`。顶层预案使用自己的规则及输入指纹，不覆盖 `sentiment` 指纹；本轮 `sentiment` 新计算使用上节的 `descriptive-context-v2`，相应价格对象和指纹按该版本更新，旧手动留存内容原样保留。新字段是独立公开阈值的单日盘面观察，不是将上述离线六阶段草案转正。首屏显示读数、今日变化、机会/风险/缺口和条件预案，完整三轴指标、来源和留存功能按需展开。新增提示不调整既有温度、阶段与20%显著放量阈值，不新增情绪总分。

- `date/snapshot_id`绑定本次观察日和不可变行情代际。`temperature`含 `value/previous_value/delta/previous_date/scope/coverage_pct/calendar_valid/comparable_count/universe_expected_known/evidence_consistent`；温度固定同口径沪深上涨/(上涨+下跌+平盘)×100，不混入沪深京个股比例或队列反馈。当前可比率不足80%不判阶段，前日须为严格相邻同范围、有唯一广度记录且可比率达标的市场日；跨输入日期、范围或涨跌平数字冲突时待核验，缺档不跨日确认修复或退潮。
- `temperature`另含 `universe_upper_bound/coverage_basis/observed_coverage_pct/universe_bound_known`。真实应有范围已知时使用该范围；否则只允许使用已取得的沪深主表数量作保守上界，分母取既有分母与上界的较大值，basis为 `retained_master_upper_bound`，不声称历史应有范围完整。应有范围未知且无有据上界时，basis为 `unbounded_observed_sample`、`coverage_pct=null`，保留观察温度和 `observed_coverage_pct`，阶段待核验且禁止开仓；前日与5日冰点历史同样约束，防止极少样本被误算为100%覆盖。
- 沪深广度只为当日与严格上一市场交易日收盘均为有效正有限值、且当日公司行动覆盖已知并确认无行动的证券计涨、跌或平。不满足时计为`unknown`；已观察家数与成交额保持原样。观察日缺少沪深广度时，温度与前日变化留空，已有沪深报价计入`unknown`。已保存情绪留存不回写。
- `stage={code,label,status,summary,reasons,conflicts,limitations}`。code为 `unknown/ice/repair/ebb/climax/broad_rise/mixed/divergence`，分别为待核验、冰点、修复、退潮、高潮、普涨、混沌、分化。阶段仅 `observation` 或 `unknown`，不声称完整周期已验证。混沌只用于已知方向矛盾，缺数据不默认混沌。冰点、修复、退潮、普涨沿用公开广度阈值；高潮额外要求沪深当日来源候选逐股原收盘及正成交量核验，完整来源涨停≥80且跌停≤5；来源缺档、冲突和空池不强算。`rules[]`返回版本化阈值。
- `axes[]`并列指数环境、个股广度和短线价格反馈的 `id/label/state/state_label/evidence/scope`。四指数分别使用严格21日窗口，环境方向不合成价格收益；短线另含 `ordinary_group_ready`。普通10%同制度证据不足时，不能把全部昨日涨停队列价格反馈或混合制度晋级率当作该组精确接力结论。
- `turnover={amount,previous_date,previous_amount,change_pct,expansion_threshold_pct,expanded,state,scope,reason,comparison_complete}` 与盘面总览使用同一沪深京股票成交额元值及严格相邻比较。显著放量阈值为20%，恰好达到也满足；缺失、重复或范围不可比时 `expanded=null`，不能当作不放量或允许开仓。
- `bottom_watch` 含 `status:candidate|unconfirmed|unknown/confirmed:false/label/candidate_date/index_references/confirmation_conditions/invalidations/lookback_sessions/observations/history_complete/prior_ice_streak/recent_ice_count`。近5日观察只读T之前严格交易日，缺档中断连续计数。当日为 `repair` 或 `climax`、严格前日真实冰点、成交额显著放大且四指数当日低点及收盘参照齐备时仅列候选；这不调整原阶段优先级或阈值，避免高潮标签遮蔽相同冰点修复证据。后续确认条件固定待观察，不能用未来价格确认T日底部。
- `entry_gate={status:blocked|conditional|wait,label,reasons,release_conditions,blocked_conditions,routes}`。冰点、退潮、必要广度证据不足或成交额比较未知为优先禁止条件。`routes[]`与下述 `insights.routes` 使用同一分路径对象；趋势条件不依赖普通10%接力证据，短线接力须额外满足本组证据，冰点修复保留原候选门槛。修复未形成候选且趋势路径未满足时仍禁止开仓；高潮不因标签本身一律等待，而按实际路径证据判断。普通趋势路径不要求20%放量，但成交额比较必须真实可比。任何放行仍为下一交易日条件清单；此对象不接管策略、跟踪或回测的执行。
- `next_session={date,label,calendar_reason}`，date仅从已留存市场日历取严格相邻后一交易日；没有未来日历时为空并显示下一交易日，不用自然日T+1或工作日猜测。历史回看可显示已留存下一交易日的日期，但不得读取其价格来制定T日预案。
- `plan={stance,label,summary,actions,scenarios,trigger_state,verification_mode,notice}`。actions固定 `open/add/bottom`，对应开仓、加仓、抄底；每项有 `status:blocked|avoid|wait|conditional/status_label/reason/triggers/invalidations/trigger_state`。scenarios为转强、分歧、转弱，各列观察、应对与失效。所有触发状态固定 `unobserved`，模式为 `manual_next_session`；没有盘中数据时不能标已满足。加仓须另核验已有持仓的原定失效条件，不读取或假造账户成本和仓位，不输出自动交易或承诺可成交。一字封板不代表下一日可买。
- `watchlist={topics,stocks,coverage,empty_reason,topics_empty_reason}`：最多3个方向、每方向3只股、独立个股列表5只，角色为观察候选。股票须有T日唯一正原始收盘、正成交量和精确匹配的同日来源涨停证据；含 `instrument_id/name/code/close/change_pct/board_count/evidence_date/role/reason/trigger/invalidations/source/price_basis/event_basis/source_fingerprint`。排序依来源连板数、当日成交额、代码；题材按指定日成员下已确认涨停下界排序，重叠分别计，不自动声称真实上涨原因或龙头。缺历史成员仅保留有据个股，不借当前成员回填历史。
- `insights` 为独立的提示对象，含 `version:"market-opportunity-insights-v1"/date/snapshot_id/headline/changes/opportunities/risks/gaps/routes/candidate_tracking`，与本次观察日及行情代际绑定。`headline={code,label,summary,observation_state:"observed"|"unknown",execution_state:"unobserved"}` 区分已观察到的盘面与尚未触发的执行条件。`opportunities/risks/gaps` 分别为字符串数组，机会、风险和资料缺口独立保留；不以缺资料证明风险已经发生，也不以机会抵消风险或缺口。
- `insights.changes[]` 含 `id/label/state/date/previous_date/value/previous_value/delta/unit/delta_unit/evidence/interpretation/scope/reason`，逐项展示今日读数、严格前日比较、证据及解释；前日缺失、重复或口径不可比时保留未知及原因，不用较早日期补位或将缺失补0。`unit`为当前值单位（广度`/100`、成交额`CNY`），`delta_unit`独立区分温度变化的百分点与成交额变化的百分比；昨板今日反馈仅展示当日观察，不冒充与前日队列相同的变化率。
- `insights.routes[]` 及 `entry_gate.routes[]` 各项含 `id:"trend"|"relay"|"repair"/label/status:"blocked"|"wait"|"conditional"/status_label/observation/reason/missing_conditions/triggers/invalidations/trigger_state:"unobserved"`，后三组条件为字符串数组。`trend` 在指数环境强、广度强及严格相邻量能比较已知时可为条件复核，不要求普通10%制度组齐备；`relay` 另要求短线反馈强和 `ordinary_group_ready`；`repair` 以当日短底候选为条件。全局必要证据和冰点/退潮限制优先于任何路径。分路径为趋势加仓与短线接力分别提供证据，已有持仓仍须人工核对原定失效条件、所属方向和真实可成交条件，修复候选不直接形成加仓建议。
- `insights.candidate_tracking` 含 `status:"candidate"|"continuing"|"diverging"|"failed"|"unknown"|"none"/label/candidate_date/last_observed_date/as_of/lookback_sessions:20/window_begin/window_end/history_complete/confirmed:false/reason/conditions/index_references/observations/notice`。`observations[]` 含 `date/state/label/temperature/broken_indices/reason`，其中 `broken_indices` 为代码数组。窗口最多覆盖截至T的20个严格市场交易日，复用已读广度、成交额、四指数来源及严格日历，不逐日调用panel或全量sentiment重算，不展开全历史。候选及后续观察只使用不晚于该回放日的数据；任一指数收盘低于候选日实际低点时 `failed`，终止该候选；四指数收盘齐备、均未破候选低点且广度温度≥60时 `continuing`；其余有据情况为 `diverging`。缺必要资料为 `unknown`，不得沿用旧状态充作当前有效；窗口内无候选为 `none`，新独立候选可替换已失效候选。`confirmed` 始终为false，上述状态是未验证的描述规则，不代表确定底部或可执行信号，也不外推20日窗口之外的延续情况。
- `provenance`保留新规则、输入指纹、实际计算时间、行情代际及 `mode=retained_retrospective`；当前留存材料回看不等于T日当时可知或已经发布盘前计划。指纹包括实际阶段输入、事件核验、三轴、候选及新增提示；不覆盖原sentiment指纹。新预案及候选跟踪仅读发布数据，不联网、不写业务表、不创建任务。已有手动情绪快照仅保存原三轴证据，不包含顶层预案、`insights`或候选跟踪，不声称已归档这些对象。

涨停梯队各股票行另外增加 `snapshot_id/pattern_events/pattern_status/pattern_date/pattern_as_of/pattern_coverage`，形态使用同一 `verified-source-close-pool-and-raw-ohlc-v1` 判定，沿用一次有限三日批量报价和小日历，不逐股展开全历史。前端必须同时匹配观察日、行及事件代际和原价basis。主涨停类显示地天板、一字涨停；失败组缺独立同日跌停状态时保持未知，不推测一字跌停。连板/概念/当日主线/反包/20cm卡片共用同一标记，不改高度、分类、原事件或策略。使用说明见[市场温度与下一交易日计划](../docs/市场温度与下一交易日计划.md)。

### 连板高度、板型与反馈展示

总览个股榜与收盘快照、近30日榜分页行、行业概念成分股、个股概要、梯队股票行、市场情绪与连板反馈提供 `board_presentation`，版本 `dated-stock-board-presentation-v1`。对象绑定 `instrument_id/date/snapshot_id`；不得跨证券、日期或行情代际复用。原始字段及旧 `pattern_*` 保持原义。

- `height/previous_height={value,label,state,source_date,reason}`：当日/严格前一交易日确认涨停与同日来源正整数连板高度。未知不补首板；前日高度必须明确标为“昨”。
- 高度逐条对账目标日原始收盘及正成交量，保留各独立来源行。匹配报价的正整数高度不一致时返回 `state=unknown,value=null,reason_code=source_height_conflict,observations=[{source,source_path,field,value}]`。梯队 `board_count/previous_board_count` 只投影已核验高度；确认涨停与高度独立，未知高度仍计入已确认涨停家数并进入未知分组，次日排序不读原合并高度。历史反馈的原始 `previous_board_count` 保持兼容，`previous_height` 决定高位反馈。今日核心未冻结派生预览更新缓存键，已经冻结的计划保持原样。
- `types[]={code,label,state,source_date,reason}`：独立核验的 `earth_to_sky/one_price_limit_up/one_price_limit_down/limit_down/non_one_price_limit_up/open_count/repeated_break/pullback_reclaim/broken_pool_source/broken_board/rebound_board`。涨跌停使用原始收盘、正成交量与同日来源；炸板来源样本另核验身份、日期和价格。有同日来源炸板池且确认收盘未涨停时标记炸板；仅核实来源匹配时标记炸板来源样本。反包板候选按严格相邻三交易日核验涨停、未涨停、涨停，不代表K线实体完全包住。开板次数缺失不补0，反复开板为来源次数≥3的项目展示阈值，不是标准烂板评级。非一字成交价差不证明充分换手；回踩收回仅指日线最低价低于前收且收盘不低于前收。
- `volume={state,label,ratio,previous_date,reason}`：严格相邻交易日正成交量比较，`expanded/contracted/flat/unknown` 分别为放量/缩量/平量/未知。原始OHLCV须与当前代际panel相符且公司行动、价格连续性可比，比例不使用成交额替代。
- `feedback={code,label,state,source_date,cohort_date,reason}`：前日确认涨停样本的当日观察，优先跌停、晋级，然后可比收盘收益≤−5%的大幅回落、回落、正反馈或平盘。未知不当作晋级失败；正反馈不等于资金承接或可成交收益。`limitations[]` 保留各维度的证据限制。

连板反馈默认按已核验的昨日高度降序、代码升序，未知置末；新展示对象存在时，排序与高度分组均不从未核验原字段回填，原始 `previous_board_count` 保留。明细 `feedback` 仅返回昨日二板及以上已留存连板样本，缺高度证据保留未知。`/market/overview` 与 `/market/emotion` 同时返回 `first_board_feedback`，只供概览：按严格前市场日涨停池明确的正整数高度1筛选，并核验同日收盘涨停证据；不从缺失梯队推断首板，不为该队列展开题材。该轻量队列仅含证券、日期、代际、昨日高度、当日涨幅及核验展示对象；当日报价缺失保留null。`first_board_feedback_coverage` 返回 previous_date/source_available/confirmed_count/unverified_count/state/scope；state为ready/partial/unknown，缺来源不填0。首板不进入明细、排序或上一只/下一只导航。资金轮动不再返回feedback。总览两组前五共用一次最多10只P/T批量原始报价；连板明细与首板概览各使用一次对应队列的P/T批量；梯队复用原有有限三日报价及已读补充来源，不逐股展开历史或发起采集。具体定义与公开资料见[连板高度板型与反馈](../docs/连板高度板型与反馈.md)。

`board_presentation`另有`board_text={label,state,source,source_date,window_sessions,limit_up_count,reason}`，只读取扶摇同日已核验收盘池的`continue_day_text`原文（例如首板、2连板、5天4板），状态为reported/unknown/conflict。证券、日期、原始收盘及涨停状态均须匹配；缺字段不按连板高度推算，冲突不任选一条。N天M板仅为来源统计描述，不代表连续涨停高度，不新增策略信号或改变排序。公共梯队、情绪和盘面样本复用该字段；个股统计`board_presentation`以已有同日/前日有限报价批及同一来源闭包补充高度和文本，不新增全历史读取。相同的首板/连板标签去重。

### 手动留存复盘上下文

- `POST /market/sentiment-snapshots` 仅接受 `{date,expected_input_fingerprint}`；指纹必须与页面当前64位小写十六进制值一致，拒绝客户端payload、模型、时间和其他字段。服务器在SQLite写事务外从当前不可变发布源重算上下文，输入已变化时409且 `detail.current_input_fingerprint` 返回当前指纹，不能静默保存另一份证据。仅手动调用，不随GET浏览、日期切换、任务或定时自动创建。
- 成功200返回 `snapshot_id/date/recorded_at_ms/record_mode/model/rule_version/input_fingerprint/content_sha256/payload/created/reused/notice`。`payload`为服务器计算的完整sentiment，`record_mode=manual_retained_capture`；`recorded_at_ms`是本次实际留存时间，不代表交易日T已知。payload中的 `provenance.mode` 仍为 `retained_retrospective`，来源的 `first_known_at`、`fetched_at`不改写。`content_sha256`为规范化UTF-8 JSON内容的SHA256。
- 相同 `date+rule_version+input_fingerprint` 幂等返回原记录（`created=false,reused=true`），保持原payload、内容SHA与原留存时间。新输入/规则追加新记录，不覆盖旧记录。事务内校验实际时间不早于计算前检查时刻及全表已留存最大时刻，回退409且不伪造递增毫秒。018迁移建立独立append-only表、唯一键、更新/删除/替换保护和跨日期时钟保护，不填入任何种子记录。
- `GET /market/sentiment-snapshots?date=&known_at_ms=&limit=20&offset=0`：date与known_at_ms可省略，limit为1—100，offset为0—2147483647。按实际留存时间 `recorded_at_ms<=known_at_ms` 筛选，时间降序、ID降序稳定分页；返回 `date/known_at_ms/items/total/limit/offset/notice`。items是上述元数据摘要，不含payload。
- `GET /market/sentiment-snapshots/{snapshot_id}`：返回上述元数据与原始payload，内容SHA不符409；找不到404。两种GET只读SQLite，不重算当前行情、不联网、不回填旧快照。它们证明某份复盘内容在留存时点已被记录，不证明该内容在历史T可用、来源当日首次发布或预测得到验证。

## 个股/指数图表

个股/指数 `/instruments/{id}/chart` 与板块 `/market/sector-chart` 接受可选 `encoding=rows|columns-v1`，默认 `rows` 保持原响应。`columns-v1` 仅将 `bars` 换成 `bars_columnar={version:"chart-bars-columns-v1",count,fields,columns,missing}`；fields 为有序完整字段并集，columns 与字段对应且每列长度为 count，missing 将真正缺字段的行索引单列。缺字段、null、数值精度、负零、嵌套证据及全部图表元数据不得被省略或互换。前端校验维度后恢复私有行对象，兼容旧服务仍返回 rows；该格式不改写原始行情或业务快照。未支持的 encoding 返回422。

板块图表可在进程内保留最多8份完整计算结果，序列化正文合计不超过12MiB，键包含实际数据根、冻结计划、日历、观察日/周期与指标版本。每次命中仍重算入口和全部来源文件的实际SHA；同大小、恢复mtime的篡改也必须失效。返回值重新解码，调用者修改不能污染其他请求；缓存不落盘，故障不冒充行情采集失败。尚未具备完整依赖凭证的跨日历史投影保留原核验路径。指数摘要仅物化最后两行指标，完整报价序列仍用于递推预热，不改变图表或策略值。

`GET /instruments/{id}/tracking-baselines?as_of=` 只读该个股已保存的跟踪事件基准，按观察日排除更晚入池和退出信息，最多返回最近100个轮次并标明截断。默认最近仍在跟踪的轮次，否则最近历史轮次；返回原策略、轮次、冻结入池日期、原始收盘价与价格口径。全局搜索打开个股时也可选择这些基准，不创建跟踪或重算选股；从特定跟踪/自选来源打开仍优先原轮次，连续切股不沿用上一只基准。

每轮另含 `historical_event_checks`，仅投影本轮冻结 `entry_basis.entry_checks` 内的历史事件，不读取候选或行情、不重新求值。元素为 `{type:"history_event",result,reference_fields,selected_event:{date,open,high,low,close,offset,price_basis},event_checks:{result:true},history_event:{match,where?,price_path?:{reclaim:{event_field}}},evidence:{as_of,price_basis}}`。仅纳入事件条件明确满足、日期不晚于冻结入池观察日、有效有限正OHLC且原始未复权口径明确的已绑定事件；不要求其独立今日/价格过程最终result为true，保留原true/false/null，不能据此冒充新信号。where只为有界条件标签；无法按白名单读取时省略，原事件证据不推断。缺失、未知及未绑定证据返回空数组。扫描遵守既有100条件节点上限，异常超限时 `historical_event_checks_truncated=true` 并含 `historical_event_checks_reason`，不声称摘要完整。`reference_fields` 只从冻结then的all/any树抽取right_event_field，并合并price_path.reclaim.event_field，以close/high/low/open固定顺序去重；没有引用字段才默认 `["close"]`。事件日图标与每个参照字段的横线使用冻结事件原始OHLC，不能用入池收盘代替，也不能将±百分比比较阈值冒充原事件价格；百分比只在规则证据中解释。展示仍须遵守图表复权口径与锚定日的可比限制。

match接受latest、earliest、any。any仅投影整体result=true时已冻结的实际事件，标签为“最近一次已确认整体满足”；false/null不返回回退事件。它是从近到远找到的第一个已确认完整true，不表示已经证明所有较近的未知位置均不满足。较近事件失败或未知后，是否有较早的完整满足事件由原求值器决定，图表及此只读接口不重新搜索，也不根据当前策略版本改写旧运行。latest/earliest仍允许展示已绑定历史事件，即使该事件的今日或过程条件失败/未知。

`GET /instruments/{id}/chart?period=D|W|M&as_of=&price_basis=none|forward&indicator_continuity=quotes|market_sessions`。

- 返回 `instrument/period/as_of/bars/snapshot_id/quality/warnings`、价格/量额单位、实际与请求价格口径、`adjustment/indicator_gaps/quote_gaps/waves` 及涨跌停事件覆盖。
- `price_volume_levels` 为普通个股、指数和已留存板块图表的量价参考，算法为 `structure-volume-levels-v1`。绑定同份图表的证券、行情代际、观察日、周期及实际价格口径，含 `reference_date/reference_price/support/resistance/stop/breakout/volume/atr/signal`。只用最近120根内连续可比的完整柱和左右各2根确认的拐点。参考止损基准取尚有效支撑与近5周期仍守住的原突破位中较高者，下留0.5倍ATR14；待突破参考在确认压力上方留0.2倍ATR14。最近突破的压力及缓冲按突破前一完整周期冻结，不能用当日形成的拐点反推当日突破。价位附形成日、确认日、基准价及波动缓冲，突破/回踩证据单列 `recent_breakout`。量能为本完整周期相对其此前20周期均量，本周期不进入均值；达到1.5倍标放量，不高于0.8倍标缩量，其他为正常。缺量、非正量或跨公司行动不可比时量能保持未知，仍可独立展示有效价格结构。
- 普通个股日K的 `price_volume_levels.short_term` 为独立短线投影，`algorithm=short-week-risk-levels-v1/profile=short_week_v1/max_risk_pct=5`，外层历史结构算法和字段保持兼容。复用同份证券、代际、观察日、实际价格口径与可比完整报价；ATR14/量能预热不缩短，结构候选仅形成于最近20根完整日K，确认仍左右各2根。用于原短线计算及提醒的`support`距参考收盘超过短线距离上限时仍为null，`support_reason`保留近端规则原因，不改变旧冻结基准或信号。新增独立观察字段`display_support/display_scope/display_distance_state`：`display_support`使用同份严格连续可比报价，优先保留近20日已确认且仍有效的真实支撑（不按5%风险距离隐藏），没有时在同一最多120根区间寻找有效历史支撑；`display_scope=recent_20|historical_120`明确范围，`display_distance_state=far|within_risk_distance`只标记相对风险距离，不推断有效性。无真实候选则`display_support=null`。这些观察字段不参与风险线、支撑触发或事件判定。UI显示真实价格、距参考收盘距离与形成/确认日期，较远标注“距离较远，不能替代短线风险线”，历史候选标注“历史结构支撑（120根）”；支撑类提醒仍以设置中已保存近端基准为准。前端核验观察支撑的同图身份、已知日期、正价格、支撑类型及范围，不能以无效观察字段回退另一个价位。`stop.source=short_risk_boundary`独立计算为近端有效结构基准减0.25ATR、参考收盘减1ATR、参考收盘乘(1-max_risk_pct/100)中最高有效价；缺ATR/完整报价保留unknown。此日期为收盘公式基准，不能冒称确认拐点。风险距离及ATR系数为未经最优性回测的观察参数，非个人成本止损或保证成交损失。UI个股日K默认一周短线，可切历史结构；新增图层默认隐藏且模式切换清空本组可见状态，不改手工线、波段或其他偏好。图表短线参考是静态重算，自动提醒规则可逐股另配上限并保存只上移的监控基准，实际监控价位在提醒设置展示，不能把本图默认5%价位冒充为所有规则的触发线。
- 日线缺观察日报价、无有效结构或预热不足时对应量价字段为空并含原因；周/月只可排除明确形成中的尾柱，参考日期标注最近完整周期。该结果复用图表读取及来源校验，不联网、不写入持仓或提醒。旧冻结研究报告缺该字段时不以当前行情补写。界面显示及参数见[自动量价参考](../docs/自动支撑压力线.md#自动量价参考)。
- 量价卡合组显示单点压力和突破参考。两项都缺失时共用一条状态说明，可展示同图同截止日且在参考收盘上方、已核验的自动水平压力区。水平区继续使用区间语义，不以区间边沿生成单点压力、突破参考或自动提醒基准。
- `automatic_trendlines` 为个股、指数和行业/概念板块图表的可选展示字段。包含 `algorithm=confirmed-pivot-trendlines-v1`、`pivot_wing/lookback/instrument_id/snapshot_id/as_of/period/price_basis/items/reason`。同一已发布图表的最近 120 根内，只使用最新连续且完整可比的一段。用左右各两根完整柱确认高低拐点，各取最多一条未被后续高低价穿越、末端最接近最新可比收盘的斜支撑和斜压力。
- 每条线带 `line_type/start_date/start_price/end_date/end_price/slope_per_bar/confirmed_on` 及两个 `anchors`（各有 `date/price/confirmed_on`）。线止于最新可用完整柱。形成中的周月柱不会成为锚点或终点，缺口与无法核验的价格口径由空列表和原因表达。前复权请求回退时沿用父图实际显示的未复权 K 线，仍按公司行动覆盖与连续性分段。前端以父图表的证券、代际、观察日、周期和实际价格口径核对线条。这些线只供图表观察，手工画线、提醒、策略与回测各自保持原口径。
- `automatic_trendlines` 可附 `observed_bars/window_start/reference_date/reference_price`，对应实际可比窗口根数、起点和末根完整柱的日期与收盘。缺观察日柱、身份或代际错配、前复权锚非观察日、隔离或未来公司行动，均不复用旧线。日历缺档、不完整报价、个股非正成交量、公司行动覆盖未知及口径变化切断可比段。仅能跳过已核验的形成中尾柱，不能借此跨缺口或混用未复权公司行动前后的价格。
- `near_items` 复用主线字段，取近 35 根内的确认转折点，每侧最多一条。允许影线偏离对应极值的 0.75%，收盘不得越线，末端距参考收盘不超过 15%。与同侧主线的末价差、每根斜率差分别不超过参考收盘的 0.2%、0.05% 时去重。
- `zones` 含 `lower_price/upper_price/start_date/end_date/line_type/touches`，新响应附升序去重的 `anchor_dates` 和组内最晚 `confirmed_on`。取近 60 根内至少两个不同转折日，最高价至多为最低价的 1.015 倍，同价区间上下各展宽 0.1%。按末根完整收盘相对中点位置每侧选最近一组，收盘在区内时前端标中性观察区。旧冻结图不向当前行情补取证据。
- `events` 回看近 8 根，最多 4 条，带 `scope/state/date/price/line`。使用前一完整柱已确认的旧线，止于事件日，`price` 为当根线价。`wick_cross/close_cross/confirmed_cross` 区分影线穿越、收盘穿越和下一根收盘仍越线，第三种另附次根 `confirmed_on`。现用前复权锚包含更晚行动时不反推早期穿线。事件只在图上展示。对账方法见[趋势图层](../docs/自动支撑压力线.md#趋势图层)。
- bar 含 date/OHLCV/amount、MA5/10/20/30/60/250、MACD DIF/DEA/柱、KDJ K/D/J；预热不足为 null。前端不另算一套指标。
- 周/月从日线聚合，形成中和不完整周期带状态；策略信号只读已闭合可比周期，图表可显示形成中柱。缺交易日报价不补 K 线。
- 个股、主要指数与板块的普通图表可用顶层 `provisional_indicators={date,values,warmup_bars}` 展示周/月形成中的末柱。`date` 等于观察日及末柱报价日，`values` 仅含图表 MA/MACD/KDJ 数值，预热不足的值为 `null`。只基于当前行情代际、截至观察日的已发布且覆盖完整可比日线及相邻的完整周期种子计算。前端可用该末柱收盘预览 BOLL。字段缺失或为 `null` 时不补算；此字段不改 `bars`、周期完成状态或任何信号和研究冻结口径。
- `trading_day_distance={anchor_date,basis:"market_calendar",state:"available"|"unknown",reason}` 为图表自己的市场日历距离证据；`anchor_date`固定本图`as_of`，不是电脑当前日期。每根bar追加`trading_days_to_as_of:number|null`，计算区间为`(bar.date,as_of]`，同日为0。停牌、缺报价不减少市场日间隔，不按K线根数、自然日或工作日猜算；已知的后续日历不会越过本图观察日参与计数。日历缺失、日期无效、重复、无序、观察日不在已留存日历或读取期间行情代际变化时状态保持unknown且距离为null；单根报价日不在该日历时该根距离为null。
- 日K悬停提示和OHLC栏显示“距行情截止日 YYYY-MM-DD · N个交易日”。周/月以聚合柱`date`的末根实际报价日计距，标为“末根报价距行情截止日”，不将周/月柱数当交易日，也不改变形成中、完整周期和缺口状态。板块缓存图复用同一字段与本次已留存市场日历，读取不联网；新生成研究冻结图保存自己的距离证据，旧报告缺字段时前端显示待核验，不请求当前日历补写历史报告。该字段仅供展示，不参与选股、跟踪、回测或指标计算。
- 默认 `none` 原价；显式 forward 仅对已核验事件做观察日锚定的本地仿射变换。证据不足回退原价并说明；不是完整分红/股数收益账户。
- 默认 `quotes` 可按实际日报价连续显示指标；`market_sessions` 严格按市场日中断。两者不改变策略、跟踪或回测口径。
- `waves` 仅为延迟确认的价格转折/骨架候选，点满足确认时间不晚于 as_of；不保证确定艾略特浪，不作自动交易信号。
- 上证指数 `000001.SH` 的 `advancers` 为该日沪深可比样本上涨家数，不含北交所。配套 `breadth_temperature`、`breadth_coverage_pct`、`breadth_comparable`、`breadth_denominator` 和 `breadth_reason` 说明温度、可比率、可比家数、覆盖分母与缺口。周、月取该根最后一个实际报价日，不累加家数。
- `breadth_ice` 与市场情绪共用规则。来源、代际、日期、范围和计数通过核验，可比率至少 80% 时，沪深温度不高于 15 且上涨不足 500 家为 true，其余为 false。未能核验返回 null，保留原因。首个无相邻前日的报价、缺档或低覆盖不能标为冰点。
- `annotation_projection_evidence={version:"chart-annotation-projection-v1",available,start_date,end_date,snapshot_id,source:"published_corporate_actions",reason}` 只读说明本图所属发布代际、日行情起点至观察日的公司行动覆盖依据。仅 available 为真、来源与代际匹配、原锚处在该范围内，且复权事件逐项可核验时，允许将已保存旧锚水平线换算到本图锚展示；区间无新增行动时线价不变。未知、缺口、未来锚或范围不含旧锚均保留隐藏原因，不能据此声称完整公司行动历史。换算不改保存价格、原锚、提醒版本或既有事件证据。

图表前端的 BOLL 仅用于显示，不增加或重算上述接口的 MA/MACD/KDJ 字段：基于返回且口径相符的连续可比收盘计算20周期均值及上下2倍总体标准差（方差除以20）。独立副图用同一组返回 OHLC 画小蜡烛，上/中/下轨分别为红/青/绿，不再叠加额外收盘折线；缺 OHLC 不填造蜡烛，轨道不足20根或连续性重置仍为空。图下开关、偏好面板和已开启副图统一按成交量、BOLL、KDJ、MACD排序，指数广度随后；个股/指数原有显隐偏好和接口参数保持不变。研究冻结图复用相同呈现，只使用报告已留存的行情，不借切换副图请求当前行情。

收盘涨跌停通过 `limit_events` 与逐方向 `limit_event_coverage` 返回；日 bar 的状态和证据区分 confirmed/source_absent/unknown/conflict。正事件必须通过来源身份、日期及原始收盘核验，不按涨幅 9.9% 猜，不用炸板触价当收盘涨停。空池、隔离、错价不能证明 false。周/月只汇总确切日事件，不称整周/整月涨停；指数不适用个股标记。显式前复权只改变图上锚点，不改变原始事件日期和核验价格。

个股正式日K的 bar 可附 `limit_down_price_reference={price,rate_pct,previous_raw_close}`，数值为原价人民币元与百分比。严格前一市场交易日的有效未复权收盘价按当日可用的常规板块档位计算，应用分价取整与最小价差，须与同日未复权收盘和最低成交价精确一致。要求已核验上市日期且至少5个先前上市后市场日、当日无公司行动证据明确及无板况冲突。候选档位舍入歧义、当日明确特别处理或已有确证板况时省略该字段。来源池未收录或覆盖不足时可独立展示「跌?」，原事件状态、计数、策略与回测口径照常。仅日K提供，图表以当日显示低点放置标记。

个股成交日形态另外使用 `pattern_events/pattern_coverage`，日 bar 带 `pattern_events/pattern_status`，与收盘池状态分开；不会将地天板同时记为收盘跌停，也不新增选股、提醒或回测信号。原kind为 `earth_to_sky/one_price_limit_up/one_price_limit_down`，沿用basis `verified-source-close-pool-and-raw-ohlc-v1`；新增展示kind `broken_board/resealed_board`使用basis `verified-dated-close-pool-board-events-v1`。事件包含具体 `date/bar_date/snapshot_id/raw_ohlc/raw_low/raw_close/raw_volume/raw_price_basis:"none"/chart_price/sources/evidence`。状态分别为 confirmed、not_matched、unknown，指数为not_applicable；来源不足、身份或价格矛盾时不补猜。

- 一字涨停/跌停：当日有效成交量为正，未复权开高低收按人民币分精度全等，且同日同证券对应收盘池的所有正证据精确匹配原始收盘价。仅证明全天已成交价格相同，不能称全天封单未打开。
- 地天板：上述同日收盘涨停已确认，且有效最低成交触及派生跌停价。派生须有严格前一市场日的有效原始报价、已核验上市日期及至少5个先前上市后市场日、当日公司行动覆盖已知且无行动；用已确认涨停价唯一匹配5/10/20/30%对称档，按分四舍五入并应用最小一档价差，再计算跌停价。不按当前ST名称或证券代码推断历史涨幅档。无法唯一匹配、OHLC越界或前日缺数均unknown。`evidence.limit_band`明确标为派生参考价，并保存档位、前收、前交易日、上市日期、取整和公司行动依据，不冒充交易所直接提供的限价字段。
- 旧收盘事件证据只增加 `observed_prices/pattern_validation` 及可用的原始来源SHA元数据，原 `limit_*` 状态与数值不变。形态比旧收盘池核验的容差更严格，不接受一分钱差异。
- 周/月bar增加 `pattern_summary`（各类count/unknown_days及逐日统计范围），事件保留具体日；不画“整周一字板”。前复权仅改变图上位置，原始判定和日期保持不变。旧冻结研究图缺少这些字段时不推测、不请求当前行情回填。
- 炸板/回封：炸板只用指定日`reference.breakpool`或`pool_history[day].breakpool`的同证券原事件，并精确对账同日未复权有效成交收盘；最高价触及参考涨停价不构成证据。回封须独立确认同日收盘封板，且已核验来源`open_times`为明确正整数；缺失/非法/0与正数冲突不补猜。封板与炸板正向来源同时冲突时两种新标记保持unknown，不改变原涨跌停字段或任何策略定义。新kind沿原已加载图表窗口与as_of截止，不扩大历史采集；周/月仅聚合周期内具体日事件，复权只改变`chart_price`放置，证据仍用原价。
- 盘中/午评单股quote的已校验`quote`增`limit_up_state/limit_down_state/pattern_events/board_transition?`。同快照正向来源池与报价核验后才标“盘中炸板”；回封须同档`open_times>0`，或严格相邻且在本档前已可知的原SHA快照证明先炸后封。同档冲突或缺档不回填，单纯封板不等于回封，零成交不画事件。临时事件`basis=verified-intraday-snapshot-board-events-v1/is_intraday=true`，附原快照ID/SHA/实际采集时刻；`chart_price:null`由前端按临时K线当前显示口径放置。临时K不写正式日线或策略/跟踪/回测。
- `GET /instruments/{id}` 的 `pattern_as_of/pattern_date/pattern_events/pattern_status/pattern_coverage`仅核验观察日，与日K一致；无当日报价时pattern_date为空且不沿用最近报价日。头部不受悬停及日周月切换影响。图上沿用涨跌停标记开关，头部仍显示所选日期已确认形态。使用与规则详见[成交形态标记](../docs/个股成交形态标记.md)。

## 统一个股统计

个股及已留存大盘指数图表支持独立的个人水平线：`GET/POST /instruments/{id}/annotations`，`PATCH/DELETE /instruments/{id}/annotations/{annotation_id}`。价格、名称与颜色写入业务库，不修改来源K线、指标、策略或跟踪状态。每个标的最多64条；未复权水平线跨日/周/月共用，前复权水平线固定记录锚定日。切换价格口径时隐藏不相符的线；切换前复权锚时仅按上述同代际、有界覆盖证据换算展示，其余在管理列表保留隐藏原因，不能直接把原价水平线画到复权价格轴上。指数仅使用原始点位，`alert_modes=[]/auto_watchlist=false`；服务层和SQLite约束共同禁止其进入个股提醒，规则消费显式排除指数。板块图不使用此个股/大盘入口。

`POST /instruments/{id}/annotations/recommendations` 由用户手动计算本地支撑压力候选，不联网、不创建任务、不写行情或业务标记。参数为 `{period:"D"|"W"|"M",as_of?,price_basis:"none"|"forward",lookback:20..240,snapshot_id?}`；默认D/120根/已发布尾日/未复权，UI使用当前图表周期、观察日、实际口径及代际。需要已发布范围内的交易日，版本变化返回409，前复权不能暗中降级。仅读取所选证券的已发布日价，周/月聚合为完整周期；不会计算或读取全市场广度、策略或未来价格。算法 `confirmed-pivot-cluster-v1` 使用左右各2根完整且连续报价确认严格高低分型，再将同侧最大跨度0.8%内的价位取算术均价；相对观察日最近已发布日收盘分别保留最近的至多3条支撑和3条压力（reference_date明确日报价日期，周/月未完成柱不参与分型确认）。日线缺报价、周/月缺周期或未完成周期阻断确认，未复权公司行动重新起算可比区间，个股公司行动覆盖未知时不生成可比候选。无候选返回明确reason，不编造点位。

预览返回冻结的 `parameters/preview_id`、`reference_price/reference_date/window_start/window_end/observed_bars/complete_bars/algorithm/pivot_wing/cluster_pct/notice/reason` 和 `items`。每项包含 `candidate_id/line_type/price/distance_pct/touches/last_pivot_date/confirmed_on/evidence/price_basis/anchor_date/origin/saved`，evidence逐项保留分型日期、价格及右侧确认日期。`POST .../recommendations/save` 接受 `{parameters,preview_id,candidate_ids}`（1至6项），服务端按冻结上下文重算并校验后短事务原子保存；`origin_key`幂等，不覆盖手工线或已修改的自动线。返回 `created/reused/total_saved/alerts_enabled:false`。保存仍使用普通annotation，但默认不启用提醒或自动自选。`origin`持久化算法、原候选价、观察日、周期、来源行情snapshot_id、窗口及分型证据；后续手动改价或类型标记 `manual_override:true`，不抹去来源。重算只改变临时预览，刷新后已保存线仍在，预览不跨证券/周期/观察日/代际沿用。

`GET /instruments/{id}?as_of=` 是搜索、盘面榜单、行业题材成员、自选、策略和跟踪共同使用的详情入口，图表偏好共用同一个股存储键，调用入口不提供另一套题材或报价。头部从该详情的真实未复权日收盘及实际报价日期读取，明确非实时；悬停历史K线或切换周/月不改变头部日收盘。观察日无报价时应标明最近实际报价日期或保持未知，不能将旧报价冒充当日成交。行情摘要仍由下述 summary 接口按观察日核验。

详情新增 `current_topics/current_industries/current_topics_observed_date/current_topics_scope`。分类项为 `{topic_id,name,kind,source_observed_date,members_complete,origin,manual_override,provider_member}`，与自选列表共用当前本地题材目录和人工增删语义；`current_topics_observed_date` 是当前业务关系有效日，每个来源采集日另列。无论图表回看哪天，该组都明确标为“当前归属”，不能当作历史成员、当日主线或上涨原因。原 `topics` 仍按详情观察日可用性返回，历史缺档不回填当前分类。此分类读取只读SQLite和本地来源目录，不读worker活动DuckDB、不联网、不创建研究/策略/跟踪；人工修改下次读取生效，不跟随行情缓存固化。空数组只表示暂无已知正归属。`GET /stock-topic-memberships/{instrument_id}`返回同组字段及证券ID，供详情手动补充后轻量刷新，不读历史报价。详情“补充题材”复用`POST /topic-members/associate`原子追加已有归属；新建使用`POST /topics`携带单股instrument_ids同事务创建与关联，失败不留下半成品。新建题材和人工加入均明确标记人工来源，当前业务日生效，不回填历史。

`GET /instruments/{id}/summary?as_of=` 仅适用于已留存股票，不用于指数/板块。返回身份、`board/board_label/as_of/data_date/quote_date/snapshot_id/quote_available/close` 及：

| 字段 | 含义 |
| --- | --- |
| `change_pct` | 观察日收盘相对精确前一市场交易日收盘的涨幅，与未复权日K的严格日比较算法相同；无可比价格或公司行动证据时为 null |
| `change_pct_date` / `change_pct_previous_date` | 本次涨幅对应的观察日 / 前一市场交易日；前一交易日未留存时后者为 null |
| `return_ytd_pct` | 上年末已核验最后交易日为基准的年内收益；不能用年初首根代替 |
| `change_30d_pct` / `return_30d_pct` | 精确 T/T−30 市场交易日收益，不能改成最近 31 条报价 |
| `return_mtd_pct` | 以上月末为基准的本月收益，与 30 日收益不同 |
| `limit_up_30d` / `limit_up_30d_observed` | 截至观察日（含）最近 30 个市场交易日逐日核验的收盘涨停次数 / 已确认下界。按原始收盘和留存来源池对账，同日去重，跨年不重置。任一天未知、冲突或不足 30 天时主值为 null，仅保留下界，覆盖见 `limit_up_30d_coverage`。板块成分股与题材联合查股同口径，按主值排序，缺失置后 |
| `limit_up_ytd` / `limit_up_ytd_observed` | 完整年内次数 / 已确认下界；不足时主值 null |
| `last_limit_up_date` / `sessions_since_limit_up` | 最近已确认事件日期及交易日距离；当日距离为 0 |
| `last_limit_up_complete` | 事件后缀证据是否足以确认确为最近；不是历史从未涨停声明 |

当日涨幅另有 `change_pct_reason`，缺观察日报价、前一市场交易日报价、公司行动覆盖，或观察日存在未复权公司行动时保持未知；不改用更早的可见报价，不随图表周/月切换改变为周期涨幅。其余各组另有 reason/coverage。近30交易日和年内收益保留原始市场交易日端点；端点核实为全日停牌时，最多向前核对20个交易日，连续停牌均有证明才沿用停牌前实际成交的收盘价。成功沿用时，coverage 额外提供 `start_price_date/end_price_date` 与 `start_suspension/end_suspension`，当日行情仍保持原状态。公司行动不可比、报价与停牌冲突、重复报价或缺口未核实时，收益保持未知。月内收益、周月K和严格交易信号维持原口径。次数只统计不晚于观察日的原始收盘核验事件。兼容别名 `annual_return_pct/annual_limit_up_count/latest_limit_up_date` 等不改变语义。成员与个股详情复用同一统计服务，无 N+1 来源请求。

个股摘要与当前、历史成分股行在观察日已有全天停牌证据且无实际成交时返回 `suspension`。当日收盘、涨幅与报价日期为空，`quote_available=false`。近30交易日或年内涨幅使用了停牌前收盘时，界面显示相应端点的实际收盘日期。

## 板块 K 线与成员

- `GET /market/sector-chart?topic_code=&date=&period=D|W|M` 返回通用 chart shape 加 `available/task/unavailable_reason`。已缓存且核验通过的板块行情支持 `automatic_trendlines`，按指定来源代码的指数点位计算，独立于历史成员可用性。周/月只使用完整可比的柱。未缓存时 bars 为空，读取不联网。
- 板块看图弹窗按来源代码、观察日和所选周期持有一次读取结果。图表、工具、缓存状态和重试共用此结果。切换或刷新不沿用原日线响应，不附加个股复权和连续报价选项。较早请求即使后返回也不能覆盖新选择。独立午评图及冻结研究图保留各自的读取边界。
- 展示前核对 `instrument.instrument_id/kind`、来源代码、`as_of`、`period`、非空 `snapshot_id` 与 `price_basis=none`。K 线须有序且处于计划窗口内，末根日期须等于观察日。较晚缓存须已按观察日截取并标明 `projected_from_later_cache`。错配只允许重新读取，不回退其他日期、标的或个股接口。未收完周月可以预览，区间测量端点只取已完成且覆盖完整的报价。
- `coverage.requested_start/requested_end` 和 `coverage.start/end` 分别描述计划日行情窗口与实际日行情首尾。日、周、月共用该日行情覆盖，缺日及量额未知分别读取 `missing_count/missing_dates`、`volume_unknown_count`、`amount_unknown_count`，缺少统计时保留未知。指标预热另看 `indicator_gaps`。成员档案、个股事件和市场广度均不作为板块点位的前置条件。
- `POST /market/sector-chart/jobs {topic_code,date?,request_key?}` 手动加载单板块；返回标准任务或 `{cache_hit:true}`，随后重读 GET。只加载该来源代码，不扫描全库。
- 历史缓存须先复验原始全段与 SHA，再按目标日截断重算聚合和指标；不得从未来已聚合结果切片。板块是原始指数点位，不做个股复权/涨跌停标记。
- 新手动盘后增量额外冻结 `sector_tail_request_policy_version=sector-tail-pacing-v2`，沿父任务传给板块增量子任务，并进入批次 `request_signature`；逐板来源窗口、身份、缓存签名与来源SHA不因节奏变化而改变。旧父/子任务缺省该字段，恢复、重试与后续创建子任务仍沿用旧节奏，不自动补版本。首次全库、单板块加载、主行情和盘面补充不启用该策略。
- 新节奏在唯一worker中保持串行，同批次扶摇历史指数端点的所有实际HTTP发起至少相隔0.6秒；最多800个逻辑请求，每个逻辑请求仍最多3次传输尝试。HTTP 401/403/429 或业务2001/2003/4001立即停止新增请求，不连续重试；后续缓存仍复验，未请求及失败各自保留。其他暂时错误保留有限退避；节奏等待与退避期间检查暂停、取消和代际guard，作用域退出还原默认策略。旧任务保持来源请求完成后1.2秒间隔。
- 新批次报告保留 `sector_tail_request_policy_version`，coverage增加 `request_policy_version/request_interval_seconds/request_interval_anchor/maximum_inflight/provider_transport_attempts`；状态读取兼容新旧签名，仅读小清单。此为0.1.9新增契约；短来源样本不构成710板块整链耗时承诺。
- `GET /sectors/{topic_code}/members?as_of=&membership_scope=latest|historical` 无需跟踪轮次。latest 仅用当前业务日报价，显示真实成员采集日；historical 严格查历史留存。无档保持未知，不按名称猜成员。
- 成员返回 `membership_as_of/quote_as_of/members_complete`、board 和上述收益/事件字段；`stock_entry_baseline=null`。展开成员不会创建个股跟踪，也不会把板块入池点位套给股票。

盘面成分股随选定日期读取。最新已发布日且来源代码明确时调用 `membership_scope=latest`，并传同日 `as_of`，防止并发发布后混用报价。较早日期调用所选日的历史成员接口，缺档保留未知。成员采集日与行情日分别展示，股票K线导航使用返回的 `quote_as_of`。当前成员需要明确来源代码或已核验唯一代理身份，不能按名称猜测；切换不联网、不排队、不补写历史。完整初始化只采集当时的当前成员，不补造五年成员变迁；日增量沿用成员和原采集日，完整成员更新仍需用户手动刷新。使用说明见[板块行情与成员档案](../docs/板块行情与成员档案.md)。

精确字段与校验入口见[平台路由](../backend/app/routers/platform.py)、[工作区路由](../backend/app/routers/workspace.py)及[市场服务](../backend/app/services/market_service.py)。

## 报价缺口的显式来源核验

`GET /data/quote-gap-source` 只读当前本地核验计划与已保存的小摘要，返回 `available/plan_id/diagnosis_id/snapshot_id/stock_count/missing_sessions/is_current/stale/evidence`。页面只展示当前证据并核对本地计划与诊断编号。`evidence` 包括计划与已处理股票数（含失败）、失败数、逐缺口核验日数、来源未返回报价数、发现可补实际报价数、重叠报价差异数、时间、任务ID；不查询远端、不扫描全部日K、不修改快照质量。

`POST /data/quote-gap-source {plan_id,request_key?,instrument_ids?}` 显式创建 `source_check / quote_gap_source_check` 任务。省略股票范围则核验当前报告全部缺口股票，提供时只能选择该报告中的股票。计划冻结行情代际、身份版本、本地诊断ID和凭据版本；变更后旧任务不继续提交。请求只覆盖含缺口的短日期窗口，保留上下文报价作对照，严格验证股票、原始日K口径、OHLCV和量额。逐股原始响应与SHA验收后可幂等恢复，暂停/取消及旧租约阻止提交；失败保持待核验。

完整本地核验视图在同一 `source_signature/snapshot_id/diagnosis_id` 下将已保存证据附到每段 `source_verification`，不改写原本地核验文件。状态区分 `source_no_quote/local_missing/partial/failed`，附本次未返回与有效返回日期、响应证据与下一步。`source_no_quote` 只说明本次来源未返回该日报价，不证明停牌；`local_missing` 只表明有可进入单独发布核验的实际报价。此操作不修改当前不可变Parquet、不填造停牌K线，也不把出现率伪报为100%。

## 图表高低涨幅（0.1.6）

个股、指数与板块图表的bars新增`chart_high_change_pct`、`chart_low_change_pct`、各自的`_reason`、`chart_extreme_change_period`和`chart_extreme_change_reference_date`。使用同图价格口径及同锚前收，值为百分数；价格继续独立保留。日为严格前一市场交易日，周/月为前一完整可比周期。形成中或缺口不可比返回null及原因；旧冻结图未带字段不由前端猜算。该生成由`include_chart_extremes`图表开关启用，原选股`intraday_high_change_pct`及默认指标输出保持原契约。

### 涨幅榜未排名范围

`GET /market/gainers` 新增 `rank_state=all|unranked`，默认all。unranked不能同时传top_n，其他页面不得使用该范围。summary含available_unranked_total、available_ranked_total、rank_scope_total、rank_state。未排名行保留真实报价与原因，rank及无法核验的收益为null。前端默认前100名，输入搜索时不传top_n，以便在全市场发现含未排名的证券；清空搜索恢复所选榜单范围。

最新公开页面的可选 `classification_reference`、固定前1000统计和 AI 日期边界见[涨幅榜分布契约](gainers-distribution-v1.md)。

收益期间仍使用市场交易日T/T−30。任一端点须经留存证据核实为全天停牌，才可跨过连续已证实的停牌日，向前最多20个市场交易日取唯一正成交的实际收盘。盘面日停牌显示`return_30d_observation_suspended=true`且当日涨跌幅为空；由停牌前收盘计算的收益带`return_30d_quality='verified_suspension_endpoints'`及`return_30d_start_quote_date/end_quote_date`。停牌前收盘不写成所选日K线，普通缺档、证据冲突、超出范围或公司行动无法核验时仍保留未排名。仅对证据覆盖端点的证券追加有界批读，不改变策略、跟踪及回测。

手动水平线新增默认色：support=green、resistance=red、reference=violet。客户端仅提供这三种新选择；原blue/amber仍兼容保存、读取和渲染，编辑类型或主动选色才改变已有颜色。配色不改变原价、锚、提醒规则或事件证据。

## 龙虎榜与买卖席位（0.1.11）

以下路径沿用 `/api/v1` 前缀。盘面共享观察日，不创建实时轮询或自动日更任务。

- `GET /market/dragon-tiger?date=YYYY-MM-DD` 只读取本地小索引和所选日不可变对象，一次返回该日三类榜；省略日期为当前最新已发布行情日。返回 `date/snapshot_id/collection_snapshot_id/state/availability/boards/labels/coverage/warnings`，有留存时同时返回逐日对象的 `day_record_sha256`。`state=ready|partial|unknown`；`availability.available=false`、原因和空boards表示未留存或校验失败，不能当成真实零上榜。读接口不联网、不读取凭据、不打开worker正在写入的DuckDB。
- `boards.all/org` 为 `{items,source_count,source_stock_count,state,source,date,source_concepts_basis}`；`boards.hot_money.items` 为 `[{name,rows:[stockRow]}]`。`source_count/source_stock_count` 原样保留来源统计，不用规范代码缺失把不同标的合并。all/org仍核验count等于实际股票区间行数；hot_money的count为上游统计，真实响应中不一定等于标签展开行数，stock_count也不能当标签内股票去重数，二者对应口径尚未核验，禁止据差额推断具体漏股或补造记录。新增 `source_count_basis/source_stock_count_basis/statistics_state`；hot为unverified并带partial状态和warnings。实际返回的 `observed_label_count/observed_label_row_count/observed_stock_count/observed_stock_range_count` 分别报告标签数、标签行数、按来源代码去重股数与股×区间数（包含未匹配A股名录的原始标的）；展示可用A股数量由前端按已核验instrument_id与区间另算。`labels` 提供名称及 `stock_count_by_range:{"1":n,"3":n}`，范围分开，不加总。
- `stockRow` 含 `instrument_id/code/name/source_instrument_id/identity_state/identity_reason/range_days/source_range_days/range_state/range_reason/change_pct/buy_value/sell_value/net_value/org_net_value/hot_money_net_value/label_net_value/label_name/source_concepts/source_concepts_basis/source_limit_reason/source/date`；机构买卖数在来源提供时另有 `org_buy_num/org_sell_num`。`source_range_days`保留来源明确正整数区间；1/3映射为可展示range_days，其它合法区间（例如严重异常期间10日）为range_days=null、range_state=excluded，并在board.excluded_range_row_count及warnings说明；缺失、非整数或非正数仍拒绝。去重键与observed_stock_range_count使用原source_range_days，不能把同股10/30日投影null后合并；非1/3行不进入两个榜的筛选、汇总和导航。金额为人民币元，`change_pct` 已是百分数（如2.3表示2.3%），前端不得再乘100。来源概念资料不证明指定日历史成员，不能当作历史涨停主因；`source_limit_reason` 也不是龙虎榜披露原因。
- `instrument_id=null` 表示未匹配本地已核验A股名录，保留原始六位代码、名称及原因，主A股统计不得计入；名称、前缀或空标准代码不用于猜测身份。单日 `range_days=1` 与三日累计 `range_days=3` 独立筛选，窗口累计不能混加重叠三日榜。全部记录按日一次返回，前端对当前筛选全量排序后分页；名称、涨幅、净额等可排序，unknown始终末尾；K线上下只导航基于筛选后去重的全部股票，跨分页，不限当前页。
- 游资未选标签时，前端按股票和区间去重，以股票榜单净额展示，保留全部关联标签；选标签时才使用对应 `label_net_value`。再点同一标签取消。不得把多标签中的股票总买卖额重复累计，也不把机构与游资凑成互斥总额。

`GET /market/dragon-tiger/search?date=YYYY-MM-DD&query=…&archive_sha256=…` 从所选日同一对象匹配榜单。搜索词必填，最多100字符。匹配留存股票名称、代码、拼音、首字母、近似名称、来源概念和标签，以及按披露原原因核验为单日或三日的买卖席位名称。返回 `date/query/snapshot_id/day_record_sha256/available/matches`，`matches` 按全部榜、机构榜、游资榜分组，含 `instrument_id/range_days/label_name/stock_match/seat_matches`。席位证据每方向最多一条，含实际名称、方向和披露 `record_id`。榜单缺档时返回 `available=false` 和原因，前端保留未知。可选的 `archive_sha256` 若与所选日实际留存不同则返回409，前端按日期、搜索词和逐日对象SHA确认结果；无跨日、跨披露范围或逐股外部请求。

`GET /market/dragon-tiger/{instrument_id}?date=YYYY-MM-DD&range_days=1|3` 返回 `date/snapshot_id/instrument_id/name/range_days/state/records/availability/warnings`。标的必须在已核验A股名录，不能利用通用instrument fallback将未知代码标成股票。`records` 保留同股同日多条披露原因，每项有 `record_id/reason/range_days/range_evidence/summary/buy/sell/source/reconciliation/coverage`。`summary` 的 `buy_value/sell_value/net_value` 是该条公开披露记录的来源汇总，与扶摇股票区间汇总分别留证；差异在 `reconciliation` 显示，不凑平。点击股票展开席位并定位；多原因按record_id选择。

席位先识别“严重异常期间”等累计范围，再识别明确连续三个交易日与普通单日原因，不能因累计原因内出现“日收盘价格”误当日榜。未能确认1/3的披露保留在本地periods.unknown，原原因、CHANGE_TYPE、日期、买卖席位及金额均留存，不从来源后缀猜区间、不跨范围对账。当前席位接口不新增其它区间Tab；若股票仅有累计或其它范围，返回空records、partial及明确reason，另有unclassified_record_count。coverage.unclassified_disclosures/excluded_source_period_rows披露该日未分类原因与来源其它范围行数。

每方向行含 `name/source_id/buy/sell/net/raw_net/amounts_complete/rank/source`。买方按实际买入额、卖方按实际卖出额降序，不按名称或通用机构代码0合并；同一席位可同时出现在买卖榜，两表不能简单相加。全日来源分页总数验证完成后，按实际0至5行展示，不补造不足五行；某披露汇总的两方向均未取得任何席位时，该批次不能标为完整。对手方向未披露的金额为null，可核对净额也为null；即使来源NET字段将缺失方向按零计算，仍只将它留在 `raw_net`，不将其当作真实可核验净买额。所有已知买卖净额按元对账。

源内金额冲突采用同一规则：扶摇股票行、公开披露summary及买卖席位行的买卖与来源公布净额均已知但差额超过0.011元时，保留原始buy/sell，展示net_value或net为null，并分别在raw_net_value或raw_net保留公布净额；amount_check=conflict、amount_check_evidence包含精确十进制字符串buy_minus_sell_minus_reported_net/unit=CNY/tolerance=0.011。不得扩大容差、把净额补0或重算冒充来源值；买卖负数、非有限金额、错日期和错类型仍拒绝。冲突仅令相关字段未知并追加warning，不拖累其它明确记录或整日响应留存。board.amount_conflict_row_count与席位coverage.conflicting_amount_rows/conflicting_amount_summaries独立计数，不把冲突行混同对手方向未披露行。summary因此另含raw_net_value/amount_check/amount_check_evidence；前端展示其可用字段与冲突说明，不把原始冲突net当可信净买额。

`POST /market/dragon-tiger/jobs {date?,request_key?,backfill?:boolean}` 显式创建标准 `source_check/dragon_tiger` 任务，返回含 `task_id/job_id` 的标准任务视图，可通过 `/tasks/{task_id}` 查看、暂停、取消与手动恢复。默认backfill=true，冻结当前最新已发布行情日、本地实际市场日历最近30个交易日（含锚日）、行情代际和 `dragon_tiger_policy=dragon-tiger-v1`；backfill=false只取当日。历史观察日不允许另建更早锚或触发清理，须切到最新行情日。旧盘面补充成功回执不阻止此独立入口。相同request_key幂等，完整成功范围拒绝重复采集；窗口有缺口时允许手动补齐。页面读取和恢复服务本身不创建取数任务。

`coverage` 含 `anchor_date/retained_dates/expected_dates/missing_dates/retained_trading_days/complete/can_backfill/available/state/reason/failures/latest_market_date`。complete只表示窗口内逐日六类响应已留存并通过其可验证的日期、类型和数据校验，不证明上游统计口径或未披露字段完整；reason明确“响应已留存，来源统计与未披露字段仍可能未知”，不能将游资count恰好等于展开行数当作完整性证明。expected_dates按最新已发布市场日历取30日，失败不使用更早日期凑满；anchor_date仅由成功验收发布的龙虎榜日推进。新首次初始化链冻结backfill=true，新盘后增量链和新手动盘面补充冻结backfill=false，marker经题材与板块K线链传至唯一worker补充阶段；旧冻结任务无marker则完全不增加龙虎榜范围。独立补齐任务固定具体日期数组，执行时行情代际变化须重新核验，不自动改计划。

0.1.11已接受的逐日CAS读取时对hot统计及席位范围做只读投影：从已有items.rows计算observed、统一标未核验并追加warning；席位按已留存原reason重新分类，发生范围更正时附previous_normalized_range_days/range_projection_basis，累计原因不再留在单日榜。不改旧文件、来源SHA或已冻结任务，不联网重抓。组件复用仍按当前adapter核验原响应。

唯一worker按日期采集扶摇all/org/hot_money及东方财富买方、卖方、披露汇总全日报表，使用有界连接复用、分页和重试，不逐股打开时联网。实际来源日期不等于请求日不能验收；来源明确的空集与失败分开，缺口保持unknown。hot来源统计口径未知不会阻断有效标签及其它榜/席位留存；若hot真正请求失败、日期/类型错误或行金额等强校验失败，本版仍将当日视作未完成，已验证all/org等组件保留为可恢复CAS，后续显式补齐复用组件重试，不标成完整后永久跳过，也不伪造hot空列表。每个已验收日期保存独立不可变CAS及全部来源SHA，只用小索引定位该日。新日验收并发布后，才按最新成功龙虎榜日的30个市场交易日窗口清理；失败不先删旧资料、不推进清理锚。窗口内已取得组件可幂等复用，显式暂停/取消不自动继续。此清理仅限龙虎榜命名空间，不触及五年K线、其他补充250日或策略、自选、跟踪。

补齐时，若未验收日的东方财富买方、卖方及披露汇总三份缓存均通过各自校验，但披露记录集合无法匹配，worker 会同批重新取三份公开报表一次。新三份报表通过原有校验和记录集合核对后才一起绑定到当天归档；核对仍失败时保留缺口、原组件和已验收日。已验收日期与有效扶摇组件继续复用。

标准backup/restore包含龙虎榜head→CAS索引→逐日对象→来源对象闭包，以及六类可恢复组件指针；文件SHA、内容身份、日期、版本与稳定引用均核验。备份不遍历全历史CAS目录，恢复除文件清单外再检查来源依赖闭包。主密钥仍外置，原始响应、真实验收截图和运行数据不进入公开Git提交。

## 盘中观察快照

板块成分单股没有当日可核验报价、且同日有明确全天停牌证据时返回 `trading_status='suspended'` 及 `suspension`（日期范围、证券、来源和链接），当日行情字段保持空。午评和竞价提供同日 `stock_suspensions` 投影，午评成分明细逐行附 `suspension`；源行情快照及 SHA 保持不变。有真实成交的证券不标为停牌。唯一 worker 在已授权的新竞价、午评或盘中快照留存后，同日有界读取一次公开停复牌表并保留原始回执与摘要；旧冻结任务、普通 GET 不联网。来源日期区间、证券代码或全天时间不能核验时继续显示未知。

- `GET /api/v1/market/intraday?date=YYYY-MM-DD`只读本地，返回日期、当前时段及手动采集是否可用、最近任务、小型时段目录和当日已留存榜单。未留存的时段不会取数或回填。
- 盘中观察返回北京时间 `now`、`session_state=trading|non_trading|unverified` 和 `latest_observed_date`（另一个实际留存盘中快照的最近日期，缺失为 null）。盘中、竞价、午评的日期状态只取已留存快照或原本地扶摇交易日历回执，未覆盖或冲突时为 `unverified`。页面按服务器时间展示提交窗口，跳转最近留存日须由用户点击。
- 可选 `view=timeline` 保留原控制状态，返回 `rotation_columns`、轻量 `snapshots/anchors`（各档 `rotation_rows` 为同行列数组，保留全板块及相邻档比较证据）和 `initial_slot`。默认选中档随首屏返回；其他档按 `GET /market/intraday/slot?date=…&slot=…&snapshot_id=…` 读取。后者与 `initial_slot` 共用 `{date,slot,snapshot_id,snapshot,brief}`，日期/时段/身份不符返回 409。原默认 full 继续支持旧客户端与 AI。
- 午评可选 `GET /market/noon?date=…&view=overview` 保留采集状态、来源和工作台，`snapshot.payload` 仅含页面首屏所需字段。滚动到股票样本表时读取 `GET /market/noon/stock-samples?date=…&snapshot_id=…&content_sha256=…`，返回绑定的 `{date,snapshot_id,content_sha256,items}`；日期、身份或正文 SHA 不符返回 409，重新读取概览，不能混用新旧样本。原默认 full 不变。历史预取保留对应 view，不在后台另取完整大响应。
- `noon_scheduled_at` 是北京时间 `HH:MM` 的午评自动采集计划时刻。有当日计划回执时优先读取回执（`noon_schedule_source=recorded`），否则仅今天且启用时读取配置（`configuration`）。历史没有回执时留空；该字段与实际采集时间、午间收盘时刻独立。
- `POST /api/v1/market/intraday/jobs`只接受`date`和`request_key`。新建 v7 使用北京时间 09:35、09:45、10:00、10:30、11:00、13:30、14:00、14:30 八个时点。`0935` 为“开盘观察”，`0945` 为“早盘跟踪”，各自创建窗口为 `[09:35,09:36)` 和 `[09:45,09:46)`，采集窗口为 `[09:35,09:38)` 和 `[09:45,09:48)`。原六档仍在第一分钟创建、三分钟内采集。手动与自动共享按日期/slot唯一名额。v6保留含09:35的七档，v5保留原六档，v1–v4仍使用各自原`opening/morning/afternoon/late`长窗口。版本与窗口显式匹配，未知版本拒绝，旧任务按原冻结范围执行。新档只使用本窗口实际采集。已有旧日期仅展示原计划与真实快照。
- `GET/PUT /api/v1/market/intraday/automation`读写独立开关，PUT 接收`enabled`与`expected_revision`。启用后唯一 worker 在既有自动任务之后检查，使用独立的已核验交易日回执。响应附带只读 `calendar_receipt`，含北京时间 `today`、可核验的回执日与来源、`state=trading|non_trading|checking|failed|previous|unknown`。只有当日可信日历覆盖当天才判断开市或休市，旧回执不证明今天。读取不会发起日历请求、写入授权或创建任务。备份恢复默认关闭该开关。
- v7自动计划只在八档各自第一分钟、已核验交易日、业务无锁、主行情已发布且唯一worker空闲时创建；新增0945复用相同幂等规则、日历回执、来源预算和任务停止守卫。显式暂停/取消仍占据原时点名额，不自动重建或继续；过窗不补造。竞价、午评及盘后原计划和开关不变。GET配置、历史、成员、简报和AI工具只读，不触发新一轮取数。
- GET 盘中观察补充`briefs`和`anchors`。每份简报绑定截至所选时点已知的事实编号、来源及缺档时点。收盘使用已正式发布的同日快照。模型选择事实编号；数值由后端渲染，本机模型失败时返回已核验事实。
- 新计划的累计简报顺序为 `auction(09:25)→0935→0945→1000→1030→1100→noon→1330→1400→1430→close`，保留竞价原证据。档位缺失、晚收或晚发布时按目标时点标缺档，正文、ID、SHA及完成时间均可核验才产生该段。v7 的0945以0935为相邻基准，1000以0945为基准，缺档时保留未知。旧快照按原版投影，v6 的1000沿用0935，v5原冻结比较输入保持原样。
- AI `read_intraday_data`样本保留同档核验的`limit_down_state/board_transition`、上市板块及最多一行业/两题材（名单日单列），不把缺证据当正常或0；方向返回上涨占比分母、覆盖状态以及`breadth_reason/broken_count_reason`。原`query`可查完整已留存指数报价，计算仅限匹配方向及原短榜；成员证明从所选只读SQLite发布锚点与原代际reference/分片SHA核验，不接当前head。每次请求复用原成员证明与同档报价索引，不设跨轮缓存，不调用完整页面API。股票/方向条数保持原预算，单档10KiB、各档摘要3KiB、工具总24KiB；超预算先整条省略可选样本并提供`omitted_for_budget`，保留时段、计数、日期和unknown，不截断JSON。
- AI `read_market_data {date,section:noon}`自动形成同一只读恢复源、同一天的竞价→0935→0945（适用日期）→1000→1030→1100→午评前缀。`summary.noon_context.cutoff_at`为原午评实际`collected_end_at`，`phases`列明每档状态；盘中档自身SHA、日期、版本窗口和`finished_at_ms≤cutoff`均须核验，午评后才完成的旧时段不补入。缺午评正文/权限/截止时点不借其他资料；旧午评缺上午档时保留缺失说明。证据按时序独立返回原source ID/SHA，`source_bindings.noon_morning`保存上午绑定；不读取下午/收盘行情、不跟当前head、不触发采集或付费模型。每轮工具调用重新核验实际来源及同一午评截止，不沿用上一轮结果缓存，累计结果继续不超过24KiB。
- AI `read_market_data {date,section:close}`自动串联同一只读恢复源的原竞价、截至15:00已完成留存的当日计划内盘中观察、原午评及正式收盘；`summary.close_context`提供`cutoff_at/published_at/phases`，0935等旧日缺档、15:00后才完成的盘中档明确缺失，不补入后续资料。新增`closing_pools_brief`从有界已存close简报锚点定位其原正式代际，直接核验两日月Parquet、原来源池、公司行动及manifest/reference SHA；不调用完整盘面页面、不用当前代际替换。`pools.limit_up/limit_break/limit_down`分别提供核验状态/家数、最多3只原股样本及省略数，另有高度摘要与严格14:30→close变化计数；缺14:30仅变化未知，原收盘池仍保留。`source_bindings.closing_pools`保留原代际、正文/参考/月行情/公司行动SHA与真实发布时间，`close_intraday`保留盘中来源；无原锚点或来源损坏、日期/AI权限不符时保持unknown。该收盘证据数据≤2304字节，超预算只整条省略可选股样本并明确标记，不能拿截断名单推称全池；原午间至收盘交集证据独立保留。
- AI板况组的`classification`按两档原池与实际报价交叉核验后的完整已确认变化代码集合统计，再返回最多3项行业/概念top及`total/classified/missing/state`；不以服务32行或AI3股样本估算占比。概念可重叠，`missing`表示缺原归属证据，不等于无行业/题材。30日/年内收益、最近涨停和一年次数不属于盘中快照，当前轻量工具返回`historical_metrics_state=not_in_snapshot`及说明，不临时读取当前年度行情或伪称已支持。
- 午评/全天累计仍受24KiB上限：先整条省略可选股票/方向/指数样本并记录省略，再可省略与证据正文重复的metric目录项（数字仍留在证据），不删除已知时段。必要时使用`summary.phase_fact_columns`共享列名，逐档`values/rows`无损保存原数值、状态和null，单位见`fact_units`、日期继承顶层`date`；同一原成员证明放入`source_bindings.member_reference_sources`并由`member_reference_ref`引用，相邻已列档可用`source_slot_ref`引用原ID/SHA。`compact_phase_note`解释该格式；只压缩重复字段名/来源，不截断JSON或填零。必要来源和计数仍放不下时返回明确容量错误，提示逐档读取，不能静默丢掉尾盘或正式收盘。
- 收盘锚点的梯队与炸板明细在GET中按原`anchor.id`正式代际只读恢复：`intraday_close.closing_data`仅核验该代际manifest/reference、所选日及严格前日月行情对象SHA和公司行动，来源池事件价须匹配同日未复权正成交量收盘；不读当前head补旧日。`ladder.groups`与`broken_board.items`恢复有界原名单，缺高度保留`board_count:null/label:高度待核验`，原零高度不视首板；有完整空池回执才给0，缺失为unknown，交叉池冲突样本排除。`source_binding`含原代际ID、manifest/reference/月行情/公司行动SHA及真实发布时刻，收盘15:00是行情所属时点，采集/发布仍分别留证。`board_changes`支持严格14:30→close同来源对照，沿用五类定义与32只详情上限；旧14:30无跌停池或炸板样本不全仍unknown/下界，不从缺席推断开板。只读2MiB临时板况投影的SHA另记`projection_sha256`，不冒充原source SHA；不回写旧brief/body、capture或扩大原384KiB归档预算，不新增表/网络/采集任务，也不改变策略/跟踪/回测的日线事件定义。
- 简报读接口额外提供`brief.sections`，按该简报时点的实际可知截止时间返回累计时段前缀，且逐档匹配原`evidence.source_id/collected_end_at`；同slot替换身份、晚收或原简报未使用的资料不补入。每请求复用同来源段落计算：`slot/label/status/summary/highlights/comparison_note?/source_bindings`。每段最多8条重点：当前领涨2方向、严格相邻档相对走强/回落各2方向、封板及炸板各1条；每方向/条目最多2只已核实代表股，原`body/context/evidence`与已存正文不改。方向比较要求同日、同代码/类型/来源、人民币未复权、相同前收且价幅对账；指数真实价格不因缺成员消失，但无原成员凭证不填代表股或封板家数。板块封板增减另需同成员SHA、名单完整且两档池完整；部分池只能陈述下界，不相减。很小的正涨幅回落表述为“涨幅小幅收窄”，高度未知只称封板，不猜首板。午评段的`label`及比较文字取原自动计划回执时间，无回执只显示“午评”，不改原正文时间。封板段另可附`current_sector_counts`（`sector_id/name/kind/count/state`），从当前原轮动投影中优先窄行业、再具体题材列最多3项，宽口径成员超过300只的属性方向不参与此小排名，部分计数显示下界；不称全市场最多。封板/炸板段可附`topic_counts/listed_stock_count/classified_stock_count`，仅统计本段变化组已列名单中的原冻结行业/题材（最多3项），同股同标签去重，概念可重叠，不能把截取样本说成全池分布。`highlights`含`id/kind/text/sector_id?/stock_ids/stocks`及对应原数值；`kind`为`leading/strengthening/weakening/sealed/broken/auction`。当前与相邻原来源分别绑定快照ID及SHA；缺相邻档不跨档推断，未来或晚于目标时点才留存的资料不得回填。读取只访问有界原正文/原代际，每请求复用报价索引与轮动投影，不追加取数或模型推理、不改采集预算/原384KiB简报存储上限；AI聊天工具继续使用原3/10KiB摘要及24KiB总预算。
- 轮动使用独立只读`rotation_sectors`：盘中快照从原`comparison_input.sectors`、午评锚点从同份SHA正文、收盘锚点从其原正式代际读取全部已留存的行业与概念指数，最多1500行。真实价格独立保留；价格、前收和涨幅对账后才附可比元信息。缺前收不反推、不清空真报价，缺成员不清空指数价格。该字段不受强度榜前20/简报前24名限制，不含成员数组或个股样本，不改变原强度排名、简报正文、采集范围或2MiB快照/384KiB简报存储上限。成员名单与封板池证据充分时附成员SHA、日期、数量及封板数；证据缺失为未知，只有完整名单与完整核验池才能给精确0。显式空数组不回退短榜。非短榜题材下钻须先确认该快照有唯一真实指数报价，再通过原`member_reference`代际/日期及原成员文件SHA核验读取，不以短榜`board_stocks`样本的有无作为门禁；完整名单返回与轮动相同的成员SHA。旧正式代际缺失时不换最新代际。AI工具仅已有`query`非空时匹配全量留存轮动报价，继续只向模型返回原4/6条有界样本，默认摘要仍用原短榜。
- 方向通用指标由同档原成员名单、经证券唯一性及最新价/前收/涨幅对账的逐股报价、同窗口来源回执支持的涨停/炸板池只读推导：`up_ratio=advancers/rankable_members*100`，分母是该时点可比成员；同时提供`decliners/member_coverage_pct/median_change_pct/breadth_state/breadth_reason`。`limit_up_count/broken_count/first_board_count/multi_board_count`仅按原成员交集计算，完整成员与完整核验池才能确认精确零，部分池的正交集是下界、缺席保留未知；`broken_count_reason`解释缺档。盘中/午评报价不跨时点补齐，收盘使用原正式代际同日行情，不读取当前成员或联网。上述字段可回注同档短榜，保留排名、候选与股票数组；前端合并同ID丰富行时不得被轮动简化行的缺字段整体覆盖。该投影不写回原快照、不改变策略或回测指标。
- `GET /api/v1/market/intraday/direction-limit-history?date=…&slot=…&snapshot_id=…` 批量读取一档盘中方向的历史涨停计数。响应绑定 `date/slot/snapshot_id/observed_at`，身份错配返回 409。`dates` 为观察日前最多七个已核的市场交易日，按日期升序，`previous_date` 为严格前一交易日，`expected_days` 固定为 7。`receipts` 给出逐日正式发布代际、实际发布时间与来源证据；日历或来源不足时保留原因。
- `rows` 按原板块代码索引，行以来源、类别和板块代码确认身份，含 `previous`、`seven`、`daily`。每日以该日原正式发布代际的冻结名单与同日验收涨停池取交集，逐证券去重。`daily` 给出日期、计数状态和名单来源采集日。七日按日累计家次，同股跨日分别计数，`seven.exact_days` 给出完整核验日数。名单采集可以早于冻结归属日，冻结归属以逐日回执为准。历史来源须在原盘中档开始前已正式发布。
- 每个计数的 `state` 为 `exact|lower_bound|unknown`，对应精确 `count`（可为 0）、已核正下界或 `null`，缺口附 `reason`。七日全覆盖才给精确合计，部分覆盖只加总已确认交集。日期缺档保留在窗口内。聚合只读原归档及其不可变来源，一档一次批量返回，独立于板块指数行情、收盘轮动行和个股分页。
- 页面聚合读取仅在本次请求中共享已校验的原SQLite行、固定日期/代际成员证明、同一原报价对象的证券索引与来源绑定；`read_context`是内部参数，不进入JSON，不设跨请求TTL。日期、代际、原输入对象、来源SHA或时点变更会重新核验；叙述仍执行采集完成时间和原简报证据截止检查。展示阶段丰富的板况标签不修改叙述使用的原梯队样本。优化前后API字段、顺序、数值与unknown语义保持相同。
- `GET /api/v1/market/intraday/members`按`date`、`slot`、`snapshot_id`和`topic_code`读取题材个股，支持上市板块过滤及分页。竞价范围限冻结候选，午评和盘中使用对应快照报价，收盘使用指定日正式日线。单列成员名单留存日和当期报价覆盖，快照或成员证据缺失时返回原因。先过滤、排序再分页，`sort`支持`rank`、`name`、`change_pct`、`closing_change_pct`、`amount`、`change_30d_pct`、`return_ytd_pct`、`last_limit_up_date`、`limit_up_1y`，`direction`为`asc`或`desc`，默认`change_pct`降序，缺值始终置后。`rank`是筛选后的默认涨跌幅名次。选择历史字段排序时附带本页的`history`，采用同一时点截止口径，涨停次数未知总数时按已确认下界排序。
  - 可选 `query` 最长 80 个字符，按原名单的名称、代码、全拼或首字母过滤，排除模糊纠错建议。可选 `pool` 默认 `all`，仅盘中与午评支持 `sealed`（本档已核暂封）及 `broken`（本档已核炸板），不把缺报价、互相冲突或未确认的事件纳入。筛选与上市板块条件取交集，然后排序、分页。使用关键词或事件池时响应带回 `query` 和 `pool`，无筛选沿用原响应。`matched` 表示命中数，`total`、`quote_coverage` 始终属于原成员名单。事件过滤另带 `pool_state`，表示原事件池是否覆盖完整。完整回执为 `observed`，仅有部分可核名单为 `partial`，无法核实为 `unknown`。原事件池、成员名单或报价覆盖不足时，未匹配到已核记录不能据此认定完整事件数为零。
- `GET /api/v1/market/intraday/auction-reference`读取指定日竞价快照中冻结的前日连板梯队，按可核验的前日板数及竞价报价展示。个股题材取竞价冻结的来源名单，展示名单留存日，缺少核验凭证时保持未知。竞价涨跌不判作当日封板、晋级或炸板。
- `GET /api/v1/market/intraday/history`按`date`、`slot`及最多32个逗号分隔的`symbols`返回历史字段。正式收盘时点可包含当日，其余时点仅使用此前已发布的收盘数据；`previous_board_count`始终取观察日前一交易日的已核验收盘涨停池及当日收盘价，缺证据为`null`。另提供独立的`closing_date/closing_snapshot_id`及逐股`closing_change_pct/closing_quote_date/closing_snapshot_id/closing_reason`：仅同日15:00后正式发布的固定代际、已通过原始描述符及对象SHA核验、同股同日正成交报价与可比前收/公司行动能提供收盘比较；不覆盖所选时点的涨幅或历史截止日，不以更晚日期替代。异常原子返回未知，读取中行情切代时整份结果保持未知并提示刷新。成员接口额外支持`sort=closing_change_pct`，先对完整筛选成员集合轻量读取严格两日收盘再排序分页，仅本页最多32行计算其他历史字段；原历史字段仍先全成员计算再排序。`GET /api/v1/market/intraday/quotes/{snapshot_id}/{symbol}`读取固定快照的临时报价供图表对账。
- 扶摇股票最多 8 页、板块最多 800 个且 50 个一批，板块使用已留存行业与概念目录，优先行业。v2 加采同日封板池，最多两页，整轮上限为 27 次逻辑请求、32 次实际尝试。已冻结的 v1 任务沿用原 25 次逻辑请求、30 次实际尝试上限。样本上限与有效覆盖分别展示。响应总时间需核验为当日，来源未提供逐条时间时只展示实际采集区间。
- 榜单保存 30 只股票与 20 个板块及覆盖摘要，能核实为上市前五个交易日的新股单列。前一次同日快照存在且价格可比时计算涨幅变化百分点。名次变化要求两次可排名代码集合一致；人民币累计成交额可比且未倒退才计算区间新增成交额。无前次快照或无法核验的字段保持空。 v2 另外提供板块强度、已确认封板、未列入已核验封板池的强势候选。成员名单及池覆盖不足时保留已确认下界或未知，旧快照继续展示原指数涨幅与个股报价。
- 盘中 `market_pulse.indices[].amount` 使用本轮已核验指数人民币累计成交额。`amount_comparison` 对照严格前一交易日同档，市场样本只比较两个端点都有报价的相同股票。`comparison_amount` 是今日可比累计成交额，`previous_amount` 是前一交易日可比累计成交额，`change_from_previous` 是两者的差额（人民币元）。指数的 `interval_amount` 与市场 `summary.interval_amount` 都以当日两个累计值求区间成交额，且需两个交易日的四个端点才计算同段差额。未留存端点或旧快照缺少指数成交额时保持未知。不同指数不相加，成交额不表示资金净流入。
- 题材轮动的非竞价指数行仅在价格与涨幅对账后提供 `quote_source=fuyao`、`quote_basis=provider_index`、`latest_price`、`prev_close`、`price_basis=none`、`currency=CNY`。前端只比较相邻同日、同代码/类型/来源/前收的两档，涨幅差单位为百分点；竞价候选均值、缺档或不可比口径不相减。精确封板家数差另要求相同 `member_reference_sha256`、完整同成员范围、两档 `limit_up_count_state=observed`；只读补充证明复用原冻结成员代际，不改写旧快照或重新取数。
- 盘中观察和盘中成员表可返回 `limit_up_reference_price`。已留存的未复权人民币报价、正成交额、前收和涨跌幅通过对账，按冻结证券身份和上市日期排除 ST 与上市初期后，最新价精确匹配常规涨停参考价才展示。该字段仅表示价格匹配，封板、首板和连板继续取已核验来源池。
- 单档详情在 `snapshot.ladder.groups[].items` 返回可还原的同层成员。仅在档案身份、档位、结束时间、原样本、已核板高及家数一致时，从同档报价只读补齐。任一层无法核对时保留该层原始样本。昨日状态见[盘中主线读取约定](intraday-mainline.md#单档封板名单)。
- 封板梯队、炸板、前日涨停及炸板反馈、同日封板变化的个股明细复用 `themes`，最多一项行业与两项具体概念，保留成员名单留存日。旧快照仅在原冻结成员代际可核验时按该代际补充显示，不改写快照、事件与家数。
- 午评锚点的封板分组和炸板个股只读原午评快照的已核验来源池，每池受原采集 2,000 行上限约束。已有板数按板分组，缺板数保留待核验。题材使用本份午评冻结归属，不改变已生成简报。
- 盘中 v5/v6 封板池和炸板池只有成功响应明确给出空明细、首页和零总数，且来源时间核验在当前观察窗口内，才确认为 0。缺失、过时或结构不完整继续保持未知。
- 盘中 `board_changes` 是独立的相邻时点只读投影：v7 为 `0945←0935`、`1000←0945`，旧版1000只读投影仍使用0935（若有）。共同档位为 `1030←1000`、`1100←1030`、`1330←同日午评`、`1400←1330`、`1430←1400`；0935无同口径前档，不用竞价候选代替。`source_bindings.current/previous`分别包含原快照ID、日期、时段、采集区间、来源及正文SHA；两档原文、来源回执、同日和各自版本固定窗口均需通过核验。`groups`包含`new_sealed/new_limit_down/new_broken/opened/resealed`，分别表示新入封板池、新入跌停池、新增炸板样本、前档封板本档炸板、前档炸板本档封板；新入池不等于首次触板，缺席不推断开板或跌停解除。每组`state/count/items/omitted_count/reason_code`；完整两池可精确计数（含0），部分正向证据只给已确认下界，无证据为null。每组最多32只，明细带当档报价、已知连续板数、明确板况、原冻结代际题材及`quote_context`供原历史/图表接口读取。收盘档的变动名单 `items[].themes` 沿用同一正式收盘代际中已核验的当前池样本，缺少归属证据时留空。来源冲突、前收改变或报价缺失剔除，不能把未匹配视为0。旧炸板短样本只支持下界，旧快照没有跌停池时保持未知。AI单档摘要按同证据返回有限样本，多档仅返回紧凑计数、状态和前档来源绑定，继续遵守原3/10KiB预算，全档工具总返回仍不超过24KiB。
- 新建v7任务沿用v5已启用的`board_change_evidence=intraday-board-pools-v1`和`request_budget=32`冻结，复用原完整封板/炸板池并在原板块请求全部完成后最多加两页跌停池；跌停每页最多一次实际尝试、超时最多8秒且不能超过原观察截止时间。v5已带标记任务保持相同计划，没有标记的旧v5保持原30/35及原网络范围；旧版本不增加请求。v7每档仍为最多32次逻辑请求、37次实际尝试。新增0945至多增加一轮相同上限，不增加重复主行情任务或逐股取数。三池仅将完整/部分已核验代码及有效板数压缩保存在同份`board_pool_evidence`，源响应SHA和时间仍在原`source_checks`，不新增表、不改旧正文，继续受2MiB总上限和原28自然日清理约束。读取API不会联网。所有反馈/成员样本的当档`limit_up_state/limit_down_state`只补同份快照的明确正向池证据，不覆盖历史反馈原`state`。
- 快照正文和比较输入随 SQLite 标准业务备份，单份不超过 2 MiB，核验正文 SHA 后读取。新建 v7 任务冻结 `retention_calendar_days=30`，成功采集后按含观察日的 30 个自然日清理到期快照。既有无此字段的 v7 及更早冻结任务继续按原 28 个自然日规则执行。盘中简报按 30 个自然日留存。保留来源响应 SHA、时间与覆盖，源响应正文不重复持久化。盘中快照不进入正式日线、策略和回测。

盘中观察 v3 追加市场概况、今日封板梯队和接力反馈。四个基准指数一次批量查询，仍取本轮采集区间内的有效报价。市场广度与样本成交额按本轮有效股票统计。封板总数与连板高度各自保留覆盖状态，样本或板数不完整时只显示可核验下界或未知。接力反馈区分严格前一市场交易日已核验收盘涨停队列、同日上一份快照的封板池变化，后者的出池仅表示本轮未见封板记录。比较缺档时不重读其他时点补写旧快照。旧 v1/v2 继续按原冻结取数及读取口径。

盘中观察 v4 增加同日炸板池，最多两页，整轮上限 30 次逻辑请求、35 次实际尝试。涨停与炸板均需核对本轮股票快照价格；同轮同时被两个池确认的股票单列为状态冲突，不重复计数。炸板家数、样本和板块归属按可核验证据展示，出池仅作为同日快照变化。题材标签复用当时已留存且同源的行业、概念成员名单，记录名单日期，标签表示归属。全套快照仍保留 2 MiB 上限和 28 个自然日清理规则。既有 v1–v3 任务继续按冻结口径执行。

## 图表传输编码

个股和板块图表默认 `encoding=rows`；兼容 `columns-v1`，新增可选 `columns-v2`。两种列式结构均为 `bars_columnar={version,count,fields,columns,missing}`，行顺序与原报价一致；`missing[field]` 区分缺字段与明确 null。v2 的版本为 `chart-bars-columns-v2`，每列可继续使用原数组，或 `{values,indices}`：indices 长度等于 count，各项是 values 内有效整数下标。仅对重复 JSON 说明且明显缩短正文的列使用字典。前端恢复全部字段，重复对象逐行独立，校验非法版本、长度或下标后拒绝整份数据。主数据、指标、复权、交易日缺口及来源证明不改；旧 rows/v1 响应不改。

当前前端默认仍请求 `columns-v1`。v2 的本机试验减少解码文本但未证实端到端延迟收益，因此保留为显式可选传输，不能以字节下降宣称图表打开提速。

### 复盘台指数首屏

`GET /api/v1/market/desk?date=YYYY-MM-DD&instrument_id=000001.SH&period=D` 是独立的只读投影。日期必填，必须是已发布交易日。仅接受上证指数、深证成指、创业板指、科创 50 的明确代码及 D/W/M 周期，后两项默认上证日线。无行情返回 409，参数非法或日期未发布返回 422。响应不创建任务，不访问供应商，不展开个股面板或板块历史。原有总览、指数和完整图表接口保持原样。

- `version=market-desk-v1`。用 `date`、`snapshot_id`、`instrument_id` 和 `period` 绑定请求。首页只合并同日、同代的行情总览和指数，遇到新发布需重新读取。未复权，价格单位为点，成交额为人民币元。
- `indices` 按固定顺序返回四个指数。每项含代码、名称、来源、所选日收盘、涨跌幅、成交额和相邻交易日成交额差。缺少指定日唯一报价时留空并说明，不能以前值代替。缩略图 `trend` 为最多 24 个交易日的日期和收盘，缺口断线。重叠指数成交额不相加，沪深京总额取自同日总览。
- `bars` 最多 250 根，先用完整可用序列计算再截取。日 K 指标按实际报价连续计算，周、月按完整周期，未完成或预热不足的数值不补零。形成中末根的试算单列在 `provisional_indicators`，只用于标记过的图表预览。复用完整图表的聚合、均线和预热算法，不改变信号。完整指标、独立图表日期、严格口径和历史工具由原图表提供。
- `review_snapshot_id` 是所选日已可知的正式收盘主线留档身份，可以与当前行情代际不同。未留档时为 null。仅作定位，仍由 `/market/intraday/mainline/review` 核验原时点及来源，按其绑定的日期、档位、快照和可知时间展示。单项缺档不影响其他行情。盘中与午评另走既有时点查询，不回填收盘结果。

`GET /market/desk/sectors?date=YYYY-MM-DD` 用于复盘台板块表现，返回 `market-desk-sectors-v1`、所选日、行情代际、`amount_unit=CNY` 和 `items`。仅列当日已核验来源指数，各取概念和行业按涨幅降序前十项，同涨幅沿用来源顺序。每项保留名称、类别、来源代码与标识、行情日、涨幅（百分数）、成交额及成员查询标识。缺额为空，未核验涨幅不排名，不混入等权成员样本。无价格时返回空数组和原因。仅展开所选日的行情分片。代际变更返回 409。

同接口的可选参数 `members=true` 增加指数收盘价和当日榜内成员读数。仅在所选日成员存档、来源标识、代码和采集日均可核验时返回 `membership_snapshot_day`、`membership_observed_date`、`member_count`、`observed_count`、`up_count`、`limit_up_count` 及完整性字段。报价与涨跌采用相邻市场交易日的同一批数据，涨停采用留存的日线与当日事件证据。历史成员缺档时家数缺失，报价存在但涨停身份未核验时涨停家数为空。两种情况下仍保留来源指数的当日涨幅和成交额。近 20 日折线另用同日同代际的 `sector-chart` 读数，末日收盘必须相符。

`GET /market/desk/summary?date=YYYY-MM-DD&explain=true` 可选返回 `quote_check`。默认不展开。按证券主表上市和终止日界定应有股票，`expected = matched + missing`，`outside` 为有行情但在应有范围外的股票数。所有实际报价中无可比涨幅的数量为 `unavailable`，与 `outside` 可能重叠。范围无法确定、报价重复或日期不符时不构造核验表。`issues` 按缺报价、范围外、涨幅不可比依次列出证券代码、名称和原因，最多 200 条，`omitted` 为省略条数。原因含 `no_quote`、`outside`、`corporate_action`、`no_previous`、`calendar_start`、`not_comparable`。

`GET /market/desk/summary?date=YYYY-MM-DD` 返回 `market-desk-summary-v1`。日行情只投影所选日与其前一市场交易日，沿用原有未复权涨幅、公司行动重置、沪深京成交额、广度与事件池计算。涨跌、成交额差及涨停、跌停、炸板样本缺档为未知。成交额合计为可核的已留存样本，缺额家数 `amount_unknown` 单列，差额要求两日完整同口径。成交额、涨幅榜各取前十只，同值顺序与完整总览一致。重复报价或无当日报价时拒绝组装。完整反馈、历史活跃、封板详情和来源覆盖仍由 `/market/overview` 提供，新旧投影只有日期与行情代际均匹配才能同屏显示。

`GET /market/desk/stock-topics?date=YYYY-MM-DD&symbols=600001.SH,000002.SZ` 接受一页 1 至 100 个不重复的个股标识。列表只投影这批证券的所属行业和题材，保留成员采集日、分类标识和来源。每只最多返回 8 个行业和 20 个非交易资格题材，超出数量由 `omitted_count` 表示。返回 `stock-topic-page-v1`、所选交易日、行情代际、名单代际、名单日期、口径和状态。最新业务日可有人工归属，历史日须有当日可核验的来源存档。名单缺失保留未知，不影响报价。盘前、盘中及午评使用原档归属，不调用收盘列表补历史。

`GET /market/intraday/members` 成员分页中，`items[].themes` 是当次冻结代际的归属样本，最多一个行业、两个概念，包含 `kind`、`name`、`member_date`、`source`。竞价和午评分别核验自己的留存，盘中用各档原成员凭证，收盘用收盘原代际。未列出不代表没有归属。只为当前页追加字段，不改变排名、报价、翻页和总数。

### 板块内嵌图和同类走势

`GET /api/v1/market/desk/sector-chart` 必传 `date` 和明确的 `topic_code`，只读与完整板块 K 线相同的本地已核验行情，沿用其来源、时间窗口、预热和缺失规则。生成任务仍由原手动入口负责。返回 `sector-window-v1`、观察日、行情代际、来源代码、周期、原始点位、金额单位、缓存截至日、缺口说明与价格序列。参数错误返回 422，读取期间版本或身份改变返回 409。

- 默认 `window=250` 支持 `period=D|W|M`，仅在全窗口计算指标后保留末段 OHLC、成交额、涨幅、MA、周期完成状态及形成中试算项。没有报价不补线。
- `window=20` 仅接受日 K，返回截至所选日最近 20 个市场交易日的日期和原始收盘。缺少一天或收盘无效则保留原因及空序列。客户端只在同一来源、分类、层级、规范版本、行情代际、观察日与日期序列下比较 2 至 3 项，各项独立以第一根收盘为基准，20 根对应 19 个间隔。成员数据缺失不影响已核验的指数价格。

### 研究页的本地行情

`GET /market/desk/research?date=YYYY-MM-DD&query=...` 返回 `research-choices-v1`。无关键词时列该交易日股票成交额前 4 和四个已支持的大盘指数。有关键词时，复用仅含股票和指数的原标的搜索，最多 9 项，拼音、首字母和近似建议保留匹配类型。涨跌幅取所选日与相邻交易日的原价可比口径。来源缺口为未知，不能借用最近收盘。在研究页变更日期不修改盘面日期。

`GET /market/desk/research-observation?date=YYYY-MM-DD&instrument_id=600000.SH` 返回 `research-observation-v1`。单只股票按指定日已发布未复权行情核对日线和已完成周月线，复用研究报告严格交易日算法。无须先运行研究，不读取报告、请求外部资料或创建任务。字段与错误边界见[研究页的独立行情观察](research-v2.md#研究页的独立行情观察)。

`GET /market/desk/instrument-chart?date=YYYY-MM-DD&instrument_id=600410.SH&period=D` 仅接收已留存的股票、指数代码和 D/W/M。返回 `instrument-window-v1`，含行情代际、日期、标的、未复权价格、成交额（元）、周期、预热后最多 250 根实际 K 线和形成期试算。独立的 `quote` 只对应指定日，周月成交额不能代替当日金额。个股回报与涨停另从同标的、同日、同代际的个股摘要读取。历史阅读和行情查询不会创建研究任务或延长报告寿命。新任务仍只接受当前业务日的股票，报告的行情日期与查询材料时间分别标注。


### 数据中心逐档覆盖

各时点的 `slots[].quotes` 仅来自留存原档。`scope` 在竞价为 `requested`，盘中和午评为 `observed`，收盘为 `total`。`valid` 须等于涨、平、跌三项之和且不超过正分母 `total`，否则省略本项，不用其他时点补齐。

`GET /api/v1/market/desk/coverage?date=YYYY-MM-DD` 只读指定的已发布交易日，返回 `desk-coverage-v1`、`date`、`snapshot_id`、`membership` 和 `slots`。无效日期返回 422，读取过程中主行情切换返回 409，不缓存。数据中心按自己的业务日读取，和该代际的 `/data/status?view=workbench`、`/market/desk/summary` 分别验明日期与身份，不跟随盘面回看日期。

- 成员存档只有选择日快照成立时才给 `membership.count` 及按原采集日分组的 `dates`，不使用未来名单。缺档时保留原因，不修改同日行业或概念指数报价。
- 竞价、午评与收盘取该日累计简报原有锚点，其他时段核验已完成任务的快照 SHA 与原日期、档位、标识，按当日适用时段给出留存质量与采集截至时间。无档或未通过核验的时段带原因，不当作零。
- `mainline.available_at` 和主线扫描覆盖只绑定同一档位的同一快照和观察时间。原帧 SHA、日期、序号、来源标识、可知时间和留存时间均须成立。只有可比口径有效时给出 `topics_comparable / topics_scanned`，竞价单列。采集截至和主线可知各自展示。此接口不补拉、不创建计划或任务，不加载成分股详情、逐只盘口或主线各面板的展开结果。
