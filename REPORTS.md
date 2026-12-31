# Sonic 2.2.0 功能优化审计与验收报告

日期：2026-12-31（Work，UTC+08:00）。审计顺序：先保存基线和失败证据，形成问题表，再修改与回归，最后准备版本、推送和公网验证。

**当前结论：本轮本地功能修复和主要测试已通过；完整公网验收及正式生产发布仍有未关闭项。不得将本报告理解为生产 GO。** 本文尚在回填远端结果，相关项目在获得实证前保持未勾选。

## 1. 范围、授权与证据口径

- 审计起点：分支 `rc/sonic-20261031`，HEAD `f64cb4a14a92c552b5b4f2f95e00851dd9f40208`，加进入本轮时的全部工作树修改。初检为 88 项已追踪文件修改及未追踪发布输入；不是只审计一个提交。
- 用户本轮明确解除“禁止远端推送、部署及公网核验”限制，允许使用已有授权；没有注册新账号或进行交互登录。
- 实际工具链：下载并使用项目指定的 Node **22.22.2**，pnpm **10.34.5**。本机默认 Node 24.14.0 不用于验收。Playwright **1.56.1**，本机系统 Chrome；不能等同 Linux CI 容器与真实手机。
- 测试音频为项目自有合成 PCM/WAV；Mock、Pages Functions 实际联调、编译后 Engine、部署预览分别记录，不把模拟供应商当作真实商业音源。
- 保存失败，不用重跑覆盖判断。根测试 JSON 即使写 `success:true`，只要进程非零、少文件或出现未处理错误，都判失败。
- 原始证据在 [reports/audit-current/](reports/audit-current/)，目录含本机路径及账号元信息，已忽略，不随源码公开。完整复制目录才能保留报告内的本地证据链接。
- 本轮修复前问题表：[AUDIT-BEFORE.md](reports/audit-current/AUDIT-BEFORE.md)；基线文件：[status-before.txt](reports/audit-current/status-before.txt)；旧报告完整保留：[REPORTS-before.md](reports/audit-current/REPORTS-before.md)。旧结论不计入本轮通过数。

## 2. 修复前审计结论与实际修改

