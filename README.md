# 影迹 · CineLog

像刷短视频一样刷电影：一张张海报刷过去，点「看过」就记住口味，越刷越准，专挑同类的小众好片。

零服务器、零构建、零费用，直接托管在 GitHub Pages 上。

---

## 它是什么

- **刷片**：一屏一张，上滑下一张。三个动作：`看过` / `想看` / `跳过`；点卡片看详情。
- **越刷越准**：每次「看过」都会更新你的口味画像（类型 / 关键词 / 演员 / 导演），下一批推荐立刻跟着变。
- **小众优先**：热度是负向权重，票数越少的作品加分越多，避免推出来全是爆款。
- **片库**：看过 / 想看 / 追剧中，支持评分、追剧进度（S/E）、筛选排序。
- **搜索**：片名搜索 + 类型、年份、分类筛选，展示 TMDB 评分。
- **演员 / 导演页**：点演员看他的全部作品，继续标记。
- **个人数据**：存在浏览器本地，可导出 JSON；可选同步到自己的私有 GitHub Gist，实现多设备。

## 成本

| 部件 | 方案 | 费用 |
|---|---|---|
| 托管 | GitHub Pages（公开仓库） | 0 |
| 影片数据 | TMDB API（免费申请） | 0 |
| 国内访问转发 | Cloudflare Worker（免费额度 10 万次/天，不绑卡） | 0 |
| 个人数据 | 浏览器 localStorage + 可选私有 Gist | 0 |

没有任何付费服务、没有后端、没有数据库。

---

## 跑起来（约 10 分钟）

### 1. 申请 TMDB 凭据（免费）

打开 <https://www.themoviedb.org/settings/api>，注册后申请 API Key，会拿到：

- **API Key (v3)**：32 位十六进制，例如 `a1b2c3...`
- 或 **API Read Access Token (v4)**：`eyJ...` 开头的长串

两种都支持，填一个即可。

### 2. 部署转发代理（国内必需）

`api.themoviedb.org` 在国内容易被污染，直接连会超时。用一个免费 Worker 转发：

**方式 A：网页操作（不用装任何东西）**

1. 登录 <https://dash.cloudflare.com/> → 左侧 `Workers & Pages` → `Create` → `Worker`
2. 随便起个名字（例如 `cinelog-tmdb`）→ `Deploy`
3. 点 `Edit code`，把 [`worker/tmdb-proxy.js`](./worker/tmdb-proxy.js) 的内容整段粘贴进去，覆盖默认代码
4. `Deploy`，记下形如 `https://cinelog-tmdb.你的子域.workers.dev` 的地址

**方式 B：命令行**

```bash
cd worker
npx wrangler deploy
```

**可选加固**：在 Worker 的 `Settings → Variables and Secrets` 里加一个变量 `SECRET=<一串随机字符>`，然后在应用设置的「代理密钥」里填同样的值。别人就算拿到你的 Worker 地址也用不了你的额度。

> 海报图走 `image.tmdb.org`，国内一般能直连，所以不需要代理图片；Worker 也顺手支持了 `/t/p/*`，万一图片也慢可以自行折腾。

### 3. 本地跑

项目是纯静态的，没有任何构建步骤。**必须用 HTTP 打开**（`file://` 不行，ES Module 会被拦）。

```bash
# 任选一种
python -m http.server 5173
npx --yes serve . -l 5173
```

然后浏览器打开 <http://localhost:5173>，点右上角 ⚙️：

| 字段 | 填什么 |
|---|---|
| TMDB API Key | 第 1 步拿到的 Key 或 Token |
| 接口地址 | 第 2 步的 Worker 地址 + `/3`，例如 `https://cinelog-tmdb.xxx.workers.dev/3` |
| 代理密钥 | 设了 SECRET 才需要 |

点「测试连接」，出现「连接成功」就可以关掉开始刷了。

### 4. 部署到 GitHub Pages

```bash
git init
git add .
git commit -m "feat: 影迹 CineLog"
git branch -M main
git remote add origin https://github.com/chenxuzhao485-sudo/cinelog.git
git push -u origin main
```

然后仓库 `Settings → Pages → Build and deployment`：

- Source 选 `Deploy from a branch`
- Branch 选 `main`，目录选 `/ (root)`
- 保存，等一分钟

访问：**https://chenxuzhao485-sudo.github.io/cinelog/**

> 免费账号的 Pages 只支持**公开仓库**。想私有仓库 + Pages 需要 GitHub Pro；也可以换 Vercel / Netlify（同样免费，但需要授权第三方）。

---

## 数据存在哪

