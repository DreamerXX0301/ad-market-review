<div align="center">

<h1>冒险的梦想家</h1>

<p><strong>本地 A 股复盘工作台</strong> · 从盘中回放到收盘核对</p>

<p>
<a href="docs/界面导览.md">界面</a> ·
<a href="#开始使用">上手</a> ·
<a href="docs/Docker部署.md#全新安装">Docker</a> ·
<a href="docs/README.md">文档</a> ·
<a href="https://github.com/DreamerXX0301/ad-market-review/releases/tag/v0.2.1">下载 v0.2.1</a>
</p>

</div>

<picture>
  <source media="(max-width: 540px) and (prefers-color-scheme: dark)" srcset="docs/images/mobile-overview-dark.png">
  <source media="(max-width: 540px)" srcset="docs/images/mobile-overview.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/overview.jpg">
  <img alt="复盘台收盘速览。时间轴下方展示上证、深证、创业板和科创 50 指数，主图是上证指数日 K 线" src="docs/images/overview-light.jpg" width="100%">
</picture>

**下午两点看到的主线，到收盘还在吗？** 在复盘台选定一个交易日，点时间轴上的 **14:00**，看哪些股票新封、哪些开板。再点 **收盘**，对照当时的名单、板块表现和正式收盘价。缺了哪一档，页面就标明哪一档没有留存。