| ID | 级别 | 修复前事实 | 本轮修改 | 验证及结论 |
|---|---|---|---|---|
| A01 / R01 | P0 | `npm test` 在 Engine 50/52 后中止；把引擎暂不可用误判为确定缺曲，API 文档也使用旧业务码 | 保持实际服务的 503 暂不可用语义，修正脚本与 API.md；补 no-store、真实过期缓存标识检查；404 缺曲由独立播放回归覆盖 | Engine **54/54**，主入口通过；不将产品返回改成错误的 404 来迎合旧断言 |
| A02 / R02 | P0 | 根全量仅 32 文件 687 项通过，另一个 XSS 文件因缺 jsdom 未加载，进程 exit 1，JSON 仍 success:true | 根显式声明 jsdom 并更新锁档 | 根全量 **33 文件 693/693**，与独立发现清单一致；安全套件 11 文件 200/200；正式入口 exit 0 |
| A03 / R04 | P1 | 插播前先改 currentSong，错误处理误认同录音重试，可能继承旧进度 | 由 playSong 在保留旧身份时提交选曲；返回播放 Promise | 新增错误后插播回归，从 0 开始、不调用旧歌重试、队列顺序保持；播放器全量 202/202 |
| A04 / R05 | P1 | 不同来源的两个录音共用展示 ID，收藏切换会移除另一条 | 使用来源+平台 ID 比较；发生存储 ID 冲突时分配稳定 saved UUID；来源信息持久化，已有记录不批量重写；列表和播放器传完整曲目检查收藏 | 新增双来源、刷新、取消收藏测试通过；账户同步继续使用既有 item ID 契约。只传 ID 且无来源信息的旧入口保留兼容语义，见限制 |
| A05 / R08 | P1 | 歌手加载更多时直接忽略筛选重置；迟到筛选和搜索结果可覆盖当前选择 | 筛选分页、专属搜索分别增加请求代际；重置优先；清空搜索及卸载使旧响应失效 | 新增真实浏览器迟到筛选/清空搜索两例；完整 Mock 回归包括新增用例 |
| A06 / L02 | P1 | 全局隐藏移动滚动条；首字母重置后选中项可能留在屏外；歌手结果存在 truncate | 恢复全分辨率细滑块；公用 FilterRow 自动将当前选项滚回可见区；歌手/专辑名正常换行 | 360px 检查 scrollbar-width 非 none、重置 scrollLeft=0；图像核验见第 4 节 |
| A07 / F03-M01 | P1 | 历史跨标签页数据库清除失败，不能确定数据残留还是空库重开 | 先保留原实现在本轮复现；未为追求通过而删除或放宽清除断言 | 本轮修复前 127 项浏览器基线包含该例且通过；最终全量再次检查。结论为本轮未复现，不声称所有浏览器永久无竞态 |
| A08a / R06 | P1 | 生产冒烟成功分支强制 process.exit(0)，历史 Windows 异常退出 | 成功分支自然完成，避免资源未释放时强退 | 编译后 HTTP 验证通过；专用生产冒烟及退出码另列 |
| A08b / R07 | P1 | 旧 HTTP 自测没有 eventEpoch，读过时 mixed 数据结构，空数组 every 可伪通过 | 随机隔离测试身份；限定 loopback；显式个性化；清除后使用新 epoch；新响应结构；非空与 HTTP 状态检查、请求超时 | 不能以小型 synthetic 目录强行满足旧 12 项目录前提；该脚本与正式 HTTP 验证分列，不冒充完整推荐线上验收 |
| A09 / F03-G01 | P1 | 网关 6 例全部通过且 exit 0，但 stderr 含 Internal error: step id not found: fixture@57，严格收件失败 | 将 pageErrors 改为自动夹具，按生命周期绑定和移除监听，并在 teardown 断言；取消由 afterEach 首次触发 page fixture 的依赖路径 | 首次失败保留；修复后网关 **6/6**、原始日志无 internal error、发现/执行 ID 一致，严格收件 exit 0 |
| A10 | P0/P1 | 依赖审计发现根开发工具 1 critical、3 high；Player 2 critical、19 high 及 moderate 记录 | 更新受影响的同主版本依赖；固定 Wrangler 4.177.0；补 ws 修复覆盖；移除没有任何 SVG 文件/调用的旧 SVG sprite 插件及 210 项依赖；修复图标构建工具的间接依赖 | 根与 Player 最新完整 audit **0 条漏洞**，没有使用审计忽略规则；重新运行构建、lint、类型、单元及浏览器回归 |

## 3. 完整测试账本

“通过”仅适用于本行范围；各命令存在重复覆盖，不能把所有次数相加作独立测试数量。每条命令的真实开始/结束时间、Node 路径及退出码在对应 `*.result.json`。

