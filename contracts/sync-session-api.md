# 盘后增量的阻塞进度

`GET /api/v1/sync/session?task_id=...` 或 `?request_key=...` 只读查询用户已经提交的一次 `increment`。不创建、恢复、重试或取消任务，不取行情。尚未找到404，非increment任务422。不带标识时返回 `{active: null|receipt}`，供首次挂载、新标签页、清空浏览器存储后的全局恢复；只读查询一个持久会话指针，不扫描行情目录。

响应包含 `root_task_id/request_key/status/can_acknowledge/created_at_ms/observed_at_ms/finished_at_ms/elapsed_ms/tasks/workspace/waiting_followup/issues/estimate`。采集链最多追踪32个去重节点；另以原根 `job_id:selection:strategy_id` 和 `job_id:tracking-review` 的精确幂等键关联本次策略/跟踪任务，核对策略身份与创建时序，不按名称或同日任意运行关联。小回执不含完整参数、凭据和日志。运行中的策略参与整链状态与完成确认，不能仍显示“等待后续采集排队”。

`workspace` 返回阶段、已完成策略数、原结果事件中的逐策略命中/未知/入池数及跟踪摘要；原回执缺失不填0，失败策略不计入成功完成数。未取得完整计划时，不把“已创建任务数”当成全部待跑策略数。旧版先选股再采集和新版先数据后计算均按原任务记录投影，不重跑、不改变顺序。`GET /tasks/{id}` 的increment详情也返回同一小摘要。

0.1.15新建increment冻结`workspace_followup_version=after-data-chain-v1`；原冻结任务不补此字段或扩大范围。该相位必须核验原根的冻结目标日、主行情代际和发布回执、原链接板块批次完整请求回执及本次supplement的job/date/snapshot/SHA。数据链未结束保持waiting，不读旧日补充替代。本次目标日有已发布的合法partial输入时由具体规则保留unknown；整日目标池缺失、来源损坏、必要子任务失败或已非当前业务日则blocked。

数据发布核验后才执行原策略开关授权的选股与跟踪，成功写`workspace_followup_completed`后接续划线提醒；`workspace_followup_started`尚未有`workspace_followup_released`时，相位仍视作running，不能通过SQL完成状态或提前COMPLETE确认解锁。暂停/取消持续等待真实finally释放；worker异常退出后仅由取得唯一worker锁的新进程补记旧执行退出，不恢复显式停止。重启通过原request_key与已有run/轮次幂等修复中断，失败计算保留阻断回执；有效停止的旧根在LIMIT前排除，避免占满有界恢复候选。

只展示当前实际任务进度；任务总数会随已授权子任务排队增加，因此不把主行情100%当作整链100%。全部已授权任务结束才返回 `can_acknowledge=true`；失败、暂停、取消、排队受阻均明确展示后允许确认离开，不自动继续。仍有子任务运行时继续等待。`partial` 表示执行结束但来源仍有缺口，不等于数据完整。

预计时间来自最近最多12次同 `data_chain_version`、整条链已完成的增量（含排队和后续阶段），至少3个正耗时样本才显示历史四分位区间及中位参考结束时刻。样本不足、超出历史区间或读状态失败时不编造倒计时。它是耗时参考，不是完成承诺。

前端在提交前开启阻塞层，使用相同幂等请求标识。仅保存不含个人设置的请求/任务ID和界面状态；刷新及同源标签页恢复该层，仅GET轮询，不重发POST。背景工作台 `inert`，锁定页面滚动、焦点和Escape；任务结束后须明确点击确认。服务端拒绝或请求持续未确认有独立核查出口，不将其标作成功，不悄悄重试任务。关闭浏览器不取消服务端任务。普通页面浏览不自动启动增量。

活动查询每2秒一次，不重叠；隐藏页面降低频率。估计样本在API进程有界缓存30秒，不扫描行情文件。实际取数预算、来源限速、唯一worker与人工启动约束保持原有契约。

### 主行情源暂时不可用

新建的手动或已授权定时盘后增量冻结 `source_recovery_version=increment-source-recovery-v1`。目标交易日和请求计划已核验后，证券目录、股票日线包、指数历史或复权因子的扶摇请求在原有短重试后仍返回业务码 `5002/5003`，唯一 worker 将同一任务持久排回队列。整个主任务最多三次延迟重试，依次等待 2、5、15 分钟。到期重新领取原任务，复核已有批次的请求签名与文件 SHA，再继续缺少的批次。历史冻结任务沿用其原策略。

