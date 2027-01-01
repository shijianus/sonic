# Sonic 2.2.0 功能优化审计、整改与验收报告

审计日期：2027-01-01 UTC／2027-01-02 Work（UTC+08:00）。执行顺序：保存现场 → 修复前审计 → 浏览器复现 → 整改 → 冻结提交 → 本机完整回归 → GitHub / Cloudflare → 真实网络核验 → 报告归档。

**交付判断：本轮审计范围内的整改、冻结候选与独立公网预览验收通过；正式生产仍为NO-GO。**

本报告的“通过”有明确范围：应用候选版、隔离预览和正式生产分别判断。合成测试音频的成功不代表商业音源、账号登录或生产容量已经验收。

## 1. 版本、范围与证据

| 项目 | 实际审计对象 |
|---|---|
| 进入时分支 / HEAD | `codex/audit-20261231` / `ba315470f303f7a268311034720890b018d4f8bd` |
| 本轮功能提交 | `f80394b272ba462884a85109d60000f30bdb815c`：完整歌手名；`c47313dbc106cc6e25b4dfefb0a27ad906a0868f`：自适应卡片、桌面/手机歌单及 MV 完整名称 |
| 最终应用候选 | **`f85c2814d83e3d53b57a944eb8f52e4b9d2bb9d2`**：另含 Tailwind 固定扫描输入 |
| 实际工具 | Node **22.22.2**、pnpm **10.34.5**、Playwright **1.56.1**；本机系统 Chrome；Linux Chromium/Docker 另由真实 CI 验证 |
| 范围 | 前端完整单元与浏览器套件、网关/鉴权/播放/安全/推荐/恢复、构建和包、三套依赖、Pages/Engine 联调及公网预览 |
| 保留的原有工作 | `PLAN.md`、`reports/pqc-audit-20261230/`、`scratch/probe-20261222/`；未改动、未加入提交或应用发布包 |
| 不包含 | 未提供的商业歌曲和歌词、真实 OAuth 登录、生产数据变更、正式生产晋级、真机/屏幕阅读器穷举 |

用户本轮明确要求 GitHub 推送、Cloudflare 发布和公网验证，优先于本地 AGENTS.md 的远端限制；仅使用已有授权，没有注册账号或交互登录。本机测试服务仅监听 loopback，结束关闭；Cloudflare 发布限定独立 `sonic-staging` Preview。

修复前问题表：[BEFORE.md](reports/audit-20270101/BEFORE.md)。可携带证据：[summary.json](reports/audit-20270101/summary.json)、[测试账本](reports/audit-20270101/test-ledger.json)、[视觉矩阵](reports/audit-20270101/visual.json)。完整本机原始日志、首次失败、trace、发现/执行 JSON 位于 [review-20270101](reports/audit-current/review-20270101/)；该目录已被仓库忽略，不公开账号信息和机器路径。复制仓库本身不会保留这部分原始证据。

逐例清单：[895项根/Player测试](reports/audit-20270101/unit-checklist.json)、[148项分环境浏览器执行](reports/audit-20270101/browser-checklist.json)。后者包含134项Mock、6项本机Pages、6项公网Pages、2项公网抽屉，存在功能重叠。

## 2. 修复前发现与本轮整改