| 测试组 | 修复前 | 修复后/本轮结果 | 证据 |
|---|---|---|---|
| 正式 `npm test` | exit 1，Engine 2 断言失败，后续短路 | **exit 0**，前后端类型检查及全部脚本/套件完成 | [before](reports/audit-current/aggregate-before.log) / [after](reports/audit-current/aggregate-after.log) |
| Gateway 脚本 | 100/100 | 100/100 | 同上 aggregate |
| Auth 脚本 | 44/44 | 44/44 | 同上 aggregate |
| Cover 脚本 | 28/28 | 28/28 | 同上 aggregate |
| Engine / degradation | 50/52 | **54/54**，含过期缓存、503 及 no-store | [engine-after](reports/audit-current/engine-after.log) |
| 安全/OAuth/SSRF/XSS | XSS 文件未加载 | **11 文件 200/200** | aggregate-after |
| 推荐与搜索 | 主入口被短路 | **2 文件 43/43** | aggregate-after |
| 根播放/配置 | 主入口被短路 | **3 文件 40/40** | aggregate-after |
| Beta：安全、恢复、身份、发布契约 | 主入口被短路 | **17 文件 410/410** | aggregate-after |
| 根原生全量，无文件过滤 | 32 文件 687 通过+1 runner 错误，exit 1 | **33 文件 693/693、0 skipped，exit 0**；独立发现 693 | [执行](reports/audit-current/root-final.json) / [发现](reports/audit-current/root-discovered.json) |
| Player 原生全量 | 21 文件 200/200 | **21 文件 202/202、0 skipped，exit 0** | [player-after](reports/audit-current/player-after.json) |
| lint/主题规则 | 通过 | 通过；453 项已有颜色基线及 20 条失效 allowance 尚待治理 | [lint](reports/audit-current/lint-final.log) |
| Mock 浏览器，桌面+手机 | **127/127** | 修复后新增 2 项，首次 **129/129**，最终夹具版重验收件中 | [发现](reports/audit-current/mock-discovered.json) / [执行](reports/audit-current/mock-final.json) / [严格收件](reports/audit-current/mock-receipt.log) |
| Pages Functions 实际联调 | 历史 runner 内部错误，本轮重现 | 修复后 **6/6**，0 skipped/flaky，exit 0，严格收件通过 | [执行](reports/audit-current/gateway-final.json) / [日志](reports/audit-current/gateway-execution.log) / [收件](reports/audit-current/gateway-receipt.log) |
| 专项 UI | 无新增回归 | 4/4：歌手晚到筛选、清空搜索、25 个官方榜、移动首字母重置 | [专项](reports/audit-current/ui-regressions.json) |
| Frontend 生产构建 | 本轮基线 test 构建通过 | `npm run build` exit 0 | [build](reports/audit-current/release-build.log) |
| Engine 构建 | 未计入本轮基线 | exit 0 | [engine build](reports/audit-current/engine-build-final.log) |
| 裸机启动/制品契约 | — | **8/8** | [bare-metal](reports/audit-current/bare-metal.log) |
| 编译后真实本机 HTTP、鉴权、范围、重启/清除/恢复 | 首次在并行构建尚未完成时身份不符，判失败 | 等同版构建完成后完整重验 **通过**，不删除首次错误 | [首次](reports/audit-current/built-release.log) / [最终](reports/audit-current/built-release-final.log) |
| Pages 部署树及编译身份 | — | 通过 | [pages tree](reports/audit-current/pages-tree.log) |
| 源码发布包及索引 | — | 488 个输入、归档及 SHA-256 生成通过；当前为 dirty 诊断包，不能提升正式生产 | [package](reports/audit-current/package-release.log) |
| Edge 真实本机 Bundle+DO | — | 通过：200 请求，50 允许、150 个429；40 auth 请求、10 个429；缺绑定/失效503；并发邀请20次仅1次兑换；120会话 P95 **1853 ms**；重启与登出重放拒绝 | [local edge](reports/audit-current/local-edge.log) |
| 混合负载+告警 | — | 通过，限定本机 synthetic，整体 P95 **48 ms**、观测窗口5xx=0；回环 webhook 实际交付 | [load](reports/audit-current/mixed-load.log) |
| 推荐质量夹具 | — | 两组评估 exit 0；推荐 P95 18.38 ms、搜索 P95 11.19 ms；多实体 P95 13.63 ms | [recommend](reports/audit-current/eval-recommend.log) / [multi](reports/audit-current/eval-multi.log) |
| 告警单元自检 | — | 通过；明确 fullGate=false，不是外部生产告警验收 | [observability](reports/audit-current/observability.log) |
| 完整依赖漏洞审计 | 根4、Player52条记录（含传递路径/重复公告） | 根0、Player0 | [root](reports/audit-current/root-lock-patch.log) / [player](reports/audit-current/audit-player-final.log) |
| SBOM | 旧清单 | 已生成103组件；GSAP许可证与模糊BSD声明仍需人工复核，不自动判违规 | [SBOM](reports/sbom/sonic-player.cdx.json) / [日志](reports/audit-current/sbom-final.log) |
| Docker 构建和容器运行 | 服务不可用 | 启动现有 Docker Desktop 后仍无法正常访问服务；**BLOCKED，不宣称通过** | [docker](reports/audit-current/docker-check.log) |