| 情况 | 位置 |
|---|---|
| 默认 | 浏览器 `localStorage`，只在这台设备这个浏览器里 |
| 导出备份 | 设置 → 导出 JSON（`cinelog-YYYYMMDD.json`） |
| 换设备 | 设置 → 导入 JSON（合并或覆盖） |
| 多设备自动同步 | 设置 → 绑定私有 GitHub Gist |

### Gist 同步怎么配

1. GitHub → `Settings → Developer settings → Personal access tokens → Tokens (classic)` → `Generate new token`
2. 只勾 **`gist`** 这一个权限，生成后复制
3. 应用设置里粘贴 token → 点「连接并创建/绑定 Gist」
4. 勾上「自动同步」

之后每次改动会在 4 秒后自动上传；换设备装好后填同一个 token 点「从云端拉取」即可。合并规则是逐条按 `updatedAt` 取较新的那份，不会整份覆盖丢数据。

> ⚠️ token 存在浏览器本地。公用电脑别勾自动同步；不用了随时在 GitHub 撤销。

---

## 推荐是怎么算的

代码在 [`js/reco.js`](./js/reco.js)，全是纯函数，可以单独测试。

1. **口味画像**：把「看过」的每部作品拆成五个维度——类型、关键词、演员、导演、年代，按 `评分 × 收藏加成 × 状态` 加权累加。
2. **相似度**：候选作品也转成同样的维度向量，和画像做余弦相似度。维度权重 `类型 1.0 / 导演 0.8 / 关键词 0.5 / 演员 0.45 / 年代 0.12`。
3. **混合打分**：`0.84 × 相似度 + 0.11 × 质量分 + 0.05 × 小众度`。小众度用票数的对数反向映射，票越少越高。
4. **候选池**：从你评分高的作品里随机抽 3 部当种子拉 TMDB 的「相似作品」，再按口味前 3 的类型做 discover（带 `vote_count` 上限压住热度）。
5. **多样化**：贪心选择时对「和已选作品类型重复」扣分，保证一批里不全是同一个味道。
6. **冷启动**：还没标记过时，先用本周热门 + 高分榜单顶着。

想调口味，改 `FEATURE_WEIGHT` / `BLEND` 两个常量即可。

---

## 目录结构

```
cinelog/
├── index.html          # 单页骨架
├── styles.css          # 全部样式（含刷片全屏卡片）
├── js/
│   ├── app.js          # 路由、事件、页面渲染、设置、同步
│   ├── feed.js         # 刷片引擎：候选池 → 粗筛 → 精算 → 多样化
│   ├── reco.js         # 推荐算法（纯函数，可单测）
│   ├── store.js        # 个人数据：片库 / 评分 / 进度 / 导入导出
│   ├── tmdb.js         # TMDB 接口封装（支持自定义 baseURL / 代理密钥）
│   ├── sync.js         # GitHub Gist 同步
│   ├── ui.js           # 卡片 / 详情 / 演员页的 HTML 生成
│   └── util.js         # 小工具
├── worker/
│   ├── tmdb-proxy.js   # Cloudflare Worker 转发（免费）
│   └── wrangler.toml
├── tests/reco.test.mjs # 推荐算法单测：node tests/reco.test.mjs
└── package.json
```

---

## 常见问题

**「连不上接口地址」/ 一直转圈**
接口地址没填对，或者没部署 Worker。国内直连 `https://api.themoviedb.org/3` 基本必挂。

**「TMDB 拒绝了请求」**
Key 填错或类型搞混了：v3 是 32 位十六进制，v4 是 `eyJ` 开头的长串。另外确认接口地址末尾有 `/3`。

**海报是灰的 / 不显示**
`image.tmdb.org` 被拦。换个网络，或在 Worker 里把 `/t/p/*` 也用起来（前端改 `js/tmdb.js` 的 `IMAGE` 常量指向你的 Worker）。

**手机上「添加到主屏幕」能用吗**
能，但本项目暂未做 PWA 离线缓存，断网打不开。

**换浏览器数据就没了？**
localStorage 按「设备 + 浏览器」隔离。用导出/导入或 Gist 同步。

**iOS Safari 无痕模式**
无痕下 localStorage 不可写，片库保存会失败。请用普通模式。

**会不会把我的数据传到服务器？**
不会。除了 TMDB 的公开数据请求和（你主动开启的）Gist 同步，没有任何出站请求。没有埋点、没有统计。

---

## 已知限制

- 只有你自己用，没有账号体系、没有社交、没有长评（数据结构里留了 `note` 字段，以后要加不用改结构）。
- 中文片名/简介来自 TMDB，部分冷门片只有英文。
- 没有离线缓存，断网只有片库能看。
- 推荐质量依赖你标记的数量：标到 10 部以上才明显变准。

---

## 署名

本产品使用 TMDB API，但未获 TMDB 认可或认证。
This product uses the TMDB API but is not endorsed or certified by TMDB.
