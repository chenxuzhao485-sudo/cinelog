# Bug 审计

审计范围：前端（`js/`）、云函数（`functions/cinelog/index.js`）、部署脚本。
最后更新：2026-12-13（对应 v1.34）

严重度：
- **P0** 会导致数据丢失 / 泄露 / 功能不可用
- **P1** 特定场景下出错，用户能感知
- **P2** 体验或可维护性问题

---

## P0

### 1. 清空「没兴趣」的条目会复活

**位置**：`js/store.js` → `clearSkipped()`

**问题**：直接从 `items` 里删除，没有写 `removed` 墓碑：

```js
clearSkipped() {
  for (const [key, entry] of Object.entries(this.state.items)) {
    if (entry.status === STATUS.skipped) {
      delete this.state.items[key];   // ← 没有 removed[key] = Date.now()
    }
  }
}
```

**后果**：删除只发生在本地。下次 `pull` 时服务端仍持有这些条目，合并逻辑按 `updatedAt` 判定，会把它们原样合并回来。
**修复**：与 `remove()` 一致，先写墓碑再删。

### 2. 多个用户同时推送会互相覆盖

**位置**：`functions/cinelog/index.js` → `handlePush()`

**问题**：读整份 DB → 改自己那一份 → 写回整份：

```js
const db = await readDb();          // 读全量
db.users[auth.user] = merged;       // 只改自己
await writeDb(db);                  // 写回全量
```

两个人几乎同时推送时，后写的会用自己读到的旧快照覆盖对方的更新。
**后果**：丢数据，且没有任何报错。
**修复方向**：
- 短期：写入前重新读一次并在冲突时重试（乐观锁 + `updatedAt` 校验）
- 长期：每个用户单独一个 Gist 文件（`users/<name>.json`），互不覆盖

### 3. 实例内存缓存导致读到旧数据

**位置**：`functions/cinelog/index.js` → `readDb()` / `cachedData`

**问题**：第一次读之后把整份 DB 缓存在模块作用域，后续请求直接返回缓存；另一个实例（或多用户）写入后，本实例在生命周期内看不到。
**后果**：用户 A 改了片库，用户 B 可能几分钟内看到旧数据；如果 B 此时推送，还会用旧快照覆盖（和上一条叠加）。
**修复方向**：去掉全量缓存，或改成「短 TTL（如 5 秒）+ 写后失效」。

---

## P1

### 4. 关标签页可能丢掉最后几秒的改动

**位置**：`js/app.js` → `schedulePush()`（防抖 2.5 秒）

**问题**：没有 `beforeunload` / `visibilitychange` 的兜底刷新。标记一部片后 2.5 秒内关页面，这次改动只在 localStorage，不会上传。
**后果**：换设备后看不到刚才的标记。
**修复**：`pagehide` 时用 `navigator.sendBeacon` 发一次，或把防抖降到 800ms。

### 5. 导出的 JSON 里包含本地设置

**位置**：`js/store.js` → `exportState()`

**问题**：导出的是完整 `state`，含 `settings`（历史上可能存过 `tmdbKey`、`ghToken`）。
**后果**：用户把导出的 JSON 发给别人 / 传到群里，等于连带泄露旧密钥。
**修复**：导出前剔除 `settings` 中的敏感字段。

### 6. 登录没有失败次数限制

**位置**：`functions/cinelog/index.js` → `handleLogin()`

**问题**：只做了常量时间比较，没有任何限流。
**后果**：账号表是 `名字:口令` 的短口令，可以被脚本穷举。
**修复**：按 IP / 用户名做简单计数（内存即可，5 次/分钟）。

### 7. 批量接口没有按用户限流

**位置**：`functions/cinelog/index.js` → `proxyTmdbBatch()`

**问题**：单个请求最多 40 个 TMDB 调用，没有频率限制。
**后果**：一个拿到口令的人可以持续刷，消耗免费额度（3000 点/月）。
**修复**：内存计数器做每分钟上限，或限制单次请求数量到 20。

---

## P2

### 8. 删除墓碑永不清理

`removed` 只增不减，每次推送都把全量墓碑带上。条目多了之后请求体持续变大。
**修复**：推送时只带 30 天内、且没被覆盖的墓碑。

### 9. 错误信息直接塞进 innerHTML

`js/app.js` 人员页：`` grid.innerHTML = `<p>${err.message}</p>` ``，其余地方都用了 `escapeHtml`。
当前 `err.message` 来自 TMDB / 自己的错误文案，风险低；但属于不一致的写法，建议统一。

### 10. 详情拉取失败时整批没有卡片

`js/feed.js` 精算阶段依赖 `detailsBatch`；如果它整体失败且不是 quick 模式，`refined` 为空 → 返回空数组，前端显示「暂时没有可推荐的内容」。
**修复**：失败时降级到 quick 模式的类型打分。

### 11. 片库每次变更全量重绘

`renderLibrary()` 在每次 `store.on` 回调里执行，几十条没问题，上千条会卡。
**修复**：节流 + 只重绘可见区域。

### 12. 口味星系的标签偶尔压住球

标签做了矩形避让，但「被选中 / 邻居」的标签是强制绘制的，密集时会叠在球上。

---

## 已确认没有问题的点

- 用户输入的标题、备注、简介、搜索词都经过 `escapeHtml` / `textContent`
- 云函数的 TMDB Key、GitHub token 只存在于服务端环境变量，前端拿不到
- 未登录无法调用 `pull` / `push` / `tmdb` / `batch`（均校验 token，实测 401）
- token 用 HMAC 签名，篡改用户名或过期时间会被拒绝
- 每人数据按 token 里的身份隔离，实测 A 看不到 B 的片库
- 删除操作有墓碑，正常路径（`remove()`）不会复活