## 4. 浏览器与视觉验收

所有浏览器测试无自动重试。真实解码 WAV、真实 media GET、时间推进、暂停/恢复、Seek、音质切换、切歌、歌词同步、本地文件 Blob 刷新恢复和错误重试均由相应测试核对，不能用 UI 的“正在播放”文字替代媒体证据。

- [x] 桌面1440×900及手机360/390px相关测试实际渲染并截图。
- [x] 官方榜25个长名称完整换行、标签和按钮使用同一个 FilterRow；横向溢出不超过1 CSS px。
- [x] 趋势/新歌/官方榜切换的筛选容器采样高度保持一致；不是逐帧动画性能保证。
- [x] 移动首字母末项可达，重置后 Hot 回到可视位置；computed scrollbar-width 不为 none。
- [x] 长曲名、展开播放器、歌词、错误恢复、播放按钮触达由现有回归覆盖。
- [x] Pages联调确认同源206、准确Content-Range、非零区间、EOF 416、HEAD、Seek及时间继续前进。
- [ ] 全图逐项人工目视复核的最终记录待回填；自动截图文件存在不等于人工视觉通过。
- [ ] 真机、屏幕阅读器、所有主题和所有页面/所有按钮均未穷举，不承诺100%功能覆盖。

逐例测试及截图索引：[summary.json](reports/audit-current/summary.json)、[visual-index.json](reports/audit-current/visual-index.json)。接近加载帧/淡入的截图须单独注明，不能充作稳定终态。

## 5. CHECKLIST：完整执行与发布门禁

### 5.1 审计与修复

- [x] 保存原工作树清单、历史报告和失败日志；未删除用户数据、工作文件或历史证据。
- [x] 审计在修复前完成，记录问题ID、触发、预期和验收条件。
- [x] 修复主测试入口两个阻断；原生全量与独立发现数量一致。
- [x] 新增插播与收藏状态回归；新增筛选/搜索浏览器回归。
- [x] 类型检查、lint、完整根/Player测试、生产构建实际执行。
- [x] Mock与Pages实际联调分别运行并严格核对退出码、ID、跳过、重试、异常和PNG。
- [x] 修复工具链漏洞并更新两份锁档；不使用 force audit fix 或删除安全检查。
- [x] 本机Engine、持久化、恢复、Range、Edge分布限流及有限负载完成。
- [ ] 干净源码包锁档安装、同SHA重建及字节身份最终核对。
- [ ] 全部截图人工审查及最终证据目录清理记录。

### 5.2 GitHub与Cloudflare

- [x] 无交互登录确认GitHub SSH读取、远端分支及Cloudflare已有授权。
- [x] 读取当前Pages配置并脱敏存证；识别正式项目cfsolara及Staging项目sonic-staging。
- [ ] 单独候选分支提交本次实际发布输入，保留原分支，禁止force push。
- [ ] GitHub推送后读取远端ref，核对完整commit SHA。
- [ ] 现有CI的实际状态/运行记录；若失败或不可读取必须如实记录。
- [ ] 按同一候选提交构建Cloudflare预览，核对baseCommit、sourceDigest、dirty=false、pagesArtifactDigest。
- [ ] 公网HTTP与浏览器实际测试；测试音源仅合成目录，不能获取未提供的受保护音乐。
- [ ] 正式域名生产发布：须满足以下生产门禁；当前不提升为生产GO。

### 5.3 生产门禁逐项状态