| ID / 级别 | 事实、影响 | 完善及验收状态 |
|---|---|---|
| N01 / P1 | 原 REPORTS.md 仍写早期基线、远端“待回填”，与实际提交和证据不一致 | 重写本报告，逐项绑定最终应用 SHA、CI、不可变预览和真实结果；保留旧报告于 Git 历史和本机备份 |
| N02 / P1 | 默认 Node 24.14.0 不满足项目 engines，也不是 `.nvmrc` 指定版本 | 正式测试改用已有 22.22.2；每个执行记录包含真实 Node、命令、时间及退出码 |
| N03 / P1 | 默认 SSH 代理命令在 PowerShell 中报 `exec` 不存在，远端读取失败 | 使用命令级现有 SSH 设置成功读取/推送/再读 ref；未改全局 Git/SSH 配置、未强推 |
| N04 / 验证 | 旧报告的通过数不能证明当前 HEAD | 重新执行正式入口、根全量、Player、Mock、Pages、制品及公网；不叠加重叠套件伪造覆盖数 |
| N05 / P1 | 首页 ArtistCard 仍 `truncate`；新增浏览器用例在旧产物实际失败：`white-space: nowrap` | 歌手名允许自然换行和连续长词断行；旧失败与修复后证据均保留 |
| N06 / P1 | 第一版只去省略，820px 八列布局使卡片约40px宽；移动独立模板也仍截断 | 桌面改按可用空间自动分列，卡片至少96px；移动名称96px换行；820/1024/1440及360/390px实测 |
| N07 / P1 | 同屏截图发现 MV 标题省略；HeroCard 与移动歌单名称受两行限制 | MV/歌单名称移到封面下方自然文流，完整换行；保留封面比例、播放入口和核心计数；补长名/长词/实际裁切检查 |
| N08 / P1 | 493项原始发布输入相同，Engine一致，但无.git归档前端重建多约61KB CSS、837条规则，制品不同 | Tailwind 改为 `source(none)`，显式扫描 `player/src` 和入口页；最终重建比较结果见第4节，保留首次失败 |
| N09 / 稳定性 | 第一轮公网音质5/6：按钮等待稳定约15.8秒，15秒夹具自然结束，随后请求下一录音 | trace确认原录音16:07:31.702开始、下一录音16:07:47.252开始；不删曲目ID断言、不加自动重试、不延长超时；完整复查及最终同版公网结果单列 |
| N10 / 本机一致性 | 主工作目录仍有440个既有CRLF文本，与按.gitattributes新检出的LF候选语义相同、原始字节不同 | 先核对所有发布输入无Git内容修改，再仅将CRLF转换为候选已有LF字节；493项输入摘要现与冻结候选完全一致。用户原有未追踪文件不在转换范围；见worktree-line-endings.json |

本轮没有把已有修复冒充新工作。进入时已包含播放插播/跨来源收藏、筛选请求代际、移动搜索布局、可拖动筛选滑块、减少动态效果抽屉和 Sidecar CI 审计；这些功能通过本轮回归再次核验。

## 3. 测试范围与判定规则

- 核对进程退出码、原始日志、发现/执行清单、跳过、重试、未捕获错误及 PNG。JSON 的 `success:true` 单独不能判通过。
- Mock 仅验证前端 HTTP 契约；Pages 联调实际经过本机中间件/Functions；编译 Engine 实际发 HTTP 并使用隔离 SQLite；公网实际请求 Cloudflare。
- 播放验证读取真实媒体元素：非空媒体请求、WAV 解码、`currentTime` 推进、暂停/恢复、Seek、曲目身份、音质、收藏重载、本地 Blob 恢复和歌词；不以“播放中”图标替代。
- 音频仅为仓库现有 synthetic / WAV 夹具。浏览器测试阻断其目标 origin 之外的请求，没有抓取商业歌曲。
- 根693测试 = 安全200 + 推荐43 + 播放/配置40 + beta410；Player202另列。脚本断言、重复运行与浏览器数量不能相加当成独立单元覆盖率。

## 4. 完整测试账本

所有原始执行记录在上述本机证据目录的 `*.result.json`；便携账本保留命令/时间/退出码并去除机器路径。

