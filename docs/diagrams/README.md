# 公开配图的版本与更新方法

[项目首页](../../README.md) · [界面导览](../界面导览.md) · [公开图片验收](../交付与验收.md#文档与公开图片)

## 界面图

本组界面使用 [v0.2.0 前端](https://github.com/DreamerXX0301/ad-market-review/tree/v0.2.0/frontend)（`66a2c6bf`）和本地留存的真实行情。图中的日期是观察日。自选示例在独立展示库手动加入，策略为系统内置示例。AI 图停在发送前，自动计划图展示尚未开启的设置。手机图使用窄屏浏览器视口。

| 页面 | 图中范围 | 可放大的原图 |
| --- | --- | --- |
| 盘面总览 | 2026-12-25 收盘 | [浅色](../images/overview-light.jpg) · [深色](../images/overview.jpg) · [手机浅色](../images/mobile-overview.png) · [手机深色](../images/mobile-overview-dark.png) |
| 竞价、午评与盘中 | 2026-12-18，14:00 对照 13:30 | [竞价](../images/auction.png) · [午评](../images/noon.png) · [盘中](../images/intraday.png) · [手机](../images/mobile-intraday.png) |
| 情绪与方向 | 2026-12-25，成员另看采集日 | [市场情绪](../images/emotion.png) · [涨停梯队](../images/ladder.png) · [行业与概念](../images/sectors.png) |
| 个股与观察 | 2026-12-25 | [完整 K 线](../images/stock-chart.jpg) · [我的自选](../images/watchlist.jpg) |
| 个股策略 | 三条内置示例，打开「三倍量观察」 | [列表](../images/strategies.jpg) · [编辑](../images/strategy-editor.jpg) |
| 资料与设置 | 提问草稿、12 月 25 日覆盖范围、计划保存方式 | [AI 助手](../images/ai-draft.png) · [数据中心](../images/data-coverage.jpg) · [自动计划](../images/automatic-plans.png) |

### 源码版补充

[新增界面导览](../界面导览.md#源码版新增功能)使用 `4e9c584b` 前端，独立于上述镜像图。版本升级见 [schema62](../版本升级与回滚.md#schema62)。

| 页面 | 展示内容 |
| --- | --- |
| [个股图表](../images/stock-detail.png) | 2026-12-25 日 K，打开筹码估算和资料栏。 |
| [中文起草](../images/strategy-draft.png) | 本地解析初始界面。未发送模型请求。 |
| [自动计划](../images/after-close.png) | 关闭状态的盘后分批更新。原定时计划仍从 17:00 起可选。 |

### 更换界面图

1. 先确定展示的前端提交和功能范围。用隔离展示库和干净的浏览器配置加载页面，选有真实留档的日期。勿使用个人工作台、验收录屏或测试构造数据。需要授权的来源先核对展示范围。
2. 等待行情、图表、成员名单和字体加载完毕。核对观察日、采集时间、对照档、报价口径及图注。盘中缺档保持原样。手机图检查列表和触控入口，桌面总览同时检查深浅主题。
3. 只保留对外发布的成图。排除姓名、账号、机器路径、聊天记录、私人策略和原始响应，检查文件元信息。使用 `docs/images/` 下的小写英文文件名，单张 JPEG 或 PNG 不超过 2 MiB。新增文件要单独列入仓库允许清单。
4. 优先保留现有图片路径。一起更新本页、首页、导览和对应操作文档的链接与替代文字。检查 GitHub 的浅色、深色和窄屏展示，再用 `scripts/package_release.py` 校验已提交的源码包。

## 流程图

这三张图用项目自有的 SVG 说明操作和数据边界。维护时先改 SVG，再以原始尺寸渲染 PNG。界面和时间以对应版本为准。

| 用途 | 可编辑源码 | 文档用图 |
| --- | --- | --- |
| [交易日自动计划](../自动午评与盘后复盘.md) | [日程 SVG](daily-review-workflow.svg) | [日程 PNG](../images/daily-review-workflow.png) |
| [三倍量观察](../策略管理.md) | [策略 SVG](strategy-evidence-flow.svg) | [策略 PNG](../images/strategy-evidence-flow.png) |
| [AI 对话怎样取数](../AI对话执行流程.md) | [研究 SVG](ai-research-flow.svg) | [研究 PNG](../images/ai-research-flow.png) |

PNG由SVG原生渲染，不依靠模型生成文字。文档生成工具为[resvg-js](https://github.com/thx/resvg-js)，临时使用`@resvg/resvg-js@2.6.2`；该第三方工具采用[MPL-2.0](https://github.com/thx/resvg-js/blob/main/LICENSE)，没有加入应用的前后端运行依赖，没有修改或嵌入其实现代码。字体由生成机器的系统提供，PNG不附带字体文件，跨平台像素可能因字体不同而变化。

从仓库根目录执行以下命令。

```bash
diagram_tools_dir=$(mktemp -d)
npm install --prefix "$diagram_tools_dir" --no-save --package-lock=false \
  --ignore-scripts --no-audit --no-fund @resvg/resvg-js@2.6.2
SHIXU_DOC_RENDER_MODULE="$diagram_tools_dir/node_modules/@resvg/resvg-js" \
  node scripts/render_public_diagrams.mjs
```

生成后逐张查看文字、连线及裁切，使用`scripts/package_release.py`的公开PNG校验核对文件格式与元信息；确认该临时目录没有进程引用后清理它。不要把安装目录、源行情或屏幕验收截图一起提交。