| 项目 | 状态 | 必须提供的证据或后续动作 |
|---|---|---|
| F01：固定输入与干净候选 | 待完成 | 完整SHA、干净checkout、锁档及所有新输入纳入提交 |
| F02：包/解包/离线重建 | 诊断包PASS，干净包待验 | 同SHA归档校验与冻结后重建 |
| F03：固定环境CI及浏览器 | 本机PASS，Linux容器待验 | GitHub CI与匹配Chromium镜像实际结果 |
| F04：桥接/访问模式规格 | PARTIAL | 现有第一方桥接默认可信源仍存在；配置/文档/产品确认及完整门禁分列 |
| L01：本机功能/安全 | PASS（本报告明确范围） | 本轮根693、Player202与脚本/浏览器证据；不包含生产音源 |
| L02：UI | PARTIAL | 多尺寸截图和断言；真机/辅助技术/全页面长名称仍有缺口 |
| L03：构建/恢复/性能 | PARTIAL | 本机通过；干净候选重建及Docker仍待完成 |
| H01：Preview→稳定Staging同制品 | 未完成 | 稳定Staging不得用未验收诊断包替换 |
| S01：持久邀请/撤销/限流隔离 | 本机PASS，远端待验 | 当前远端预览为open；正式项目绑定名与新规范不同，需独立核对SONIC_ACCESS_BUCKETS及分布式限流 |
| S02-1：真实OAuth | 未执行 | 授权环境、回调、退出和会话证据；本轮不登录账号 |
| S02-2：逐来源授权媒体及Seek | 未执行 | 内容权利与逐来源sourceAcceptance，由负责人提供获授权库或媒体 |
| S02-3：歌词授权/质量 | 未执行 | 对应授权曲目及来源、时间轴/撤回证据 |
| S02-4：镜像/SQLite双向回滚 | 本机恢复PASS，生产未执行 | 相容镜像、生产快照及撤销代际保护演练 |
| S02-5：容量与真实告警 | 本机PASS，生产未执行 | 真实负载预算、外部接收端交付与SLO |
| S02-6：真机/无障碍 | PARTIAL | 设备与辅助技术人工核验 |
| S02-7：发布负责人批准 | 未提供 | 不能由Agent替负责人签名或虚构批准 |
| S03：两阶段签署包 | 未完成 | 同制品、每阶段完整检查、独立摘要及正式签署 |
| P01：生产预检GO | BLOCKED | 上述硬门禁全部通过才运行正式提升；不绕过脚本的clean/acceptance检查 |

## 6. 已知限制、风险及建议

1. **先解决发布证据缺口。** 本轮通过的是明确列出的本机和后续独立预览范围。真实OAuth、授权音源、生产容量/告警、Docker、真机、稳定Staging签署不可用其他通过数抵消。
2. **收藏兼容语义继续收敛。** 完整曲目入口已按录音区分。旧ID-only详情入口和下载、歌单的去重体系尚未全部统一成同一跨来源键；先保留历史数据，再设计显式迁移与回滚，禁止静默重写用户收藏。
3. **将不稳定检查放进固定Windows和Linux矩阵。** 历史数据库清除/同步盘EPERM本轮未复现，不等于已证明根因；保留真实退出码与原失败，使用非同步临时目录、禁止放宽清除断言。
4. **UI按结果完整展示继续巡检。** 本轮移除了歌手结果截断；其他页面仍有truncate/line-clamp，需逐实体判断，不能一概全局替换导致布局破坏。用户要求的所有曲名/分类名应继续列入多宽度长名样本。
5. **冻结工具链并控制更新。** 本轮依赖变更覆盖同主版本工具及传递修复；必须提交锁档。主题颜色基线和许可证留待独立治理，不伪装成漏洞清零就代表许可证通过。
6. **独立预览不冒充生产。** 预览只启用synthetic并关闭商业上游、OAuth、Engine连接和跨源匹配。生产域名/稳定Staging不因预览可访问就取得GO。

## 7. 最终远端与收尾结果（执行后回填）

远端提交、预览URL、HTTP状态、截图、CI、同SHA锁档重建、清理与最终交付判断将在完成后填写。未取得的证据保持未勾选，不填造成功。