| 检查 | 本轮结果 | 证据 / 限定 |
|---|---|---|
| `npm test` 正式入口 | **PASS / exit 0**，最终SHA完整执行 | 最终 `verified-aggregate.log`：前后端类型、Gateway/Auth/Cover/Engine及全部根套件 |
| 根原生全量 | **33文件 / 693通过 / 0跳过 / exit 0** | `root-full.json`；审计起点同逻辑测试。最终正式入口再次运行693项 |
| Gateway / Auth / Cover / Engine脚本 | **100 / 44 / 28 / 54通过** | 正式入口；供应商由本地夹具提供，不能冒充商业来源在线测试 |
| 最终 Player 单元 | **21文件 / 202通过 / 0跳过 / exit 0** | `verified-player.json` |
| 最终类型检查 / ESLint / 主题规则 | **PASS / exit 0** | 主题基线449条命中，24条失效 allowance；通过不代表零技术债 |
| 旧产物新增长名测试 | **FAIL，已复现** | `home-name-before.log`及失败PNG；不删除原失败 |
| 桌面/手机新增长名专项 | **2/2通过** | 同一用例内部覆盖5个宽度、歌手/歌单/MV名称；已纳入最终全量 |
| 第一轮工作目录Mock | **132/133，FAIL** | `mock-execution.log`；搜索页加载超时，期间工作产物被重建；该轮不计最终验收 |
| c47313d冻结Mock | **134/134通过** | `final-clean/mock-receipt.log`；0跳过/重试，独立端口 |
| 最终f85c281冻结Mock | **134/134通过，0跳过/自动重试，exit 0** | `verified/mock-receipt.log`，发现/执行一致，桌面/手机截图 |
| 最终本机Pages浏览器联调 | **6/6通过，0跳过/自动重试，exit 0** | `verified/gateway-receipt.log`；实际Functions、自有媒体与Range |
| 根 / Player / Sidecar完整依赖审计 | **0 / 0 / 0条漏洞**，exit 0 | 包含开发依赖；无忽略公告或强行删除安全检查 |
| 干净候选锁档安装 | **npm ci、pnpm --frozen-lockfile --offline通过** | 独立worktree，没有复用工作目录node_modules |
| 最终Frontend / Engine构建 | **PASS / PASS** | `verified-build` / `verified-engine` |
| 裸机启动/制品契约 | **8/8通过** | `bare-metal.log`；Engine运行代码未在UI整改中改变 |
| 编译后Engine真实HTTP | **PASS / exit 0** | 鉴权、身份、206/416、SQLite重启、清除代际、备份恢复、生产拒绝synthetic |
| 最终Pages制品树 | **PASS / exit 0** | 编译身份、sourceDigest和pagesArtifactDigest一致 |
| 最终发布源码包 | **493项输入** | 白名单、三锁档、归档SHA-256、索引验证；不包含本机私密证据 |
| 第一次无.git归档重建 | **FAIL：Frontend字节不同；Engine相同** | `byte-comparison-built.json`，已据此修复N08 |
| 最终空目录离线重建 | **PASS：493项源码输入、286个Frontend文件、2个Engine文件逐字节一致** | `verified-byte-comparison-built.json`；比较原始输入、全部dist/dist-server文件 |
| 最终本机Edge/DO | **PASS** | 200请求：50进入邀请检查、150次429；40 auth请求10次429；20并发邀请只兑换1次；120会话P95 **875ms**；失效/缺绑定503、重启/退出重放拒绝 |
| 本机混合负载/告警 | **PASS**，P95 **42ms**，窗口618请求5xx=0 | 实际loopback webhook 204；有界synthetic负载，不是生产SLO |
| 推荐/搜索评估夹具 | **PASS / PASS** | 推荐P95 15.29ms，搜索7.74ms，多实体11.08ms；不是用户效果或商业音源可用率 |
| 告警自检 | **PASS，fullGate=false** | `observability.log`；不是外部生产接收端验收 |
| 本机Docker | **BLOCKED**：Docker Desktop API不可用 | 不冒充本机容器通过；Linux真实CI容器结果在第6节 |
| 最终公网HTTP | **11/11通过，exit 0** | 实际媒体、字节、拒绝来源、身份 |
| 最终公网浏览器 | **6/6通过，exit 0；无自动重试** | 桌面/手机、媒体/Seek/音质/收藏/本地WAV重载 |
| 公网抽屉动态效果专项 | **2/2通过，exit 0** | reduce与no-preference；真实音频、歌词可见、暂停/切歌 |
| 最终GitHub CI | **4/4 job成功，workflow completed / success** | 绑定完整应用SHA，详见第6节 |

过程中的两次Engine/Edge失败也保留：最初前后端产物来自不同构建时点，身份断言拒绝执行；冻结提交后顺序构建的HTTP/Edge检查均通过。还保留一个在与旧套件重叠后主动停止的中间浏览器运行；它不计通过数。

## 5. 视觉与真实操作核验

### 5.1 四项项目准则

| 准则 | 实测结果 |
|---|---|
| 信息密度 | 榜单控制区仅名称、类别、更新频率、数量和必要结果状态；没有添加解释性营销段落；首页名称下移仍仅保留实体/计数 |
| 同层UI一致 | 榜单、趋势、新歌和歌手使用同一 `FilterRow.vue`，共用label/按钮DOM与样式；没有新增平行筛选实现 |
| 完整名称 | 25个榜单含末项长名；歌曲结果/播放器已有回归；新增首页歌手、歌单、MV及连续长词在5个宽度自然换行；不以title提示冒充完整展示 |
| 真实视觉门禁 | 实际Headless Chrome渲染、几何断言和截图目视核验；未仅凭编译交付 |

### 5.2 检查矩阵和边界

