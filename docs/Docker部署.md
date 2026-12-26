# Docker部署

> **安装示例使用 v0.2.1（schema62）。** 先核对发行附件中的完整提交与镜像摘要。早期本地版 `21557b5` 使用 schema60，升级步骤见[独立副本迁移](版本升级与回滚.md#schema62)。

在 [v0.2.1 发行页](https://github.com/DreamerXX0301/ad-market-review/releases/tag/v0.2.1) 下载附件。该版针对 Linux amd64 和 arm64，完整源码提交见同版附件的 `git_commit`。下文按 [release-image.json](https://github.com/DreamerXX0301/ad-market-review/releases/download/v0.2.1/release-image.json) 的 `pull_reference` 固定镜像。[源码标签](https://github.com/DreamerXX0301/ad-market-review/tree/v0.2.1) · [发行工作流](https://github.com/DreamerXX0301/ad-market-review/actions/workflows/publish-image.yml)

请先在独立副本核对 [schema62](版本升级与回滚.md#schema62)。旧库原定时更新保持不变，分批更新可在自动计划中单独设置。

本镜像提供完整自建工作台，包括数据源配置、行情初始化与增量、自动采集计划、策略和 AI 助手。线上公开站点在部署入口关闭数据源模块与接口，使用已发布行情供浏览。下载完整镜像后，可在自己的实例配置数据源。

升级时保留旧库和匹配版本，使用独立业务副本验证迁移、数据及回滚。详见[版本升级与回滚](版本升级与回滚.md)。

## 全新安装

准备 Docker Engine 或 Docker Desktop、Docker Compose v2 和用于下载附件的 `curl`，以及读取镜像摘要的 `jq`。下面的命令使用 Bash，分步执行，任一步失败请先停下检查。已有实例应先阅读[版本升级与回滚](版本升级与回滚.md)，不要直接复用旧实例的卷。默认只绑定本机 `127.0.0.1:8788`；已有服务占用时先设置 `export SHIXU_HTTP_PORT=8789`。

在空目录安装。先确认没有同名的 Compose 项目或旧卷，换一个工作目录仍可能复用同名卷。下方镜像和附件均可匿名下载。

```bash
mkdir ad-market-review && cd ad-market-review && \
  curl --fail --location --output docker-compose.yml \
  'https://github.com/DreamerXX0301/ad-market-review/releases/download/v0.2.1/docker-compose.yml'

curl --fail --location --output release-image.json \
  'https://github.com/DreamerXX0301/ad-market-review/releases/download/v0.2.1/release-image.json' &&
  SHIXU_IMAGE_REF="$(jq -er 'select(.version == "0.2.1") | .pull_reference | select(test("^ghcr[.]io/dreamerxx0301/ad-market-review@sha256:[0-9a-f]{64}$"))' release-image.json)" &&
  export SHIXU_IMAGE_REF &&
docker pull "$SHIXU_IMAGE_REF"
```

目录已存在时，第一组命令会停止下载。确认文件位于新建目录后再继续。已持有配套源码时，可将其中的 `deploy/docker-compose.yml` 复制到新安装目录。也可运行 `gh release download v0.2.1 --repo DreamerXX0301/ad-market-review --pattern docker-compose.yml`。

创建一个新的、独立保存的主密钥。镜像中自带生成脚本，不要求宿主安装 Python；脚本遇到已有文件会拒绝覆盖。Docker Desktop 需允许挂载此目录。

```bash
umask 077
key_dir="$HOME/.local/share/ad-market-review-secrets"
mkdir -p -m 700 "$key_dir"
docker run --rm --user 0:0 --network none \
  --mount "type=bind,src=$key_dir,dst=/secrets" \
  --entrypoint python "$SHIXU_IMAGE_REF" \
  /app/deploy/create_secret.py /secrets/master.key
export SHIXU_MASTER_KEY_FILE="$key_dir/master.key"

docker compose config --quiet && docker compose up -d api
```

如果目录已存在，不要为了继续命令删除其中的密钥；先核对是不是原安装。原数据源密文需要原主密钥，重新生成不能解密它。主密钥不要放进源码、命名数据卷或公开备份。

打开 <http://127.0.0.1:8788>，或用 `curl -fsS http://127.0.0.1:8788/health` 检查应用名与版本。自定义端口时替换网址中的 `8788`。全新自建库默认启用国家统计局官方日程归档。如需关闭，先在当前终端执行 `export SHIXU_EVENT_CALENDAR_ENABLED=0`。确认页面可用后，再启动唯一的 worker。

```bash
docker compose --profile worker up -d worker
docker compose --profile worker ps
```

`up -d api` 只运行卷初始化与 API，worker 默认不启用。启动 worker 也不会自动创建首次行情任务；在页面配置数据源，再手动初始化。之后可从北京时间 17:00 起手动发起盘后增量，或启用[自动计划](自动午评与盘后复盘.md)。竞价、午评、盘中观察与盘后开关独立，竞价发现也须单独开启；初始及恢复后关闭；不追补跨日任务。不要另开第二个 worker 或让另一项目共用此业务库。

官方日程由唯一 worker 在有效窗口归档。财联社快讯需取得来源使用许可，再设置 `SHIXU_NEWS_CLS_LOCAL_AUTHORIZED=1`。[消息与事件契约](../contracts/market-news-events.md)

在新终端操作时，进入原安装目录并重新导出 `SHIXU_IMAGE_REF`、`SHIXU_MASTER_KEY_FILE` 和自定义的端口、授权开关。默认项目名是 `ad-market-review`，不会沿用开发入口原有项目名。内部 `SHIXU_*` 配置、卷名和容器数据路径保留兼容，不需自行批量改名。

## 已有实例升级到 v0.2.1

以目标实例实际版本、完整提交、schema、最新业务和原有授权为基线。从上一版公开镜像 v0.2.0（schema61）升级只需应用 062，早期同版本号的 schema60 实例还需先应用 061。从 v0.1.30（schema47）升级，核对已有迁移 SHA 后，在独立副本上依次执行 048 至 062。已有 AI 历史、费用、凭据、生肖、策略和快照原件随本实例备份恢复。使用原有的外置主密钥，从已留存来源核对业务和 SHA。

标准恢复清除官方日程的新装默认，发行预演入口 `compose.release.yaml` 默认关闭官方日程采集。正式切换后按实例原有授权配置。公开站点保持官方日程采集的部署开关关闭。

预演只启动API。维护窗口停止旧API和唯一worker后重做最终备份，恢复另一套正式卷，核验同一冻结提交的前端、API与worker再切换。仅在唯一正式实例按原授权恢复[自动计划](自动午评与盘后复盘.md)。新竞价任务在北京时间 09:26 至 09:30 前触发，盘中八档单独授权，午评和盘后保留自定义时间。迁移所需的临时回滚材料应包含业务库、必要的 raw/work、对应源码和独有历史资料。核验独立恢复、文件摘要与业务数据后，按[资料保留规则](版本升级与回滚.md#当前升级资料保留规则)清理已被完整覆盖的临时副本。详见[当前升级路径](版本升级与回滚.md)。

## 镜像与数据

核对 API 和 worker 将要使用的镜像。输出应与同版 `release-image.json` 的 `pull_reference` 一致。

```bash
docker compose --profile worker config --images
```

Compose 会按机器选择 amd64 或 arm64，无需强制 `platform`。GHCR镜像允许匿名访问，拉取镜像不要求GitHub登录；源码仓库及公开Release附件也可匿名下载，但版本附件仍须与实际镜像提交核对。每次新发行须独立核验精确摘要的匿名访问；索引、配置读取或层HEAD检查不能代替完整镜像拉取，回执应分别记录实际完成范围。若镜像返回拒绝访问，先核对版本与包权限，不应把数据源 Key 用作镜像登录密码。[GitHub Container Registry 权限与匿名拉取](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

业务、已发布行情、原始响应、worker 工作文件和密文凭据分别放在命名卷。API 对已发布行情只读，使用独立 work tmpfs 保存进程私有派生文件。盘面小型缓存位于业务卷的 SQLite 同级目录，API 与 worker 可共用。worker 的活动 DuckDB 留在专用工作卷。`docker compose down` 保留数据；**不要加 `-v`、执行卷清理或覆盖原主密钥**。生产备份、迁移与回滚参见[版本升级与回滚](版本升级与回滚.md)。当前入口只监听本机，远程访问需要自行配置认证与反向代理。

250交易日补充清理的依赖图写入worker工作卷的私有临时目录，完成或中断后丢弃。worker另设置 `SQLITE_TMPDIR=/var/lib/shixu/work`，让SQLite排序等临时文件也使用工作磁盘；不能改到 `/tmp` 的内存盘，否则大规模规划仍会消耗容器内存。API的可丢弃缓存与worker工作卷保持隔离。清理预算、来源保护及容量边界见[补充数据250交易日保留](补充数据250交易日保留.md)。

0.1.9起支持 `SHIXU_SELECTION_CPU_WORKERS=0..4`，三份Compose入口向API及worker共同透传，缺省为4；0关闭纯计算子进程，资源较少时推荐0，1仍有进程传输开销。此配置不会自动识别容器资源限制，不改变唯一行情worker数量；非法值降为串行并给出配置警告。详见[选股CPU预算](部署与运维.md)。该能力从0.1.9开始提供；给旧镜像增加环境变量或复制新版Compose不会自动升级算法。

## 公开站点与联系作者

### 公开站点的更新提示

盘后更新期间，已有内容的公开页默认用提示条显示状态，可继续查看已加载内容。首次进入时若尚无内容，核实更新锁后会显示提示窗口。点「关闭」或按 Esc 收起，点「查看状态」重新打开。同一轮后台轮询不会反复弹窗。收起后仍等待维护方确认结果，服务端放行后在原页重读受阻内容。访客无法通过收起提示解锁或停止任务。

公开网关应放行不带参数的增量状态查询与受工作台锁保护的任务活动读取，禁止缓存这两类响应。按任务编号查询进度及确认结果仍由维护方处理。

### v0.2.1 的配置方式

自建版与公开站点共用一次源码构建。完整自建版默认开放数据源配置。公开站点将[站点配置](../deploy/compose.hosted.yaml)作为最后一份 Compose 文件，设置 `SHIXU_AUTHOR_QR_FILE` 指向单独保管的微信二维码 JPG。文件须存在，容器用户 10001 须可读。该配置只给 API 设置 `SHIXU_HOSTED=1`，并以只读方式挂载图片。密钥、二维码和用户数据均不进入发行包或镜像。只需二维码的自建版可单独使用该文件挂载，省略公开站点开关。

在已指定发行镜像摘要、端口与原实例配置的环境中先验证合并结果。实际切换沿用[独立升级流程](版本升级与回滚.md)，并在后续命令中保留两份配置。

```bash
docker compose -f deploy/compose.release.yaml -f deploy/compose.hosted.yaml config --quiet
```

非 Docker 部署仅为对外 API 设置同一开关，并将原图置于该版 `frontend/dist/author-wechat.jpg`。保留现有网关的管理接口限制，前端首页从该 API 提供，切换时刷新首页缓存。开关只限制公开请求，不改变内部 worker 和本机授权。上线前用隔离候选确认右上角「联系作者」能扫码，导航与搜索找不到数据源，`#sources?tab=ai` 回到数据中心，来源管理请求返回 403，正常行情与模型列表可读。详见[公开站点契约](../contracts/hosted-site.md)。

## 维护者发行流程

`.github/workflows/publish-image.yml` 只接受人工 `workflow_dispatch`，限定本仓库 `master`，并要求确认上传。workflow 必须先合入默认分支；版本源码标签及配套Release附件也应绑定同一审核提交，已公开的源码与Release附件可匿名下载；发行写入仍由有权限的维护者执行。[手动事件的默认分支要求](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_dispatch)

下方示例使用 v0.2.1，配套数据库为 schema62。发行前确认 Git 源码标签和镜像标签均未占用，核对目标提交的 `VERSION`、前后端版本与锁文件、运行版本、Docker 和 Compose 默认版本、工作流输入默认值及安装文档。运行 `python3 scripts/export_schema.py --check` 核对该提交的数据库结构。只在 `master` 审定完整提交并明确决定发布后，才使用该提交的版本触发发行。

```bash
gh workflow run publish-image.yml --repo DreamerXX0301/ad-market-review --ref master -f version="$(cat VERSION)" -F confirm=true
```

流程先复用只读 CI，核对根 `VERSION`、前后端版本及完整 Git SHA；之后在原生 `ubuntu-24.04` 与 `ubuntu-24.04-arm` 分别构建。每个平台在隔离空目录运行 API 健康、品牌、版本和首页检查，amd64 另跑14项独立空卷验收；成功后才上传各平台完整提交标签。两个构建都成功，才按精确子镜像摘要创建版本标签与提交标签，已有版本标签拒绝覆盖。没有 `latest`、自动部署或本机服务操作。[Docker 原生多平台构建](https://docs.docker.com/build/ci/github-actions/multi-platform/)

只在需要上传的 job 授予 `packages: write`，用仓库的 `GITHUB_TOKEN` 登录，不要求用户提供新的个人包 Token。OCI labels 和发行 artifact 留存版本、提交、平台摘要与总摘要；Actions 绑定完整提交。首次创建的 GHCR 包可能是 private，仓库维护者须明确设为 public，再独立验证匿名拉取，不能仅凭 workflow 上传成功宣称匿名可用。[GHCR 发布与可见性](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-container-registry)

workflow 不创建 Git 源码标签或 GitHub Release。维护者需另外核对固定版本源码标签与 `release-image.json` 的 `git_commit` 完全一致，再将该提交的配套Compose文件及本版 `release-image.json` 作为Release附件交付；源码完整SHA也须与镜像OCI revision一致。公开Release附件可匿名下载，GitHub CLI只是可选的便利工具，也可直接交付经核对的文件。不要将 `master` 上的 Compose 当成某个旧镜像的发行配套文件，安装文档应指向本版公开附件，不能把尚未发行的地址写成已可用。

CI 本身不部署、不开来源取数，也不操作现用数据。发行检查不能代替真实升级演练；schema 变化后的回滚需要旧镜像、切换前备份和独立恢复卷。

源码包的图片范围保持严格限定：公开界面示例位于 `docs/images/`，应用图标仅额外允许用户授权的 `frontend/public/favicon.jpg`。该图标同样检查JPEG结构、大小、元信息及尾部载荷，不因此开放任意二进制文件；私人验收截图和运行数据仍不进入发行包。

## 向部署方交接

交接时同时给出：已审定的完整40位 Git SHA、应用版本、对应 Actions 发行链接及 `release-image.json`、`pull_reference` 总摘要、amd64/arm64 子摘要、配套 Compose 的源码版本，以及匿名拉取是否已独立核验。未发行时明确写“仅源码已合入，镜像待发行”，不得用旧版摘要声称包含新功能。`/health` 只提供应用名和版本，不能证明源码提交；应将镜像 OCI 的 `org.opencontainers.image.revision` 与发行回执的完整 SHA 对照。

候选仍需在独立恢复副本上做功能验收，入口见[部署与运维：新增功能验收](部署与运维.md#新增功能验收与版本交接)。交接记录区分源码检查、镜像发行、独立恢复验收和正式切换的完成状态；发行回执中的 `deployed: false` 与 `anonymous_pull_verified: false` 不能当作已部署或已匿名验收。
