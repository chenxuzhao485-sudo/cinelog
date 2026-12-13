# 影迹 · CineLog

像刷短视频一样刷电影：一张张海报刷过去，点「看过」就记住口味，越刷越准，专挑同类的小众好片。

在线体验（国内直连）：**https://inappropriate-wolf-d4cs8c95a6cf9-1558973188.tcloudbaseapp.com/**
代码仓库：[GitHub](https://github.com/chenxuzhao485-sudo/cinelog) · [Gitee](https://gitee.com/Sagiri12138/cinelog)
更新日志：[CHANGELOG.md](./CHANGELOG.md) · 安全与隐私：[SECURITY.md](./SECURITY.md) · Bug 审计：[docs/BUG-AUDIT.md](./docs/BUG-AUDIT.md)

> 旧的 `github.io` 链接会自动跳转到上面的国内域名——GitHub Pages 的公网域名调不通国内 API，
> 免费套餐又不允许把它加进云开发的 CORS 白名单。

> 打开后用**用户名 + 口令**登录（账号找站长要）。每人一份独立片库，互相看不见；换设备登录同一个账号就能接着刷。

---

## 它是什么

- **刷片**：一屏一张，上滑下一张。三个动作：`看过` / `想看` / `跳过`；点卡片看详情。
- **越刷越准**：每次「看过」都会更新口味画像（类型 / 关键词 / 演员 / 导演），下一批推荐立刻跟着变。
- **小众优先**：热度是负向权重，票数越少的作品加分越多，避免推出来全是爆款。
- **片库**：看过 / 想看 / 追剧中，支持评分、追剧进度（S/E）、筛选排序。
- **搜索**：片名搜索 + 类型、年份、分类筛选，展示 TMDB 评分。
- **演员 / 导演页**：点演员看他的全部作品，继续标记。
- **账号**：用户名 + 口令，每人一份数据。手机上标记的，电脑登录同一账号就在。

## 怎么用

**同学**：打开链接 → 用户名 + 口令 → 开始刷。不需要注册、不需要申请 API Key、不需要翻墙。

**你（站长）**：加人、改口令、重新部署，见下面「部署」。加一个同学 = 在 `ACCOUNTS` 里加一行，重新部署一次（约 1 分钟）。

## 架构

```
浏览器 (GitHub Pages 静态页)
   │  POST {action: login | pull | push | tmdb}
   ▼
腾讯云开发 · HTTP 网关  /api
   │
   ▼
云函数 cinelog（Node 24）
   ├─ 账号表校验（ACCOUNTS）→ 签发 30 天 HMAC token（token 里带用户名）
   ├─ 个人片库读写 ──→ GitHub Gist（私有，按用户名分区，token 只在函数里）
   └─ TMDB 转发 ────→ api.tmdb.org（Key 只在函数里）
```

三个关键点：

1. **前端拿不到任何密钥**。TMDB Key 和 Gist token 都只存在云函数的环境变量里。
2. **国内可直连**。页面在 GitHub Pages，接口在腾讯云（`*.app.tcloudbase.com`），都不需要翻墙；
   被墙的 TMDB 由云函数代为请求。
3. **每人独立数据**。Gist 里是一个 `{ 用户名: 片库 }` 的结构，云函数按 token 里的身份
   只返回对应的那一份，别人的数据拿不到。每条记录带 `updatedAt`，删除留下时间戳墓碑，
   同一账号多设备同时改也不会互相覆盖，同一条目以最后修改的为准。

## 费用

| 部件 | 方案 | 费用 |
|---|---|---|
| 网页托管 | GitHub Pages | 0 |
| 接口 + 转发 | 腾讯云开发免费体验版（3000 资源点/月，6 个月一续） | 0 |
| 影片数据 | TMDB API | 0 |
| 数据存储 | GitHub Gist（私有，按用户分区） | 0 |

没有数据库、没有服务器账单。免费体验版**不支持按量付费**，超额只会停服，不会扣钱。

## 自己部署一遍

需要：腾讯云账号（实名）、Node.js、一个 GitHub 账号。

### 1. 建环境

在 [云开发购买页](https://buy.cloud.tencent.com/lowcode?buyType=tcb) 领免费体验版，地域选**上海**，
创建后记下环境 ID（形如 `xxx-1a2b3c4d`）。

### 2. 准备配置

复制 `cloudbaserc.example.json` 为 `cloudbaserc.json`，填上：

| 变量 | 说明 |
|---|---|
| `ACCOUNTS` | 账号表，写作 `名字:口令,名字:口令`，例如 `zhao:abc123,s1:abc123` |
| `SESSION_SECRET` | 随便一串长随机字符，用于签发 token |
| `TMDB_KEY` | TMDB 的 v3 Key 或 v4 读令牌 |
| `GH_TOKEN` | 一个有 `gist` 权限的 GitHub token（**只勾 gist**） |
| `GIST_ID` | 第一次推送后自动生成，填回这里 |

### 3. 部署云函数

```bash
npm i -g @cloudbase/cli
tcb login
tcb fn deploy cinelog --dir ./functions/cinelog --install-dependency false --force
```

> 依赖要本地装好再上传（Node 24 运行时不支持云端装依赖）：
> `cd functions/cinelog && npm install --omit=dev`

### 4. 配 HTTP 入口

```bash
tcb gateway route add --path /api --target function:cinelog --path-transmission
```

然后在 `js/config.js` 里把 `API_BASE` 换成你的网关地址 + `/api`。

### 5. 发布前端

```bash
powershell -File scripts\deploy-site.ps1          # 自动 +0.01 并发布
powershell -File scripts\deploy-site.ps1 -Version 1.13   # 回滚到指定版本
```

发布后的结构：

```
/                 ← 固定地址，永远不变；只引用当前版本的资源
/version.json     ← 当前版本号，前端据此提示更新
/assets/1.13/     ← 本次的 js + css，旧的目录永不删除
/assets/1.12/     ← 上一版仍然可用，还在看旧页面的用户不受影响
```

页面每 5 分钟比对一次 `version.json`，发现新版会弹一条「有新版本」的提示；
标签页切到后台再回来时会自动刷新到新版。

## 数据存在哪

| 数据 | 位置 |
|---|---|
| 每个人的片库 | 一个私有 GitHub Gist 里按用户名分区的 JSON，只有云函数能读写 |
| 登录状态 | 浏览器 `localStorage` 里的 token 与用户名，退出登录即清除 |
| 本机缓存 | `localStorage`，用于离线渲染和快速启动 |
| 导出备份 | 设置 → 导出 JSON |

## 推荐是怎么算的

代码在 [`js/reco.js`](./js/reco.js)，全是纯函数，可以单独测试。

1. **口味画像**：把「看过」的每部作品拆成五个维度——类型、关键词、演员、导演、年代，按 `评分 × 收藏加成 × 状态` 加权累加。
2. **相似度**：候选作品也转成同样的维度向量，和画像做余弦相似度。维度权重 `类型 1.0 / 导演 0.8 / 关键词 0.5 / 演员 0.45 / 年代 0.12`。
3. **混合打分**：`0.84 × 相似度 + 0.11 × 质量分 + 0.05 × 小众度`。
4. **候选池**：从你评分高的作品里随机抽 3 部当种子拉 TMDB 的「相似作品」，再按口味前 3 的类型做 discover。
5. **多样化**：贪心选择时对「和已选作品类型重复」扣分。
6. **冷启动**：还没标记过时，先用本周热门 + 高分榜单顶着。

## 目录结构

```
cinelog/
├── index.html            # 单页骨架（含登录门）
├── styles.css            # 全部样式
├── js/
│   ├── app.js            # 路由、刷片、片库、搜索、设置、同步、登录门
│   ├── api.js            # 共享后端客户端（登录 / 拉取 / 推送 / TMDB 转发）
│   ├── config.js         # 后端地址（换环境只改这里）
│   ├── feed.js           # 刷片引擎：候选池 → 粗筛 → 精算 → 多样化
│   ├── reco.js           # 推荐算法（纯函数，可单测）
│   ├── store.js          # 本地数据：片库 / 评分 / 进度 / 墓碑 / 导入导出
│   ├── tmdb.js           # TMDB 接口封装（支持自定义 transport）
│   ├── ui.js             # 卡片 / 详情 / 演员页的 HTML 生成
│   └── util.js           # 小工具
├── functions/cinelog/    # 云函数：登录 / 共享片库 / TMDB 转发
├── tests/                # 推荐与刷片算法的单测
└── cloudbaserc.example.json
```

## 常见问题

**「连不上服务器」**
云函数没部署、HTTP 路由没配，或 `js/config.js` 里的 `API_BASE` 填错。

**「用户名或口令不对」**
账号在云函数环境变量 `ACCOUNTS` 里，改完要重新部署云函数；用户名只保留字母数字和 `_ -`，且不区分大小写。

**「TMDB 拒绝了请求」**
环境变量 `TMDB_KEY` 没填或填错类型。v3 是 32 位十六进制，v4 是 `eyJ` 开头。

**免费额度会用完吗**
5 个人日常刷片，每月调用量在几千次量级，3000 资源点基本不会超出；超了也只是停服，不会扣费。

**数据会丢吗**
共享数据在私有 Gist 里，除非你主动删。云函数是临时实例，重启不影响数据；
但 Gist 存的是单份快照，建议偶尔在设置里导出 JSON 备份。

## 已知限制

- 账号是站长手工维护的：没有注册、找回密码、注销这些流程（给朋友玩玩够用了）。
- 用户之间完全隔离，看不到别人在看什么；也没有「班级公共片库」这种功能。
- 中文片名/简介来自 TMDB，部分冷门片只有英文。
- 没有离线缓存，断网只有片库能看。

## 署名

本产品使用 TMDB API，但未获 TMDB 认可或认证。
This product uses the TMDB API but is not endorsed or certified by TMDB.
