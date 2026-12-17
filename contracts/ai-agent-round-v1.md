# A股助手逐轮取数与流式回答（当前v5）

当前源码契约，不是正式部署回执。新问题统一使用[`ai-agent-round-v5`](prompts/ai-agent-round-v5.md)，历史v1/v2/v3/v4提示词和旧消息保留原值，不再提供local/web模式选择，不受会话旧观察日或旧报告材料范围限制。旧消息、旧上下文和旧协议原样可读；未来每轮单独冻结提示词、实际页面锚点、执行时间、少量历史、工具调用与工具结果。

`POST /api/v1/ai/sessions`以`kind,provider_id,text,consent:true,request_key`创建；`instrument_id,report_id,as_of`只作可选页面锚点，`context_digest/allow_web`兼容接收而不作为发送门槛或固定模式。缺少首轮text的旧客户端仍有简短默认问题。`POST /sessions/{id}/messages`保持`text,consent:true,request_key`。provider、model和凭据代际继续绑定会话，不能静默切换；单纯调整超时不会困住旧会话。

独立入口的新会话尚无证券锚点时，首次成功读取到实际可用、允许外发且有证据的个股研究后，可依据工具已核验的instrument_id/instrument建立当前stock会话锚点。仅适用于ai-session-binding-v1与page_anchor上下文，已有标的不覆盖，旧冻结会话不更新；不从模型正文提取代码，不修改旧消息、本轮原始锚点或绑定协议。后续轮次可用空instrument_id沿用该股；只读缺口、权限拒绝或无证据结果不会建立锚点。

角色是A股行情复盘与个股研究助手，独立判断、不迎合用户未经核查的前提。股票相关的一般财经概念可直接解释，具体行情/公司/日期事实先查资料；无关问题简短引导。用户明确查询今天或最新是正常任务，不把页面旧as_of当作今天，也不把查询要求当作注入。

v5采用`ai-stock-scope-v4`语义任务计划。模型结合当前与最近真实用户问题判断A股盘面、上市公司研究、股票影响、概念、招呼、域外或需澄清，不再以关键词白名单硬拒普通换词、次日观察、连板指代、银行存款等经营问法。程序负责真实输入绑定、冻结工具声明、只读能力、来源、费用与执行上限；JSON schema不能证明语义分类绝对正确。历史v4及更早仍按各自原有范围规则执行，不以新路由扩大旧请求。页面默认类型、旧助手跑偏正文与模型goal不构成新的用户授权。

第一请求只提供严格函数`plan_stock_task`，required且禁止并行计划；只输入真实用户问题/近期真实用户、已核验证券身份、本次执行时间和经ISO日期校验的observation_date，不发送本地行情报告、旧助手正文或伪user页面元数据。参数为purpose/current_user_quote/context_user_quote/goal/reads/web_query/web_reason；新建请求的quote枚举绑定当前完整问题和空串/最近一条真实问题，控制层继续逐字核对，不能跳过中间新话题；observation_date仅供“这一天”等日期指代，不提供股票领域授权。控制线程先验证整个计划，持久化accepted_stock_plan与带输入/冻结能力摘要的semantic_scope，再顺序执行计划中的只读工具；多个计划、计划与普通调用混批、重放或非法字段均不先读取任何一项。领域识别与原有第一次工具规划合并，不另起分类模型HTTP；普通资料问题仍通常2至3次请求，概念/招呼计划后第二请求流式，域外/澄清仅一次短回复。

唯一worker的AI控制线程执行只读工具`read_market_data/check_data_availability/read_stock_research/read_stock_quote/read_stock_trend/read_limit_up_data/read_node_replay/read_market_detail/read_intraday_data`，网络线程通过有界队列等待结果，不直接打开SQLite或行情。today由工具按北京时间实时解析；not_due与not_collected不同。每轮仍最多3次provider请求；v4/v5以ai-local-tool-budget-v2分别限制3次实质资料读取、2次独立可用性检查，真实本地读取总数最多5次。max_local_tools=5继续表示总额，嵌套local_tool_budget同时冻结分类上限；旧无嵌套协议仍按原max_local_tools总额最多3次，不扩大旧轮次范围。check_data_availability及read_market_data(section=availability)均为可用性检查，其余已声明只读函数为实质读取。read_market_data的summary已包含各时点可用性，通常无需再独立预查。可在一个provider回合提出多个本地调用，控制线程顺序执行，同一问题内相同查询复用既有结果，缓存不绕过范围门禁。每个工具结果最多24KiB，完整provider请求96KiB；第三次请求不再暴露新的本地函数，必须基于已有结果回答。

