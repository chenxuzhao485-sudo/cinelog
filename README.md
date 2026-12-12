# 影迹 · CineLog

像刷短视频一样刷电影：一张张海报刷过去，点「看过」就记住口味，越刷越准，专挑同类的小众好片。

在线体验：**https://chenxuzhao485-sudo.github.io/cinelog/**
Gitee 镜像：https://gitee.com/Sagiri12138/cinelog

> 打开后需要输入**共享口令**（向站长要）。所有人用同一口令登录，看到的是**同一份片库**。

---

## 它是什么

- **刷片**：一屏一张，上滑下一张。三个动作：`看过` / `想看` / `跳过`；点卡片看详情。
- **越刷越准**：每次「看过」都会更新口味画像（类型 / 关键词 / 演员 / 导演），下一批推荐立刻跟着变。
- **小众优先**：热度是负向权重，票数越少的作品加分越多，避免推出来全是爆款。
- **片库**：看过 / 想看 / 追剧中，支持评分、追剧进度（S/E）、筛选排序。
- **搜索**：片名搜索 + 类型、年份、分类筛选，展示 TMDB 评分。
- **演员 / 导演页**：点演员看他的全部作品，继续标记。
- **共享**：一个口令，一份数据。你在手机标记的，电脑上打开就在。

## 怎么用

**同学**：打开链接 → 输口令 → 开始刷。不需要注册、不需要申请 API Key、不需要翻墙。

**你（站长）**：改口令、看数据、重新部署，见下面「部署」。

## 架构

```
浏览器 (GitHub Pages 静态页)
   │  POST {action: login | pull | push | tmdb}
   ▼
腾讯云开发 · HTTP 网关  /api
   │
   ▼
云函数 cinelog（Node 24）
   ├─ 口令校验 → 签发 30 天 HMAC token
   ├─ 共享片库读写 ──→ GitHub Gist（私有，token 只在函数里）
   └─ TMDB 转发 ────→ api.themoviedb.org（Key 只在函数里）
```

三个关键点：

1. **前端拿不到任何密钥**。TMDB Key 和 Gist token 都只存在云函数的环境变量里。
2. **国内可直连**。页面在 GitHub Pages，接口在腾讯云（`*.app.tcloudbase.com`），都不需要翻墙；
   被墙的 TMDB 由云函数代为请求。
3. **合并是最后一次写入优先**。每条记录带 `updatedAt`，删除会留下时间戳墓碑，
   多人同时改不会互相覆盖，但同一条目以最后修改的为准。

## 费用

| 部件 | 方案 | 费用 |
|---|---|---|
| 网页托管 | GitHub Pages | 0 |
| 接口 + 转发 | 腾讯云开发免费体验版（3000 资源点/月，6 个月一续） | 0 |
| 影片数据 | TMDB API | 0 |
| 共享数据 | GitHub Gist（私有） | 0 |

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
| `APP_PASSWORD` | 共享口令，告诉同学的那个 |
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

推到 GitHub，仓库 `Settings → Pages` 选 `main` / `root` 即可。

## 数据存在哪

| 数据 | 位置 |
|---|---|
| 共享片库 | 一个私有 GitHub Gist，只有云函数能读写 |
| 登录状态 | 浏览器 `localStorage` 里的 token，退出登录即清除 |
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

**「口令不对」**
口令在云函数环境变量 `APP_PASSWORD` 里，改了要重新部署云函数。

**「TMDB 拒绝了请求」**
环境变量 `TMDB_KEY` 没填或填错类型。v3 是 32 位十六进制，v4 是 `eyJ` 开头。

**免费额度会用完吗**
5 个人日常刷片，每月调用量在几千次量级，3000 资源点基本不会超出；超了也只是停服，不会扣费。

**数据会丢吗**
共享数据在私有 Gist 里，除非你主动删。云函数是临时实例，重启不影响数据；
但 Gist 存的是单份快照，建议偶尔在设置里导出 JSON 备份。

## 已知限制

- 没有真正的账号体系：一个口令，一份数据，谁都能改。
- 冲突按「最后写入」裁决，同一部片两人同时改会合并成一份，不是逐字段合并。
- 中文片名/简介来自 TMDB，部分冷门片只有英文。
- 没有离线缓存，断网只有片库能看。

## 署名

本产品使用 TMDB API，但未获 TMDB 认可或认证。
This product uses the TMDB API but is not endorsed or certified by TMDB.