[浅色总览](docs/images/overview-light.jpg) · [深色总览](docs/images/overview.jpg) · [手机界面](docs/界面导览.md#在手机上回看) · [盘中回放](docs/盘中午评与快捷操作.md)

<a name="近期新增与改进"></a>

## 源码版新增功能

> 本分支采用 [schema62](docs/版本升级与回滚.md#schema62)。下列功能已纳入 **v0.2.1**，部分截图保留旧版操作示例。另见[发行版界面](#发行版界面)和 [Docker 安装](#docker-安装)。

[![源码版个股日 K，右侧并排展示筹码测算、报价、事件和公告](docs/images/stock-detail.png)](docs/images/stock-detail.png)

| 想做什么 | 从哪里开始 |
| --- | --- |
| 看单股分时和分钟 K | 在个股完整图切换[今日或五日分时与分钟回放](docs/个股分时与筹码.md)。今日分时仅在本次查看期间按分钟刷新，可能延迟。筹码按已核验的日换手和量价估算。 |
| 用中文起草规则 | 在策略管理点[AI 写策略](docs/策略管理.md#用一句话起草和续改)。默认本地解析，核对差异后再决定是否应用、保存或运行。 |
| 看主线与弱市抱团 | 从[核心观察](docs/核心观察主线与抱团.md)切换主线追踪和观察名单，按原日档案核对成员、角色与走势。 |
| 从早到晚核对消息 | [快讯与日历](contracts/market-news-events-v2.md)分开当时已知和事后补收。新装、升级与标准恢复均默认关闭滚动快讯。 |
| 对照热度与公告 | [个股热榜](docs/盘面使用与数据核验.md#个股热榜怎么看)并排显示三家名次。[同花顺复盘资料](docs/同花顺复盘.md)可在个股、快讯、竞价和龙虎榜等原页面查阅。 |
| 先看行情，再等补充 | 选择[盘后分批更新](docs/自动午评与盘后复盘.md#盘后分批更新)。15:30 起先查数据，17:00 起核验正式行情，晚间另查异动和公告。 |

[新版界面与操作](docs/界面导览.md#源码版新增功能) · [个股资料来源、额度与留存开销](docs/个股分时数据源与性能评估.md) · [v0.2.1 变更](CHANGELOG.md#v021)

<a name="界面预览"></a>

## 发行版界面

| 盘中观察 | 个股完整 K 线 |
| --- | --- |
| [![14 点快照与 13 点 30 分对照，分列新封、开板和本档方向](docs/images/intraday.png)](docs/images/intraday.png) | [![个股日 K、均线、成交量、BOLL、KDJ 和 MACD 同屏显示](docs/images/stock-chart.jpg)](docs/images/stock-chart.jpg) |
| 从[方向原档](docs/主线生命周期.md)点进个股，保留当时的时间和参考价。 | 在[图表工作台](docs/图表工作台.md)切换日、周、月，逐根核对价量和指标。 |

[行业与概念](docs/images/sectors.png) · [策略编辑](docs/images/strategy-editor.jpg) · [我的自选](docs/images/watchlist.jpg) · [数据覆盖](docs/images/data-coverage.jpg)

顶部总览和本节图片取自 v0.2.0 界面和 2026 年 12 月的本地行情存档。展示用自选与内置策略在独立环境中创建，安装包不带行情、个人记录或账户凭据。

## 开始使用

**第一次安装**，从 [Docker 全新安装](docs/Docker部署.md#全新安装)开始。已有实例先按目标版本查[升级与回滚](docs/版本升级与回滚.md)。只浏览公开站点时，可以直接从第 3 步开始，站点不提供数据源和模型管理。

1. **接入行情**　打开「数据 → 数据源 → 行情数据源」，保存自己的扶摇 Key 并验证所需能力。全市场初始化需要可用的扶摇权限。[各来源能做什么](docs/数据源与权限.md)
2. **手动初始化**　在「数据中心 → 首次初始化」核对范围，完成后看「数据覆盖」。默认目标近五年，各来源的实际起点、连续性和缺口分别显示。
3. **选一天复盘**　「复盘台 → 盘面总览」默认看最近已发布的收盘。手选历史日期后，盘面各页共用这一天。用「速览」看变化，切到「完整」查样本、来源和缺口。
4. **沿着名单查个股**　在「行情 → 行业与概念」核对指数日期和成员采集日。点股票名看资料，选「完整看图」查走势，点星标加入自选。
5. **留下可复查的条件**　在「策略 → 策略管理」创建默认策略或自己编辑。运行后点「查看依据」，确认候选，再决定是否跟踪。第二天可分别查看自选加入基准和策略事件价。

> **为什么有日线却看不到当时的盘面？** 首次初始化可取得历史日线。竞价、盘中与午评只有当时保存过才能回放。要从下个交易日起留档，请在「数据中心 → 自动计划」按需开启，盘中观察单独保存。新安装与恢复副本默认关闭这些计划。[时间与开关](docs/自动午评与盘后复盘.md)

## 主要功能

| 想弄清的问题 | 从这里开始 |
| --- | --- |
| 昨日连板股今天怎样开？ | [竞价](docs/盘前竞价.md)按昨日板高、行业和题材看高开、平开、低开与无价样本，再用[午评](docs/午评快照.md)对照收盘。 |
| 指数和多数股票走得一样吗？ | [市场情绪](docs/市场情绪.md)分开看市场广度和短线反馈。[涨停梯队](frontend/src/features/desk/DeskLadder.md)、[炸板结构](docs/炸板结构与后续反馈.md)和[龙虎榜](docs/龙虎榜设计方案.md)提供名单与依据。 |
| 热点延续了多久？ | 从[主线复盘](docs/主线复盘.md)比较主观察和挑战者，再看[跨日演变](frontend/src/features/desk/跨日演变.md)与[昨日判断复核](docs/昨日判断复核.md)。 |
| 两个题材有哪些共同成员？ | [题材库](docs/题材目录与联合查股.md)支持交集与并集。[板块行情](docs/板块行情与成员档案.md)分别核验指数价格和成员档案。 |
| 怎样把观察写成规则？ | [个股和板块策略](docs/策略管理.md)可组合日线、完整周线与完整月线条件。两类跟踪各自独立，个股还可做历史回测。 |
| 关注后发生了什么？ | [我的自选](docs/界面导览.md#我的自选和策略跟踪)保留加入价。[盘中监控](docs/盘中监控.md)记录触发时的报价，[核心观察](docs/核心观察.md)按组回看采样，[策略跟踪](docs/个股策略跟踪.md)保留每一轮的事件。 |

<a name="ai助手直接提问继续研究"></a>

## AI 助手

在完整自建版的「数据 → 数据源 → AI 模型」配置并验证可用服务。从复盘台或个股研究带入日期和标的，也可以直接在「研究 → AI 助手」提问。

> 这一天 14:00 相比 13:30 有哪些新封板？其中哪些到收盘还封住了？请把缺档的股票单独列出来。

模型设置中可核对[五款 OpenAI 模型与文本费用](contracts/ai-openai-models-v1.md)。助手按问题读取已留存的资料。发送问题和附件会把相应内容交给所选模型服务，验证、提问和联网搜索可能计费。阅读已保存的历史无需重新生成。助手没有下单能力。

[配置与用法](docs/AI研究与复盘使用说明.md) · [资料和费用如何核对](docs/AI对话执行流程.md) · [提问流程图](docs/images/ai-research-flow.png)

## Docker 安装

[**v0.2.1 发行页**](https://github.com/DreamerXX0301/ad-market-review/releases/tag/v0.2.1)提供 Linux amd64 / arm64 镜像信息和安装附件。使用 [docker-compose.yml](https://github.com/DreamerXX0301/ad-market-review/releases/download/v0.2.1/docker-compose.yml) 和同版 [release-image.json](https://github.com/DreamerXX0301/ad-market-review/releases/download/v0.2.1/release-image.json)，按[完整安装命令](docs/Docker部署.md#全新安装)生成独立主密钥，先验收 API，再启动唯一的 worker。默认入口为 <http://127.0.0.1:8788>。

发行镜像对应数据库 **schema62**。v0.2.0 镜像为 schema61。已迁移到 schema62 的业务库不能交给旧版镜像打开。早期本地版本 `21557b5` 同为 0.2.0，数据库为 schema60。升级按[完整提交、迁移和镜像摘要](docs/版本升级与回滚.md#schema62)核对，先在独立副本验证。

## 源码运行与开发

在全新检出的源码目录准备 Node.js 22.12+、npm、uv 和 Python 3.13–3.14。Python 加载的 SQLite 须通过[运行库检查](docs/部署与运维.md#本机首次启动)。

```bash
./scripts/dev.sh
```

脚本安装依赖、执行迁移、构建前端，再启动 API 和一个 worker。按 Ctrl+C 停止。已有原生安装请用[原生服务入口](docs/部署与运维.md#已有原生安装电脑重启后启动)。

<a name="数据如何流转"></a>

### 工程亮点与性能优化

React、TypeScript 和 Vite 构建前端，FastAPI 提供接口。SQLite 保存策略版本、任务、跟踪和研究记录。唯一 worker 负责写入行情并发布不可变的 Parquet 文件，分析查询使用 DuckDB。相同输入的已完成选股可以复用，输入变化后重新核验。

[数据如何流转](docs/架构与模块边界.md#从取数到回看) · [复用和失效条件](docs/架构与模块边界.md#哪些工作可以复用) · [数据库与数据流](docs/数据库与数据流.md) · [日期切换与选股性能](docs/日期切换与选股性能.md) · [存储与增量](docs/存储与盘后增量优化.md)

## 数据留存与使用边界

- **日期与范围**　日内报价与正式收盘分开。今天的成员名单不能补作历史归属，板块指数成交额也不能当成净流入。
- **价格与缺口**　图表可按报价序列展示指标。策略、跟踪、回测按各自的严格交易日和复权口径计算。缺报价、缺成员或预热不足时保留未知。
- **授权与隐私**　行情、消息与模型服务各有授权范围。请单独保管主密钥，勿上传凭据、业务库、私人策略或原始响应。
- **研究用途**　自选涨幅、策略表现和回测结果不等于账户收益。项目不执行实盘交易，图中标的仅用于演示操作。

## 文档导航

| 使用工作台 | 维护实例 | 参与开发 |
| --- | --- | --- |
| [界面导览](docs/界面导览.md) · [盘面核验](docs/盘面使用与数据核验.md) | [数据中心](docs/数据中心说明.md) · [部署与运维](docs/部署与运维.md) | [贡献指南](CONTRIBUTING.md) · [前端说明](frontend/README.md) |
| [功能与数据边界](docs/实现范围与数据边界.md) | [升级与回滚](docs/版本升级与回滚.md) | [安全说明](SECURITY.md) · [交付与验收](docs/交付与验收.md) |

[**查看全部文档**](docs/README.md) · [版本记录](CHANGELOG.md) · [GitHub Releases](https://github.com/DreamerXX0301/ad-market-review/releases)