等待时任务为 `queued`，阶段为 `increment_source_retry_wait`。会话仍为 `running`，`can_acknowledge=false`，整链 ETA 暂停估算。`tasks[].source_retry` 与任务详情返回 `source_id/code/batch_key/attempt/max_attempts/target_date` 和等待回执中的 `due_ms`（Unix 毫秒，最早可领取时间）。服务端领取成功后不再投影此前的等待回执。

次数用尽、重试超出北京时间冻结日期或等待记录无法核验时，任务终态为 `failed`，阶段为 `increment_source_retry_exhausted`，回执以 `reason` 标明 `attempt_limit/day_expired/missing_receipt`；来源信息缺失时不推断字段。仍通过已有结果确认和人工重试入口处理。权限、限流、文件校验失败、日历未核验或其他子任务的错误走各自原有处理流程。

## 服务端锁定与确认

响应另含 `locked/session_epoch/acknowledged/draining_task_ids`。会话标识、确认和安全停止存于业务SQLite的 `platform_setting/job_event`，不新增schema、不保存凭据。

`POST /api/v1/sync/session/acknowledge` 接受 `request_key/task_id/session_epoch`。短写事务重新核对当前根、会话轮次和整条链的实际结束状态，通过后持久记录确认并移除锁。旧根或旧轮次不能解锁新会话；链仍运行、仍等待已冻结后续阶段或工作进程尚未安全释放时返回409。另一个标签页确认后，原具体会话查询返回 `acknowledged=true, locked=false`，浏览器同步收敛。

`POST /api/v1/sync/session/control` 保留路径兼容但返回409，不再提供暂停/取消。`POST /tasks/{id}/{pause|cancel}` 对盘后增量、盘前竞价、午评以及可核验的增量后续步骤同样返回409，拒绝前不改任务或事件。任务回执增加 `interactive_stop_allowed`；进度窗口与任务记录均隐藏这些停止按钮，独立策略计算等其它原有控制不受影响。

已经保存的暂停/取消、恢复副本及内部安全退出仍沿用原语义：显式停止不自动继续，执行未实际释放不允许确认；不删除旧证据，不因移除按钮把旧任务改回running。

整根increment重试创建新increment任务与独立根。单个子步骤的手动恢复/重试以 `attempt_task_id` 冻结本次分支：历史根仅保留来源身份，`historical_attempt=true` 的旧失败不参与本次进度和结果；UI明确称“本次重试步骤/分支”，不能称原整链已完整成功。后续权限依赖原持久链接及内部派发父步骤，子分支的新epoch只解除该分支的停止；原根、兄弟步骤的显式停止继续有效，不能因重试本地核验便自动启动未建的板块阶段。

若本地仅持有请求标识且尚无已接收task_id，404或等待30秒都不能解锁。用户可显式调用确认接口核查并关闭未接收请求：事务证明无对应job、无当前会话后写该request_key的放弃墓碑；迟到的原POST必须在创建任务的事务内核对墓碑并拒绝，确认成功后才清本地层。已知task_id却真实缺失时保持未知，要求核查服务端存档；断网或确认请求失败保持锁定。

API中间件在锁定时拒绝所有新的业务GET/写请求并返回409与当前会话身份。静态资源、SPA、health、会话进度/确认和同链任务读取保持可达；旧停止路径仍到达路由，但按上述规则返回409；`POST /sync/tasks`只允许相同已接收request_key的幂等重读。统一任务创建在 `BEGIN IMMEDIATE` 内再次校验HTTP会话锁，防止提前通过中间件的选股或批量请求趁并发窗口新排队。worker不处于HTTP上下文，不会锁死自己的授权链或心跳；不强杀已接收任务，增量沿原唯一worker规则排队。开始锁定前已接收的HTTP读取可能正常完成，此门禁不追溯取消它们。

## 更新完成后的重复请求

`GET /data/status` 新增 `sync_operations.increment/supplement`，各含 `completed/reason/task`。主行情按北京时间盘后日期核验已发布终态，盘面补充按行情代际、目标日期及覆盖范围核验成功回执；不存在、失败或partial补充不填成功。`POST /sync/tasks` 与 `/sync/market-supplement` 在重复成功范围返回409与 `detail.message/completed_task_id`，重复同request_key的任务创建仍先幂等读取。扩大补充范围、明确核验计划、离线重验及失败恢复保持原范围。新补充回执存业务SQLite platform_setting并以真实job终态再次核验，不增加schema；旧版完整成功索引可只读识别。文件取证在事务外，创建事务内只读SQLite回执。

