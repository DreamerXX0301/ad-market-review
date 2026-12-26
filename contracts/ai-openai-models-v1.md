# 常用 GPT 模型目录 v1

目录版本为 `openai-common-models-2026-12-26`。OpenAI 的价格版本为 `pricing-2026-12-26`，DeepSeek 保持 `pricing-2026-11-02`。两者仍共用实例预算和请求次数。

## 可选模型和标准文本费用

应用只接受下表五个模型 ID，按表中顺序展示，最低版本为 GPT‑6.1。版本号高于 6.1 的未审核型号、专用模型和带日期的快照也不能通过自定义 ID 启用。

下表按 2026-12-26 的[官方定价](https://developers.openai.com/api/docs/pricing)和各模型页面核对，单位为美元／百万 token。采用标准短上下文费率和默认 [30 分钟缓存写入](https://developers.openai.com/api/docs/guides/prompt-caching)，不主动指定加速、长保留或 Pro 模式。回执按用量估算，实际金额以供应商账单为准。

| 模型名称及官方来源 | 模型 ID | 输入 | 缓存命中 | 缓存写入 | 输出 |
| --- | --- | ---: | ---: | ---: | ---: |
| [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra) | `gpt-6.3-astra` | 8.00 | 0.40 | 10.00 | 40.00 |
| [GPT-6.2 Astra](https://developers.openai.com/api/docs/models/gpt-6.2-astra) | `gpt-6.2-astra` | 8.00 | 0.40 | 10.00 | 40.00 |
| [GPT-6.2 Sol](https://developers.openai.com/api/docs/models/gpt-6.2-sol) | `gpt-6.2-sol` | 2.00 | 0.10 | 2.50 | 10.00 |
| [GPT-6.1 Sol](https://developers.openai.com/api/docs/models/gpt-6.1-sol) | `gpt-6.1-sol` | 2.00 | 0.10 | 2.50 | 10.00 |
| [GPT-6.1 Terra](https://developers.openai.com/api/docs/models/gpt-6.1-terra) | `gpt-6.1-terra` | 1.00 | 0.05 | 1.25 | 5.00 |

## 目录与选择器

`GET /api/v1/ai/providers` 只读本地。OpenAI 的 `models` 返回上表五项。各项保留 `model_id`、`id`、`name`、`price_state` 和 `price_version`，并提供以下字段。

- `catalog_version` 标识本次审核的模型目录。
- `standard_text_usd_per_million` 含十进制字符串 `input`、`cached`、`cache_write`、`output`，顺序与表头相同。切换选项时显示该模型的标准输入、输出单价。旧接口缺字段时不推算价格。
- `native_search` 来自 `ai_web.supported`，表示本应用是否已接通该型号的原生搜索。与当前保存模型的附件或搜索能力分开。

`discovered_models` 只显示上次留存的账号目录与本表的交集。账号目录不能增加候选项，也不能证明实际调用已获授权。更换模型或 Key 后必须重新验证，再由用户手动启用。验证由唯一 worker 发送固定的小额请求，计入预算。查看设置和切换下拉选项均不探测模型。

## 历史与发送边界

GPT‑6.1 之前的型号从应用选择器移除。升级保留原配置、凭据引用、历史会话、消息和费用。已保存的旧 ID 只能关闭、清除 Key 或另选在列型号，不静默替换。对未列入目录的 OpenAI 型号，新配置返回 422，验证或新建请求返回 409，原因均为 `unsupported_model`。已启用的旧配置可以用同一 ID、不提交新 Key 的关闭请求退役。worker 在发送前再次核对型号，旧排队任务即使保留费率也不能凭此出站。历史回执沿用任务冻结的价格和版本。

五款模型沿用 Responses API、低推理强度、结构化验证、图片输入、流式对话与本地函数工具。应用内原生搜索仍只接通 `gpt-6.1-sol`，遵守[网络来源和计费限制](ai-web-chat-v1.md)。模型更新不改变资料权限、开启新的工具或重置预算。

遇到 HTTP 429，按[官方错误说明](https://developers.openai.com/api/docs/guides/error-codes)检查结构化错误字段。额度不足或硬性支出上限映射为 `quota_exhausted`，频率限制映射为 `rate_limited`。不记录原始错误正文，不自动重试。已发出但缺少用量的请求保留待核状态。
