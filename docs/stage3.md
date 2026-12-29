# Cinelog 2.0 · Stage 3 验收记录

本地分支 `feature/cinelog-2.0-stage3`，起点为 `checkpoint/cinelog-2.0-before-stage3`（`bdd3617`）。未推送或部署。

## 数据与交互

- `js/preferences.js` 管理独立的单片意图、六维偏好和筛选。每部作品只有一条当前意图。想看、有兴趣、观望、不感兴趣的信号分别为 1、0.35、0、−0.25。拒绝只屏蔽该作品和输入已提供的对应标识。暂定不感兴趣的单片冷却为 30 天。自然划过仍沿用曝光记录。
- 显式长期偏好包含 tagId、direction、strength、source、updatedAt。行为证据只保留已知的非预警标签。未满三部的正向线索标为 unconfirmed，三部及以上形成 inferred 建议。负向建议不扩散到基础类型。确认前不写入显式偏好。
- `js/preference-ui.js`、`js/ui.js`、`js/app.js`、`styles.css` 提供刷片意图菜单、管理面板、历史编辑、单独的 JSON 备份与导入。想看通过派生片单展示，已看事实优先。原片库不批量迁移。旧客户端仍按原有状态运行，不能显示或执行新意图。
- `js/feed.js` 在主路、探索和回退时执行准入检查。渲染缓存、预取和详情更新时复核。严格排除对 unknown 暂缓，用户主动选择仅排除已确认内容时保留未核实提示。仅本次的必须包含条件在同一维度内取并集，跨维度同时满足。仅本次条件只保存在内存，刷新即清除。
- 软偏好仅记录，未修改 `reco.js`、评分权重或多样化策略。普通刷片不增加 TMDB 请求。必须包含的语义证据不足时，主路可补查最多一批候选详情，复用 Stage 1 缓存。严格预警下可用候选可能为零。

## 同步与限制

4.0.4 启动时使用带 `includePreferences: true` 的 `pull`，同一份 Gist 快照返回本人片库及偏好。只在服务端确认未修改时复用缓存。旧云函数未返回偏好字段时，客户端沿用独立偏好请求。后续同步和写入协议保持不变。

- `js/preference-sync.js`、`js/api.js` 使用独立的 pullPreferences、pushPreferences。按账号保存本机 device、confirmed 与 pending。未确认云端偏好时暂停个性化推荐，主动搜索和片库仍可使用。离线保留队列，恢复网络、返回页面或手动同步时重试。
- `functions/cinelog/index.js`、`functions/cinelog/preferences.js` 和 `functions/cinelog/preference-tags.json` 在服务端验证账号和标签。单独 PATCH 同一 Gist 内该账号该设备的文件，旧版继续只写 cinelog-state.json。每批最多 50 项。正常拉取读一次 Gist，写入需读最新、PATCH、回读核实，账号核验和截断文件可能额外读取。
- 每项带 baseRevision、baseOpId、opId、服务端 revision 和时间。删除保留墓碑。不同项独立合并，同版本优先更严格的排除，平级用操作 ID 决定顺序。陈旧的解除不会覆盖更新后的排除。同一设备写入使用浏览器锁（可用时）和服务端进程队列。Gist 没有跨实例事务保证，不承诺实时同步或所有故障下零丢失。设备文件和墓碑会增长。缺失或截断的文件清单无法完整核对时暂停推荐。

## 验证与回退

- `package.json` 的 `npm test` 包括 `tests/preferences.test.mjs` 和 `tests/preference-sync.test.mjs`。原 60 项与新增 16 项共 76 项。云函数路由测试使用模拟 GitHub 响应。
- `node tests/verify-gist.mjs --temporary-gist` 是独立的真实网络验证，需已授权的 GitHub CLI。两个独立客户端及服务实例在临时非公开 Gist 上验证并发、冲突、旧版混写、撤销和大文件截断回读。验证成功，测试 Gist 已删除并回读确认 404。未使用生产片库、真实手机或已部署云函数。
- 本地 Edge 浏览器使用模拟 API 和样片，检查 1170×800、390×844 两种视口的意图切换、派生片单、筛选、空池与恢复。
- 回退时可从检查点切出单独的本地分支，或撤销本次提交。原片库文件和推荐模块无需迁移。回退版本不会执行新增排除，请先导出偏好并保留独立同步文件。