`sync_operations.increment.completion_safe_date` 标明本次读取完成回执所用的北京时间安全日期。界面只在安全窗口已开放、时钟和回执日期相符时使用当天回执，跨界先重读状态，区分 `no_change/partial/succeeded`。`supplement.completed` 保持旧任务范围的成功语义。`supplement.rolling_year_completed` 还要求回执对应当前近一年涨跌停池范围版本，年内旧回执不会阻止新建更大范围的手动任务。完成回执与当前留档的逐项核验分别展示。

`GET /api/v1/data/sync-window` 返回与 `GET /data/status.sync_window` 相同口径的北京时间窗口、可启动状态、原因和安全日期。数据中心打开时每分钟单独刷新该窗口。查询不打开分析行情、不遍历发布目录、不创建任务，继续服从增量业务门禁。

手动或自动盘后增量在接受请求时冻结北京时间安全日期上界 `sync_completion_date`。唯一worker首次处理已接收任务时，即使跨零点且尚无检查点，也在该上界内根据已核验来源日历解析目标交易日。休市日上界回退到该日前最近已核验交易日。已经冻结的检查点仍按原目标读取，未保存上界的旧任务沿用原开始窗口。跨零点可处理原已授权任务，自动计划仍不追建往日任务。显式暂停或取消的任务不会自动继续。

主行情同步的 JSON 与 Parquet 先按冻结请求标识、原采集时点和 SHA 保存在待验收文件中。原子链接禁止覆盖已存在的验收文件。SQLite 验收收据提交后若进程在 checkpoint 更新前中断，继续原任务时先验 SHA 和原请求标识，补写原采集时点后复用响应。曾提交收据但文件或请求证据冲突时，明确报错并保留文件。

新盘后增量冻结 `index_tail_policy=verified-index-tail-v3`。每只主指数从自身最后已验收交易日之后，请求截至本任务目标日的完整尾部，已完全覆盖时跳过。计划留存前代参考对象SHA、每指数已验收起点与尾部、实际冻结日期范围、交易日数和日期序列SHA。复核前代SQLite发布收据、参考对象和分片、行情日期与价量后才能继承。旧经证明的指数发布前区间仍保持未知，已验收前缀内部若有缺口或来源返回短段则明确失败并保留上一发布。新尾部不能回写已验收重叠日。旧任务沿用原冻结参数，首次指数范围仍按初始化契约。全市场个股日线仍按来源固定滚动导出核验重叠段、历史更正及漏日。

新手动初始/增量/补充冻结 `fund_flow_policy=fund-flow-retired-v1` 并逐级传递：不再请求行业资金历史；旧冻结任务不增删范围。资金历史不删除，旧只读API继续兼容。

本地缺口核验分别报告严格交易日内的整日无有效报价、个股日期缺报和上市覆盖未知。显式证券来源核验按冻结范围进行，只有逐股原始响应和SQLite收据均成功验收且SHA一致时才能用于恢复或计入结果。重叠日期重复、价量冲突的同股覆盖保留未知。进度每股报告，汇总证据按阶段写入且终态立即写入。诊断结果保留来源和未知，不能直接改写行情发布。

## 手动同步新增题材

题材库按钮提交 `POST /api/v1/sync/topics`，请求体包含 `scope: "catalog-additions-v1"` 和 `request_key`。唯一 worker 在固定本地行情代际比较扶摇行业、概念目录，只请求未留存代码的成员。已留存组的成员、采集日和人工调整保留。没有新增时返回 `no_change`，无需发布新代际。部分新成员未通过核验时，只发布通过的组并保留失败代码。继续同一任务复用已落盘且 SHA 匹配的响应。旧冻结任务和缺省范围仍沿用完整目录采集。

新增成员以各批实际采集日留证。发布复用原始、规范化行情对象及现有盘面补充，附加目录与新增成员响应 SHA。手动新增只更新成员档案，板块价格与历史成员仍按各自来源核验。任务列表的可选 `display_status` 和 `coverage_summary` 用于展示执行与覆盖状态，原 `status` 继续用于链路、重试和历史审计。盘前竞价、盘中观察和午评任务已有对应日期的快照留存时，执行状态显示「已完成」，数据缺口在结果栏和任务详情单独展示。