- [x] 1440、820、390、360px，亮/暗主题的榜单/歌手矩阵；首页另含1024px。
- [x] 官方榜末项长名称完整；横向溢出≤1 CSS px；筛选按钮和名称未套省略样式。
- [x] 三个榜单Tab切换筛选区域高度一致；不是逐帧性能或所有语言的绝对高度保证。
- [x] 自定义滑块可见，可拖动/键盘操作，末项可达且重置回Hot。当前实现隐藏原生滚动条，**不能把scrollbar-width:none误报为滑块缺失，也不能称原生条可见**。
- [x] 歌手页在窄屏需滚动查看结果，已实际滚到底并检查长名中心命中、无省略；顶部截图不能用来证明屏外结果完整。
- [x] 已复核主页卡片和上述矩阵的稳定画面；加载中的封面截图不作为最终成品证据。
- [x] 真媒体GET、暂停/继续、Seek、切歌、音质和本地导入由浏览器套件验证。
- [ ] 真机、屏幕阅读器、所有浏览器内核、所有主题组合及全站每个按钮没有穷举；不声称100%覆盖。
- [ ] 其他历史页面的 `truncate/line-clamp` 仍需按实体逐屏治理，不能用本轮已测路径证明全站永无省略。

截图：[首页](reports/audit-20270101/home/)、[矩阵原图](reports/audit-20270101/visual/)、[视觉索引](reports/audit-20270101/visual-index.json)。固定矩阵共24张：8张榜单、8张歌手控制区、8张滚动后的完整结果。控制区截图可含封面加载帧，只用于核对筛选布局；完整结果以另一组稳定画面与裁切断言为准。其余浏览器逐例截图单列。

## 6. GitHub、Cloudflare与真实网络

### 6.1 GitHub