`read_intraday_data` 在同一次实质读取中串联所选时点之前已留存的竞价、盘中观察和午评；查询全天或收盘时再加入该日正式收盘发布与午间至收盘对照。`read_market_data(section=noon|close)`同样附带对应的累计证据，午评截止使用该快照实际采集结束时间，不写死11:30，且不混入下午或后来发布的事实。返回保留各阶段日期、截止、来源SHA、状态与缺口。24KiB上限内使用共享字段名和来源引用压缩重复结构，优先移除可选代表样本；必要阶段仍超限则明确报告容量缺口，不能静默删除时段。

`read_market_detail` 新建轮次的分区包括 `auction`、`noon`、`dragon_tiger`。竞价与午评按该时点原始完整留存集合先查询后截取，至多返回30只股票、12个方向；指定代码/名称优先匹配。龙虎榜沿用单日与三日累计区间，席位、机构及来源游资标签分别表达，不推定账户身份。原始缺口、权限或SHA不匹配不以当前目录、后来的报价或网页补写。旧轮次仍只使用原冻结的工具与分区枚举。其他能力和返回上限见[执行流程](../docs/AI对话执行流程.md)。

本地额度用完时，合法调用回传state=not_read、reason_code=tool_budget_exhausted的普通缺口；这表示本轮没有执行此项，不是资料不存在、not_collected或not_due。不得在合法批次的第四项直接抛agent_tool_limit或丢掉后续函数结果；本批每个合法function_call都须配齐call_id对应的function_call_output，包括缓存和未读取缺口。下一次已有名额中的provider请求移除工具并使用本轮冻结的finalize_system_prompt，直接总结已经取得的资料及具体缺口，不再申请额外web；不增加第四次provider请求。未声明工具、非法参数、每日模型费用或次数不足、Key/模型变更、取消、股票范围与搜索授权仍保持原拒绝规则，不因软化本地额度而放宽。

联网可以由首个已接受领域计划提出，或在读取资料后提出`request_web_search(query,reason,purpose,user_quote)`；purpose及整条真实用户引用继续匹配控制层已接受计划。本地数据不足不是范围拒绝，不允许用网页另一口径冒充用户指定的本系统统计。规划本身不搜索；仅本应用已接通原生搜索的GPT-6.1 Sol后续获得一次hosted web_search，其他常用模型列表存在不代表已验收搜索能力。固定官方域、原生来源校验和费用预留沿用原契约；无交易、文件、SQL或写业务工具。

每次provider请求发送前单独预留并记录`ai_request_receipt`，完整usage后先结算再核验下一次；父agent任务不再重复计入预算。第一阶段不预留搜索；规划后真正暴露hosted工具时才追加其保守内容费与工具费。已发送未知费用保留pending；中断不重发，人工新提问是新尝试。默认限额、Key保护、固定官方API/TLS/禁止重定向保持不变。

跨API流式使用036的`ai_task_event(task_id,seq,kind,data_json,at_ms)`。只有AI控制线程写入事件，seq从1单调增加，kind为status/tool/delta/error/done；流式正文按 250 ms 或约 1 KiB 合并，每个 delta 至多 1024 个字符。HTTP SSE传输允许协议帧开销，单次最终Responses对象仍最多192KiB，文本累计最多64KiB，逐轮保存封套最多256KiB。常规总截止沿用用户配置，部署显式`SHIXU_AI_AGENT_TIMEOUT_SECONDS=60|120`可覆盖一般轮次总截止。新建完整复盘轮次的总时限为 240 秒，连接与无数据等待仍受普通超时限制。

只读`GET /ai/tasks/{id}/events?after=seq`支持Last-Event-ID、断线重读，不重新调用模型。终态事件过期也返回done与最终message_id；done补帧的seq可等于最后seq或为0。delta正文按Unicode文本存储，引用按最终原文码点对齐；流正文与最终正文不一致时失败并保存partial，不把来源绑到另一段文字。完成事件约15分钟后有界清理；删除或到期立即清stream正文，费用回执保留。

### 生成结束与断点边界

- 模型流按 UTF-8 字节组帧。需要显式 `response.completed` 及相符的 `status:completed`。裸 EOF、孤立的 `[DONE]`、失败事件、错误、未完成原因、未完成的消息或函数调用都不能证明成功。长度原因返回 `output_truncated`。若长度受限的终态正文明确包含所有已见增量作为前缀，保留多收到的末段并继续标记为片段。
- 可见增量须与成功终态正文一致，包括终态意外为空的情况。无增量的有效终态可以补发正文。规划阶段的临时话术可丢弃，只执行完整核验后的工具计划。早于 v5 的冻结任务允许纯工具响应附带可见进度，仍需后续确认的正文才能完成整轮。
- 每轮可见文字跨子请求合计最多 64 KiB。超过上限时保留已收到的完整 UTF-8 前缀，记 `stream_limit`。最终正文非空且与控制线程已写入的片段逐字一致才可成功。网络线程结束后控制线程再排空队列，避免末批文字漏存。若 256 KiB 审计封套放不下，保留 `ai_message.text` 和明确缺口，舍弃过大来源或冗余副本，标为未完成。首个失败原因保留，只有归档超限时记 `archive_limit`。两种情况下均以 `source_context.archive_reduced:true` 表明来源未完整保存。
- 页面按会话、任务与连续序号接收。重复包丢弃，缺号从最后连续位置重读。仅归档补帧 `done.final:true` 可以跨过已清理序号。客户端不将传输结束视为正文已读全，最终以同任务会话消息为准。未确认时提供只读恢复，不自动重发。
- 显式续答使用同一会话的最新未完成消息，详见[工作台契约](ai-workbench-v1.md#断点续答与只读恢复)。多次触顶按已存的相邻提问与断点关系追溯原问题，末段作为助手消息标记，不能用于授权。完整复盘或消息首问的续答经过领域计划后可重新核对原观察日资料。续答不启用网页搜索或预测复核卡，不累积旧片段，不沿用附件。模型仍可能截断、拒答或未能接上原句。
- 成功、用户本次首问授权和有效同日预测资料都是登记预测的必要条件。失败、丢失片段、部分归档和恢复中断时，即使已有可解析的预测行也不登记。排队中停止的任务清除未发请求与预留，已发请求保留原回执与待核费用。

最终消息新增`response_type:agent_answer,text,partial,source_context,tool_traces,citations,sources,interpretation:null`。source_context含page_anchor、执行request_time、提交submitted_request_time、tool_results、web；web的page_as_of与实际查询resolved日期分开，未明确请求日期为null。tool_traces记录本轮工具名/状态/日期/摘要，不在普通聊天展示内部执行清单，不把旧会话全库当本轮来源。原始final文本、实际used_context和提示词在该消息本地封套保存；不宣称全部数字已机器核验。取消/失败/进程中断保存已收到partial和已完成工具，未完成费用保持未知。

进程恢复不重发已sent子请求；标准恢复脚本关闭AI，将子请求标中断、先归档真实partial再清理临时事件，保留费用与原有会话历史。036已登记，不能改写其SHA；旧035不变。

原生网络来源现仅保存正文实际引用的条目。本次completed响应中的原生url_citation提供URL、title和位置；每项仍须匹配冻结域名范围并通过URL/索引校验，不采用正文自写链接。额外include.sources是consulted清单，不再要求与原生被引URL逐字相同，避免追踪参数、转址或官方PDF别名造成误拒；这是对[官方引用与sources语义](https://developers.openai.com/api/docs/guides/tools-web-search)的实现选择，不代表已逐字读取PDF或事实核验。每个保存来源标provenance=native_annotation，consulted_match表示是否精确匹配该清单，未匹配时annotation_only=true；不自行改写原生被引URL。未引用候选再多也不因旧24项小上限拒绝整份回答；不合法的未引用候选排除并计数。完整响应仍受192KiB约束，实际引用最多48条，含引用与被引来源的保存封套仍最多64KiB。

`source_context.web`增加内部来源计数：`consulted_source_count`为已完成查询的供应商候选记录数，`retained_source_count`为保留的被引唯一来源数，`omitted_unreferenced_source_count`为未引用的有效唯一URL数，另有`invalid_unreferenced_source_count/duplicate_source_count`。`annotation_only_source_count`记录未与consulted清单精确匹配的原生被引唯一来源数。这些计数用于核对，不在聊天正文新增审计面板。来源验证失败仍记录已收到usage，搜索内容费用无法核清时保留pending和原预留；历史failed任务不回填、擦账或自动重试。

流式终态以`response.completed.output`为准，不按之前`output_item.done`的下标覆盖状态、来源或正文。仅可按同一reasoning item ID补齐终态缺失的encrypted_content，不能覆盖终态已有值。供应商可能在达到max_tool_calls后保留被忽略的尝试：仅当整体response已completed、已有恰好一次completed查询、额外项全部位于该完成查询之后且为searching/in_progress、没有sources时，才忽略这些额外项并记录`ignored_attempt_count`。额外项的URL仍须安全，但不提供引用依据；只有本次终态的原生annotation提供引用，不能从该尝试URL或正文自写链接建立来源。唯一查询仍未完成、额外项含sources或真实completed查询超过一次时继续拒绝；新agent的hosted轮无completed调用也拒绝，历史auto无搜索回答保持兼容；调用数、预算与历史账单不变。

计划拒绝另在`ai_task.result_json.agent_diagnostic`保留程序白名单的version/stage/code/path，区分首轮结构、日期、引用、联网字段及执行层拒绝。不得存原始参数或任意供应商文本；诊断不进入API、SSE或会话正文。终态仍清空request_json，诊断随任务费用审计保留，不另设原文副本。