- 已推送应用候选：[`f85c281`](https://github.com/shijianus/sonic/commit/f85c2814d83e3d53b57a944eb8f52e4b9d2bb9d2)，分支 `codex/audit-20261231`。
- 推送后重新读取远端ref，完整SHA与应用候选相同；报告证据另以文档提交收尾，不把它冒充重新发布的应用。
- 最终应用CI：[53164562534](https://github.com/shijianus/sonic/actions/runs/53164562534)。**实际复核于 2027-01-01T16:29:02.826Z：4个job全部success，包括Linux Docker与两套Chromium。**
- Linux quality、Docker、Mock Chromium、Gateway Chromium均分别记录。实际CI状态以摘要中的`checkedAt`为准，不能由本机测试推定。

### 6.2 Cloudflare

| 身份 | 已发布的实际值 |
|---|---|
| 项目 / 环境 | `sonic-staging` / 独立Preview |
| 不可变URL | [https://3c5c4626.sonic-staging.pages.dev](https://3c5c4626.sonic-staging.pages.dev) |
| 预览分支 | `audit-f85c2814d83e` |
| baseCommit / releaseId | `f85c2814d83e3d53b57a944eb8f52e4b9d2bb9d2` |
| sourceDigest | `257a424451ced8cc4b3aa3bdffec66f99c3c874aa8eef13dd4acdacd0d150f7c` |
| dirty | **false** |
| Pages制品摘要 | `c30abf25e9ff448cf3c14a67ab62812d7aee024457f2e714d58af912cedf4c24` |
| 内容/访问模式 | `strict-allowlist`，仅synthetic，显式open；商业来源关闭；真实OAuth关闭 |
| 受保护健康检查 | 匿名401；携带X-Sonic-Engine-Key健康检查200，编译身份一致；密钥值不写报告 |

公网HTTP不是只检查首页200：对完整 **240044字节WAV** 校验RIFF、四个非零/边界Range的206与准确字节、EOF416及正确总长、HEAD无body、禁止来源403、session显式open、release.json和每个API的X-Sonic-Release一致。WAV SHA-256：`40f746d87257288a8a1c9b816740f53d62e72b8d04cbec8a45b20ab7c9734888`。

公网截图：[桌面音质菜单](reports/audit-20270101/public/desktop-quality.png)、[手机实际播放](reports/audit-20270101/public/mobile-playback.png)、[抽屉与歌词](reports/audit-20270101/public/desktop-drawer.png)。截图还保留了一项未关闭的展示差异：目录行可显示HQ Extreme，而当前合成媒体规格菜单为WAV 128 kbps；目录徽标不能作为实际音质证据。本轮确认的是菜单探测、媒体与同录音切换，不把全站音质标称准确性列为通过。

**未发布正式项目cfsolara，未把稳定Staging或生产切到该测试预览。** 预览只含测试音频，不是商业歌曲服务的上线验收。

## 7. 完整CHECKLIST

### 审计、整改与本机

- [x] 保存原报告、现场状态、首次失败和工具版本；保留用户原有文件。
- [x] 先列出问题，再复现、修改、补验；最初长名回归确实在旧产物失败。
- [x] 修复桌面/移动歌手、歌单和MV完整名称以及卡片最小宽度。
- [x] 根据真实归档失败修复Tailwind输入不固定问题。
- [x] 不删除错误断言、不增加自动重试、不用提高超时掩盖失败。
- [x] 类型、lint、根和Player、三域依赖审计实际执行。
- [x] 实际浏览器截图和视觉核验；长名、溢出、Tab、滚动和音频逐类验证。
- [x] 干净候选安装、构建、Engine/Pages、持久化/恢复、DO邀请和限流。
- [x] 空目录解包、离线安装、所有输入和Frontend/Engine逐字节比较。
- [x] 最终Mock / Gateway发现与执行ID一致，0跳过/自动重试，截图齐备。
- [x] 本轮loopback测试服务、浏览器和辅助进程已检查结束。

### 远端与预览

- [x] 使用现有授权，未注册账号、未交互登录。
- [x] GitHub实际推送并重新读取ref；未强推、未合并主分支。
- [x] 最终应用SHA的实际CI四个job全部成功。
- [x] Cloudflare独立Preview实际上传，clean manifest和制品身份一致。
- [x] 公网HTTP、桌面/手机浏览器和播放器专项实际执行通过。
- [x] 报告区分Mock、本机真实服务、Linux CI、公网预览和正式生产。
- [x] 本报告、便携摘要和关键截图已提交并推送，远端收件复核。

### 正式生产：仍不满足的硬门禁

- [ ] 真实OAuth：授权环境中的回调、登录、退出、撤销和会话证据。
- [ ] 各来源获授权媒体、歌词、质量、Seek、撤回与sourceAcceptance证据。
- [ ] 远端邀请制：持久邀请、撤销/退出重放、限流隔离与真实绑定。当前Preview是open，不能充当邀请制验收。
- [ ] Preview→稳定Staging→Production的同制品验收记录和两阶段签署。
- [ ] 真实生产镜像/SQLite备份与回滚演练；本机恢复和CI容器不能替代生产快照。
- [ ] 生产容量、真实外部告警接收、SLO和发布负责人批准。
- [ ] 真机及辅助技术验收；全站剩余完整实体名称审查。

因此生产仍为 **NO-GO**，没有绕过现有部署脚本或以预览通过代替正式放行。

## 8. 建议、优先级与可验收结果

| 优先级 | 建议 | 完成标准 |
|---|---|---|
| P0 / 发布前 | 补齐第7节生产硬门禁；负责人独立核验 | 同SHA/制品、获授权媒体、真实OAuth、生产回滚/告警和签署均有可复查证据 |
| P1 | 把源码归档重建比较接入CI | 每次从完整checkout和无.git归档各构建一次，校验所有文件字节/制品摘要；不只验证规范化源码hash |
| P1 | 继续治理全站历史实体截断 | 按页面列出榜名、曲名、歌手、专辑、歌单/MV，桌面/手机长名、长词和键盘可达验证；不要全局盲删truncate破坏布局 |
| P1 | 收藏/下载/歌单统一录音身份 | 当前完整Song入口可区分来源；ID-only兼容、下载和歌单去重尚未全部统一。迁移须有保留原数据和回滚方案 |
| P1 | 提升短夹具公网测试的时序稳定性 | 保留当前真实曲目身份/媒体断言；分离耗时菜单视觉采样与15秒连续播放的测量；固定资源预算，保留首次失败 |
| P2 | 收紧主题基线 | 清理24条失效allowance；449条历史硬编码分批迁移到现有令牌，不放宽基线 |
| P2 | 对齐目录行与实际媒体音质展示 | 区分目录标称/请求档位与实测结果；播放后同步已确认的媒体规格，未知时明确保留未知；补目录行、规格菜单及播放器一致性回归 |
| P2 | 文档同步与证据保留 | README/历史运维文档存在早期基线；以本报告和当前脚本为准，后续按实际版本整理；原始证据离机归档，避免只保留Git摘要 |
| P2 | 补设备和长期运行测试 | 真机、WebKit/Firefox、屏幕阅读器、长时间队列和跨标签页隐私清除，保持数据隔离与无重放断言 |

## 9. 最终收尾记录

应用最终版本为`f85c2814d83e3d53b57a944eb8f52e4b9d2bb9d2`；报告提交仅收录文档和证据，不改变已验收应用源码输入。最终Preview：[打开测试预览](https://3c5c4626.sonic-staging.pages.dev)。GitHub CI：[查看通过记录](https://github.com/shijianus/sonic/actions/runs/53164562534)。

本机测试监听和本轮浏览器进程清理记录见便携summary的cleanup。用户原有三个未追踪路径完整保留。报告、完整CHECKLIST、便携证据和关键截图提交至同一审计分支后，另行读取远端ref和REPORTS.md内容核对；收件结果在本轮最终答复中确认。
