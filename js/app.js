/* 主逻辑：路由、刷片、片库、搜索、详情、设置、云同步 */

import { featuresOf, store } from "./store.js";
import { Tmdb, DEFAULT_BASE } from "./tmdb.js";
import { FeedEngine } from "./feed.js";
import { GistSync } from "./sync.js";
import {
  closeModal,
  detailHtml,
  feedCardHtml,
  gridCardHtml,
  isModalOpen,
  openModal,
  personHeadHtml,
  skeletonCards,
  statsHtml,
  toast,
} from "./ui.js";
import { debounce, qs, qsa } from "./util.js";

const tmdb = new Tmdb(store.settings.tmdbKey, {
  base: store.settings.baseUrl || DEFAULT_BASE,
  secret: store.settings.proxySecret,
  lang: store.settings.lang,
});

const engine = new FeedEngine({ tmdb, store });

let sync = null;

const app = {
  view: "feed",
  previousView: "feed",
  syncing: false,
  genres: { movie: [], tv: [] },
  genreName: {},
  index: new Map(), // key -> item，任何渲染过的卡片都登记在这里，方便按钮反查
  feed: { loading: false, exhausted: false, cards: [], done: new Set(), observer: null },
  search: {
    mode: "discover",
    q: "",
    type: "multi",
    genres: new Set(),
    yearFrom: "",
    yearTo: "",
    sort: "popularity.desc",
    page: 1,
    totalPages: 0,
    items: [],
  },
  library: { tab: "watched", type: "", genre: "", sort: "recent", q: "" },
  person: { id: 0, from: "feed" },
  syncTimer: 0,
};

/* ============================ 启动 ============================ */

async function init() {
  store.load();
  bindEvents();
  bindStore();
  setSyncState(store.settings.ghToken && store.settings.gistId ? "ok" : "none");

  if (!tmdb.configured) {
    showFeedEmpty();
    openSettings({ firstRun: true });
    return;
  }

  await bootData();
}

async function bootData() {
  try {
    const g = await tmdb.genres();
    app.genres = g;
    app.genreName = Object.fromEntries([...g.movie, ...g.tv].map((x) => [x.id, x.name]));
    fillGenreSelects();
    renderGenreChips();
  } catch (err) {
    toast(err.message || "加载分类失败", "err");
  }

  await Promise.all([refreshFeed(true), renderLibrary(), runSearch({ reset: true })]);

  if (store.settings.autoSync && store.settings.ghToken && store.settings.gistId) pullFromCloud({ silent: true });
}

/* ============================ 视图路由 ============================ */

function setView(name) {
  if (!["feed", "library", "search", "person"].includes(name)) name = "feed";
  if (name === "person" && app.view !== "person") app.person.from = app.view;
  app.view = name;
  for (const el of qsa(".view")) el.hidden = el.id !== `view-${name}`;
  for (const tab of qsa(".tab")) tab.setAttribute("aria-selected", String(tab.dataset.view === name));

  if (name === "library") renderLibrary();
  if (name === "search" && !app.search.items.length) runSearch({ reset: true });
  if (name === "feed" && !app.feed.cards.length) refreshFeed(true);
  location.hash = `#/${name}`;
}

/* ============================ 刷片 ============================ */

async function refreshFeed(initial = false) {
  if (app.feed.loading) return;
  if (initial) app.feed.exhausted = false;
  if (app.feed.exhausted && !initial) return;

  app.feed.loading = true;
  const track = qs("#feedTrack");
  const sentinel = qs("#feedSentinel");

  if (initial) {
    engine.reset();
    app.feed.cards = [];
    app.feed.done.clear();
    track.innerHTML = `<div class="feed-card" style="display:grid;place-items:center">
      <div style="display:flex;flex-direction:column;align-items:center;gap:12px;color:var(--muted)">
        <span class="spinner"></span><span>正在按你的口味找片…</span>
      </div></div>`;
  }

  try {
    const cards = await engine.fill(6);
    if (initial) track.innerHTML = "";

    if (!cards.length) {
      app.feed.exhausted = true;
      if (!app.feed.cards.length) {
        showFeedEmpty(engine.lastError || "");
      } else {
        sentinel.innerHTML = "<span>暂时没有更多了，点「换一批」再试</span>";
      }
      updateFeedHint();
      return;
    }

    track.insertAdjacentHTML(
      "beforeend",
      cards.map((card) => feedCardHtml(card, { genreName: app.genreName })).join(""),
    );
    app.feed.cards.push(...cards);
    cards.forEach((c) => remember(c.item));
    app.feed.exhausted = false;
    qs("#feedEmpty").hidden = true;
    sentinel.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>正在找下一批…</span>';
    updateFeedHint();
  } catch (err) {
    toast(err.message || "找片失败", "err");
    if (initial) track.innerHTML = "";
    app.feed.exhausted = true;
  } finally {
    app.feed.loading = false;
    sentinel.hidden = app.feed.exhausted;
    if (!app.feed.exhausted) observeSentinel();
  }
}

function updateFeedHint() {
  const hint = qs("#feedHint");
  const counts = store.counts();
  if (!hint) return;
  if (counts.watched === 0) {
    hint.textContent = "先刷几部，点「看过」—— 越刷越准";
  } else {
    hint.textContent = `基于你看过的 ${counts.watched} 部 · 已看 ${counts.watched} · 想看 ${counts.wish}`;
  }
}

function showFeedEmpty(detail = "") {
  const empty = qs("#feedEmpty");
  const track = qs("#feedTrack");
  if (track) track.innerHTML = "";
  if (empty) empty.hidden = false;

  const msg = qs(".feed-empty__msg");
  if (msg) {
    if (!tmdb.configured) {
      msg.textContent = "还没有配置数据源。点下面的「去设置」填 TMDB Key 和接口地址。";
    } else if (detail) {
      msg.textContent = `推荐加载失败：${detail}`;
    } else {
      msg.textContent = "暂时没有可推荐的内容。点「重试」或「换一批」再试一次。";
    }
  }

  const hint = qs("#feedHint");
  if (hint) hint.textContent = tmdb.configured ? "推荐暂时没取到数据" : "先配置 TMDB 凭据";
}

function observeSentinel() {
  const sentinel = qs("#feedSentinel");
  const scroller = qs("#feedScroller");
  if (!sentinel || !scroller) return;
  if (app.feed.observer) app.feed.observer.disconnect();
  app.feed.observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && app.view === "feed") refreshFeed(false);
    },
    { root: scroller, rootMargin: "300px" },
  );
  app.feed.observer.observe(sentinel);
}

function markCard(el, status) {
  if (!el || el.dataset.done === "1") return;
  const key = el.dataset.key;
  const card = app.feed.cards.find((c) => c.item.key === key);
  const features = card?.features || (card?.details ? featuresOf(card.details) : null);
  const item = card?.details
    ? { ...card.details, key, features }
    : { ...(card?.item || {}), key, features };

  const result = store.toggle(item, status);
  el.dataset.done = "1";
  el.classList.add("is-done");
  el.style.opacity = "0.35";
  for (const btn of qsa("button", el)) btn.disabled = true;

  const labels = { watched: "已标记看过", wish: "已加入想看", skipped: "已标记没兴趣" };
  toast(result ? labels[status] : "已从片库移除", result ? "ok" : "info");
  updateFeedHint();
  scrollNext(el);
}

function scrollNext(el) {
  const cards = qsa(".feed-card", qs("#feedTrack"));
  const index = cards.indexOf(el);
  const next = cards[index + 1];
  if (next) {
    next.scrollIntoView({ behavior: "smooth", block: "start" });
  } else if (app.view === "feed") {
    refreshFeed(false);
  }
}

/* ============================ 片库 ============================ */

function visibleLibraryEntries() {
  const { tab, type, genre, sort, q } = app.library;
  let list = store.all();

  if (tab === "watched") list = list.filter((e) => e.status === "watched");
  else if (tab === "wish") list = list.filter((e) => e.status === "wish");
  else if (tab === "progress") list = list.filter((e) => e.status === "watched" && e.type === "tv");

  if (type) list = list.filter((e) => e.type === type);
  if (genre) list = list.filter((e) => (e.features?.genres || []).includes(Number(genre)));
  if (q.trim()) {
    const needle = q.trim().toLowerCase();
    list = list.filter(
      (e) => e.title.toLowerCase().includes(needle) || (e.original || "").toLowerCase().includes(needle),
    );
  }

  const by = {
    recent: (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0),
    rating: (a, b) => (b.rating || 0) - (a.rating || 0),
    year: (a, b) => (b.year || 0) - (a.year || 0),
    title: (a, b) => a.title.localeCompare(b.title, "zh-CN"),
  };
  return list.sort(by[sort] || by.recent);
}

function renderLibrary() {
  const counts = store.counts();
  qs("#libStats").innerHTML = statsHtml(counts, app.genreName);

  const list = visibleLibraryEntries();
  const grid = qs("#libGrid");
  const empty = qs("#libEmpty");

  if (!list.length) {
    grid.innerHTML = "";
    empty.hidden = false;
    return;
  }
  empty.hidden = true;
  grid.innerHTML = list
    .map((entry) => {
      const item = remember(toItem(entry));
      return gridCardHtml(item, { entry, genreName: app.genreName });
    })
    .join("");
}

/** 登记卡片数据，供「已看 / 想看」按钮按 key 反查 */
function remember(item) {
  if (item?.key) app.index.set(item.key, item);
  return item;
}

/** store 条目 → 卡片需要的 item 形状 */
function toItem(entry) {
  return {
    key: entry.key,
    type: entry.type,
    id: entry.id,
    title: entry.title,
    original: entry.original,
    year: entry.year,
    poster: entry.poster,
    backdrop: "",
    overview: "",
    vote: entry.vote || 0,
    votes: 0,
    popularity: 0,
    genreIds: entry.features?.genres || [],
    mediaLabel: entry.type === "tv" ? "剧集" : "电影",
  };
}

/* ============================ 搜索 ============================ */

function currentGenreIds() {
  return [...app.search.genres];
}

async function runSearch({ reset = false, more = false } = {}) {
  if (reset) {
    app.search.page = 1;
    app.search.items = [];
    const grid = qs("#searchGrid");
    if (grid) grid.innerHTML = skeletonCards(10);
  }
  if (more) app.search.page += 1;

  const status = qs("#searchStatus");
  const grid = qs("#searchGrid");
  if (status) {
    status.classList.remove("status--err");
    status.textContent = "正在检索…";
  }

  const s = app.search;
  try {
    let res;
    if (s.q.trim()) {
      res = await tmdb.search(s.q.trim(), { type: s.type === "multi" ? "multi" : s.type, page: s.page });
    } else {
      const types = s.type === "multi" ? ["movie", "tv"] : [s.type];
      const results = await Promise.all(
        types.map((t) =>
          tmdb
            .discover({
              type: t,
              genreIds: currentGenreIds(),
              yearFrom: s.yearFrom,
              yearTo: s.yearTo,
              sort: s.sort,
              page: s.page,
            })
            .catch(() => ({ items: [], totalPages: 0 })),
        ),
      );
      res = {
        items: results.flatMap((r) => r.items).sort((a, b) => (b.popularity || 0) - (a.popularity || 0)),
        totalPages: Math.max(...results.map((r) => r.totalPages || 0), 1),
      };
    }

    s.items = more ? [...s.items, ...res.items] : res.items;
    s.totalPages = res.totalPages || 1;

    if (status) {
      status.textContent = s.items.length
        ? `共 ${s.items.length} 条${s.q ? `与「${s.q}」相关` : "结果"}${currentGenreIds().length ? "（已按分类筛选）" : ""}`
        : "没有找到，换个关键词或放宽筛选试试。";
    }

    renderSearchGrid();

    const moreBtn = qs("#moreBtn");
    if (moreBtn) moreBtn.hidden = s.page >= s.totalPages;
  } catch (err) {
    if (status) {
      status.classList.add("status--err");
      status.textContent = err.message || "检索失败";
    }
    if (reset) grid.innerHTML = "";
  }
}

/** 只重画结果网格（标记状态变化时用，避免重新发请求） */
function renderSearchGrid() {
  const grid = qs("#searchGrid");
  if (!grid) return;
  app.search.items.forEach(remember);
  grid.innerHTML = app.search.items
    .map((item) => gridCardHtml(item, { entry: store.get(item.key), genreName: app.genreName }))
    .join("");
}

/* ============================ 详情 ============================ */

async function openDetail(key) {
  const [type, idRaw] = String(key).split(":");
  const id = Number(idRaw);
  if (!type || !id) return;

  openModal(`<div class="settings"><p class="status" style="margin:0">正在加载详情…</p></div>`);

  try {
    const details = await tmdb.details(type, id);
    const entry = store.get(key);
    const box = qs(".modal__box");
    box.innerHTML = detailHtml(details, entry, { genreName: app.genreName });
    wireDetail(details);
  } catch (err) {
    closeModal();
    toast(err.message || "加载详情失败", "err");
  }
}

function wireDetail(details) {
  const box = qs(".modal__box");
  if (!box) return;

  /** 详情 → 可入库的 item（带上推荐特征） */
  const detailItem = () => ({
    ...details,
    key: details.key,
    features: store.get(details.key)?.features || featuresOf(details),
  });

  const refreshEntry = () => {
    const entry = store.get(details.key);
    const status = entry?.status || "";
    for (const btn of qsa("[data-status]", box)) {
      if (btn.dataset.status === "clear") continue;
      btn.dataset.on = String(btn.dataset.status === status);
    }
    const rating = qs("[data-rating]", box);
    const num = qs("[data-rating-num]", box);
    if (rating) rating.value = entry?.rating || 0;
    if (num) num.textContent = entry?.rating > 0 ? `${entry.rating} 分` : "未评";
    const note = qs("[data-note]", box);
    if (note && document.activeElement !== note) note.value = entry?.note || "";
  };

  box.addEventListener("click", (event) => {
    const statusBtn = event.target.closest("[data-status]");
    if (statusBtn) {
      const status = statusBtn.dataset.status;
      const entry = store.get(details.key);
      if (status === "clear") {
        if (entry) store.remove(details.key);
        refreshEntry();
        toast("已清除标记");
        return;
      }
      const wasSame = entry?.status === status;
      store.toggle(detailItem(), status);
      if (wasSame) toast("已取消标记");
      refreshEntry();
      return;
    }

    const person = event.target.closest("[data-person]");
    if (person) {
      closeModal();
      openPerson(Number(person.dataset.person));
      return;
    }

    const open = event.target.closest("[data-open]");
    if (open) {
      openDetail(open.dataset.open);
    }
  });

  const rating = qs("[data-rating]", box);
  if (rating) {
    rating.addEventListener("input", () => {
      const num = qs("[data-rating-num]", box);
      if (num) num.textContent = rating.value > 0 ? `${rating.value} 分` : "未评";
    });
    rating.addEventListener("change", () => {
      if (!store.get(details.key)) store.toggle(detailItem(), "watched");
      store.update(details.key, { rating: Number(rating.value) });
      toast("评分已保存", "ok");
    });
  }

  const note = qs("[data-note]", box);
  if (note) {
    note.addEventListener(
      "input",
      debounce(() => {
        if (!store.get(details.key)) store.toggle(detailItem(), "watched");
        store.update(details.key, { note: note.value });
      }, 600),
    );
  }

  const season = qs("[data-season]", box);
  const episode = qs("[data-episode]", box);
  const saveProgress = () => {
    if (!store.get(details.key)) store.toggle(detailItem(), "watched");
    store.update(details.key, {
      progress: { season: Number(season?.value) || 1, episode: Number(episode?.value) || 0 },
    });
    const entry = store.get(details.key);
    toast(`追剧进度：S${entry.progress.season}E${entry.progress.episode}`, "ok");
  };
  if (season) season.addEventListener("change", saveProgress);
  if (episode) episode.addEventListener("change", saveProgress);
}

/* ============================ 演员页 ============================ */

async function openPerson(personId) {
  if (!personId) return;
  setView("person");
  app.previousView = app.person.from;
  const head = qs("#personHead");
  const grid = qs("#personGrid");
  head.innerHTML = `<p class="status">正在加载…</p>`;
  grid.innerHTML = skeletonCards(8);

  try {
    const [person, credits] = await Promise.all([tmdb.person(personId), tmdb.personCredits(personId)]);
    head.innerHTML = personHeadHtml(person, credits.length);
    credits.forEach(remember);
    grid.innerHTML = credits
      .map((item) => gridCardHtml(item, { entry: store.get(item.key), genreName: app.genreName }))
      .join("");
    if (!credits.length) grid.innerHTML = `<p class="status">没有找到作品。</p>`;
  } catch (err) {
    head.innerHTML = "";
    grid.innerHTML = `<p class="status status--err">${err.message}</p>`;
  }
}

/* ============================ 设置 ============================ */

function settingsHtml({ firstRun = false } = {}) {
  const s = store.settings;
  const counts = store.counts();
  return `
<div class="settings">
  <div>
    <h2>${firstRun ? "先配置数据源" : "设置"}</h2>
    <p class="note">
      本项目零成本：GitHub Pages 免费托管，数据来自 TMDB（免费），个人数据存在你的浏览器里。
      国内直连 <code>api.themoviedb.org</code> 通常不通，建议填自己部署的 Cloudflare Worker 转发地址（免费，见 README）。
    </p>
  </div>

  <div class="field">
    <label for="setKey">TMDB API Key / Read Token</label>
    <input id="setKey" type="password" value="${escapeAttr(s.tmdbKey)}" placeholder="32 位 API Key，或 eyJ 开头的 v4 读令牌" autocomplete="off" />
    <span class="hint">在 themoviedb.org → 设置 → API 里免费申请。</span>
  </div>

  <div class="field">
    <label for="setBase">接口地址（Base URL）</label>
    <input id="setBase" type="text" value="${escapeAttr(s.baseUrl)}" placeholder="${DEFAULT_BASE}" autocomplete="off" />
    <span class="hint">国内建议填 Worker 地址，例如 <code>https://你的名字.workers.dev/3</code>；留空则用官方地址。</span>
  </div>

  <div class="field">
    <label for="setSecret">代理密钥（可选）</label>
    <input id="setSecret" type="password" value="${escapeAttr(s.proxySecret)}" placeholder="Worker 上设了 SECRET 才需要填" autocomplete="off" />
  </div>

  <div class="row">
    <button class="btn btn--primary" id="btnTest" type="button">测试连接</button>
    <button class="btn" id="btnSaveSettings" type="button">保存</button>
    <button class="btn btn--small" id="btnDiagnose" type="button">运行诊断</button>
    <span class="status" id="testStatus" style="margin:0"></span>
  </div>
  <pre id="diagOut" class="diag" hidden></pre>

  <div class="divider"></div>

  <h3>跨设备同步（可选，免费）</h3>
  <p class="hint">把片库保存到你的私有 GitHub Gist。只需要一个勾了 <code>gist</code> 权限的 token，不花钱、不经过任何服务器。</p>
  <div class="field">
    <label for="setToken">GitHub Token</label>
    <input id="setToken" type="password" value="${escapeAttr(s.ghToken)}" placeholder="ghp_… 或 github_pat_…" autocomplete="off" />
  </div>
  <div class="row">
    <button class="btn btn--small" id="btnConnectSync" type="button">连接并创建/绑定 Gist</button>
    <button class="btn btn--small" id="btnPull" type="button">从云端拉取</button>
    <button class="btn btn--small" id="btnPush" type="button">上传到云端</button>
  </div>
  <label class="check"><input type="checkbox" id="setAutoSync" ${s.autoSync ? "checked" : ""} /> 自动同步（每次修改后上传）</label>
  <div class="hint" id="syncInfo">${s.gistId ? `已绑定 Gist：<code>${escapeHtmlText(s.gistId)}</code>` : "尚未绑定 Gist"}</div>

  <div class="divider"></div>

  <h3>数据</h3>
  <p class="hint">当前：看过 ${counts.watched} · 想看 ${counts.wish} · 跳过 ${counts.skipped}</p>
  <div class="row">
    <button class="btn btn--small" id="btnExport" type="button">导出 JSON</button>
    <button class="btn btn--small" id="btnImport" type="button">导入 JSON</button>
    <button class="btn btn--small" id="btnClearSkipped" type="button">清空「没兴趣」</button>
    <button class="btn btn--small btn--danger" id="btnClearAll" type="button">清空片库</button>
  </div>
  <input id="importFile" type="file" accept="application/json,.json" hidden />

  <div class="note note--warn">
    隐私：片库只存在本机浏览器（localStorage），只有你主动开启同步或导出时才会离开这台设备。
    清空浏览器数据会连同片库一起消失，建议偶尔导出备份。
  </div>
</div>`;
}

function openSettings({ firstRun = false } = {}) {
  openModal(settingsHtml({ firstRun }));
  wireSettings();
}

function wireSettings() {
  const box = qs(".modal__box");
  const read = () => ({
    tmdbKey: qs("#setKey", box).value.trim(),
    baseUrl: qs("#setBase", box).value.trim(),
    proxySecret: qs("#setSecret", box).value.trim(),
    ghToken: qs("#setToken", box).value.trim(),
    autoSync: qs("#setAutoSync", box).checked,
  });

  qs("#btnTest", box).addEventListener("click", async () => {
    const status = qs("#testStatus", box);
    const { tmdbKey, baseUrl, proxySecret } = read();
    if (!tmdbKey) {
      status.textContent = "先填 API Key";
      status.classList.add("status--err");
      return;
    }
    status.classList.remove("status--err");
    status.textContent = "测试中…";
    const probe = new Tmdb(tmdbKey, { base: baseUrl || DEFAULT_BASE, secret: proxySecret });
    try {
      const r = await probe.ping();
      status.textContent = `连接成功（${r.ms}ms）`;
      toast("连接正常", "ok");
    } catch (err) {
      status.classList.add("status--err");
      status.textContent = err.message;
    }
  });

  qs("#btnSaveSettings", box).addEventListener("click", async () => {
    const next = read();
    store.updateSettings({ ...next, onboarded: true });
    tmdb.configure({ key: next.tmdbKey, base: next.baseUrl || DEFAULT_BASE, secret: next.proxySecret });
    toast("已保存", "ok");
    closeModal();
    engine.reset();
    await bootData();
  });

  qs("#btnDiagnose", box).addEventListener("click", async () => {
    const out = qs("#diagOut", box);
    const { tmdbKey, baseUrl, proxySecret } = read();
    out.hidden = false;
    if (!tmdbKey) {
      out.textContent = "先填 API Key";
      return;
    }

    const probe = new Tmdb(tmdbKey, { base: baseUrl || DEFAULT_BASE, secret: proxySecret });
    const checks = [
      ["配置 /configuration", () => probe.get("/configuration", {}, { ttl: 0, force: true })],
      ["分类 /genre/movie/list", () => probe.get("/genre/movie/list", {}, { ttl: 0, force: true })],
      ["热门 /trending/all/week", () => probe.get("/trending/all/week", {}, { ttl: 0, force: true })],
      ["电影详情 /movie/603", () => probe.details("movie", 603)],
      ["剧集详情 /tv/1399", () => probe.details("tv", 1399)],
      ["搜索 /search/multi", () => probe.search("盗梦空间")],
    ];

    const lines = [`接口地址：${probe.base}`];
    out.textContent = lines.join("\n");
    for (const [name, fn] of checks) {
      const t0 = performance.now();
      try {
        await fn();
        lines.push(`✓ ${name}   ${Math.round(performance.now() - t0)}ms`);
      } catch (err) {
        lines.push(`✗ ${name}\n     ${err.message}`);
      }
      out.textContent = lines.join("\n");
    }
    lines.push("\n把这段结果截图发我");
    out.textContent = lines.join("\n");
  });

  qs("#btnConnectSync", box).addEventListener("click", async () => {    const { ghToken } = read();
    if (!ghToken) return toast("先填 GitHub Token", "err");
    const info = qs("#syncInfo", box);
    info.textContent = "正在连接 GitHub…";
    try {
      sync = new GistSync({ token: ghToken });
      const me = await sync.whoami();
      store.updateSettings({ ghToken });
      const created = await sync.ensure({ app: "cinelog", version: 2, state: store.exportState() });
      store.updateSettings({ gistId: sync.gistId });
      info.innerHTML = `已连接 <b>${escapeHtmlText(me.login)}</b> · Gist <code>${escapeHtmlText(sync.gistId)}</code>`;
      toast(created.created ? "已创建私有 Gist 并上传" : "已绑定现有 Gist", "ok");
      setSyncState("ok");
    } catch (err) {
      info.textContent = err.message;
      toast(err.message, "err");
      setSyncState("err");
    }
  });

  qs("#btnPull", box).addEventListener("click", () => pullFromCloud({ fromSettings: true }));
  qs("#btnPush", box).addEventListener("click", () => pushToCloud({ fromSettings: true }));

  qs("#setAutoSync", box).addEventListener("change", (e) => {
    store.updateSettings({ autoSync: e.target.checked });
  });

  qs("#btnExport", box).addEventListener("click", exportJson);
  qs("#btnImport", box).addEventListener("click", () => qs("#importFile", box).click());
  qs("#importFile", box).addEventListener("change", (e) => importJson(e.target.files?.[0]));

  qs("#btnClearSkipped", box).addEventListener("click", () => {
    const n = store.clearSkipped();
    toast(n ? `已清除 ${n} 条` : "没有可清除的", n ? "ok" : "info");
    closeModal();
  });

  qs("#btnClearAll", box).addEventListener("click", () => {
    if (!confirm("清空所有片库数据？这个操作不可撤销（建议先导出备份）。")) return;
    store.clearAll();
    engine.reset();
    toast("已清空");
    closeModal();
    refreshFeed(true);
  });
}

/* ============================ 云同步 ============================ */

function setSyncState(state) {
  const dot = qs("#syncDot");
  if (dot) dot.dataset.s = state;
}

function ensureSync() {
  const { ghToken, gistId } = store.settings;
  if (!ghToken) throw new Error("还没填 GitHub Token");
  sync = new GistSync({ token: ghToken, gistId });
  return sync;
}

async function pullFromCloud({ silent = false, fromSettings = false } = {}) {
  if (app.syncing) return;
  app.syncing = true;
  try {
    setSyncState("busy");
    const client = ensureSync();
    const remote = await client.pull();
    if (!remote?.state) {
      if (!silent) toast("云端还没有数据", "info");
      setSyncState("ok");
      return;
    }
    const changed = store.merge(remote.state);
    store.updateSettings({ gistId: client.gistId });
    store.markSynced();
    setSyncState("ok");
    if (!silent) toast(changed ? "已从云端合并" : "云端与本地一致", "ok");
    refreshFeed(true);
    renderLibrary();
    if (fromSettings) closeModal();
  } catch (err) {
    setSyncState("err");
    if (!silent) toast(err.message, "err");
  } finally {
    app.syncing = false;
  }
}

let pushTimer = 0;
async function pushToCloud({ fromSettings = false } = {}) {
  clearTimeout(pushTimer);
  if (app.syncing) return null;
  app.syncing = true;
  try {
    setSyncState("busy");
    const client = ensureSync();
    const res = await client.push(store.exportState());
    store.updateSettings({ gistId: client.gistId });
    store.markSynced();
    setSyncState("ok");
    if (fromSettings) {
      toast("已上传到云端", "ok");
      closeModal();
    }
    return res;
  } catch (err) {
    setSyncState("err");
    if (fromSettings) toast(err.message, "err");
    return null;
  } finally {
    app.syncing = false;
  }
}

function schedulePush() {
  if (app.syncing) return;
  if (!store.settings.autoSync || !store.settings.ghToken || !store.settings.gistId) return;
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => pushToCloud(), 4000);
}

/* ============================ 导入导出 ============================ */

function exportJson() {
  const blob = new Blob([JSON.stringify(store.exportState(), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const d = new Date();
  const stamp = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  a.href = url;
  a.download = `cinelog-${stamp}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast("已导出", "ok");
}

async function importJson(file) {
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    const replace = confirm("点「确定」= 覆盖本地片库；点「取消」= 与本地合并（推荐）");
    store.importState(data, { mode: replace ? "replace" : "merge" });
    engine.reset();
    toast("导入完成", "ok");
    closeModal();
    await refreshFeed(true);
    renderLibrary();
  } catch (err) {
    toast(`导入失败：${err.message}`, "err");
  }
}

/* ============================ 绑定事件 ============================ */

function bindStore() {
  store.on(() => {
    if (app.view === "library") renderLibrary();
    updateFeedHint();
    schedulePush();
  });
}

function bindEvents() {
  for (const tab of qsa(".tab")) tab.addEventListener("click", () => setView(tab.dataset.view));
  qs("#btnSettings").addEventListener("click", () => openSettings());
  qs("#btnOpenSettings2")?.addEventListener("click", () => openSettings());
  qs("#btnFeedRetry")?.addEventListener("click", () => refreshFeed(true));
  qs("#btnFeedRefresh").addEventListener("click", () => refreshFeed(true));
  qs("#btnPersonBack").addEventListener("click", () => setView(app.previousView || "feed"));

  // 全局：卡片 / 详情的点击代理
  document.addEventListener("click", (event) => {
    const feedBtn = event.target.closest(".feed-card [data-act], .feed-card[data-act]");
    if (feedBtn && app.view === "feed") {
      const card = feedBtn.closest(".feed-card");
      const act = feedBtn.dataset.act;
      if (act === "detail") {
        openDetail(card.dataset.key);
        return;
      }
      event.stopPropagation();
      markCard(card, act === "watched" ? "watched" : act === "wish" ? "wish" : "skipped");
      return;
    }

    const card = event.target.closest(".card[data-act='open']");
    if (card && !event.target.closest(".mini-btn")) {
      openDetail(card.dataset.key);
      return;
    }

    const mini = event.target.closest(".card .mini-btn");
    if (mini) {
      const host = mini.closest(".card");
      const key = host?.dataset.key;
      if (!key) return;
      const entry = store.get(key);
      const base = app.index.get(key) || (entry ? toItem(entry) : null);
      if (!base) return;

      const status = mini.dataset.act === "wish" ? "wish" : "watched";
      const item = { ...base, key, features: entry?.features || base.features || null };
      const result = store.toggle(item, status);
      toast(
        result ? (status === "wish" ? "已加入想看" : "已标记看过") : "已从片库移除",
        result ? "ok" : "info",
      );

      // 列表页标记的条目还没有演员/关键词，后台补一次，推荐才准
      if (result && status === "watched" && !result.features) {
        tmdb
          .details(item.type, item.id)
          .then((d) => store.attachFeatures(key, featuresOf(d)))
          .catch(() => {});
      }

      if (app.view === "library") renderLibrary();
      else if (app.view === "search") renderSearchGrid();
      return;
    }

    if (event.target.closest("[data-close]")) closeModal();
    const goto = event.target.closest("[data-goto]");
    if (goto) setView(goto.dataset.goto);
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isModalOpen()) {
      closeModal();
      return;
    }
    if (app.view !== "feed" || isModalOpen()) return;
    const scroller = qs("#feedScroller");
    if (!scroller) return;
    const cards = qsa(".feed-card", qs("#feedTrack"));
    if (!cards.length) return;
    const current = cards.find((el) => {
      const r = el.getBoundingClientRect();
      return r.top >= -10 && r.top < window.innerHeight * 0.6;
    }) || cards[0];

    if (event.key === "ArrowDown" || event.key === "PageDown") {
      event.preventDefault();
      scrollNext(current);
    } else if (event.key === "ArrowUp" || event.key === "PageUp") {
      event.preventDefault();
      const i = cards.indexOf(current);
      const prev = cards[Math.max(0, i - 1)];
      prev?.scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (["1", "2", "3"].includes(event.key)) {
      const map = { 1: "watched", 2: "wish", 3: "skipped" };
      markCard(current, map[event.key]);
    }
  });

  // 搜索
  qs("#searchForm").addEventListener("submit", (event) => {
    event.preventDefault();
    app.search.q = qs("#searchInput").value;
    app.search.items = [];
    setView("search");
  });

  for (const seg of qsa("#searchSeg .seg")) {
    seg.addEventListener("click", () => {
      for (const other of qsa("#searchSeg .seg")) other.setAttribute("aria-pressed", "false");
      seg.setAttribute("aria-pressed", "true");
      app.search.type = seg.dataset.stype;
      runSearch({ reset: true });
    });
  }

  for (const el of ["#yearFrom", "#yearTo"]) {
    qs(el).addEventListener("change", () => {
      app.search.yearFrom = qs("#yearFrom").value;
      app.search.yearTo = qs("#yearTo").value;
      runSearch({ reset: true });
    });
  }

  qs("#sortSelect").addEventListener("change", (e) => {
    app.search.sort = e.target.value;
    runSearch({ reset: true });
  });

  qs("#btnResetFilters").addEventListener("click", () => {
    app.search = { ...app.search, genres: new Set(), yearFrom: "", yearTo: "", sort: "popularity.desc" };
    qs("#yearFrom").value = "";
    qs("#yearTo").value = "";
    qs("#sortSelect").value = "popularity.desc";
    renderGenreChips();
    runSearch({ reset: true });
  });

  qs("#genreChips").addEventListener("click", (e) => {
    const chip = e.target.closest("[data-genre]");
    if (!chip) return;
    const id = Number(chip.dataset.genre);
    if (app.search.genres.has(id)) app.search.genres.delete(id);
    else app.search.genres.add(id);
    chip.setAttribute("aria-pressed", String(app.search.genres.has(id)));
    runSearch({ reset: true });
  });

  qs("#moreBtn").addEventListener("click", () => runSearch({ more: true }));

  // 片库
  for (const seg of qsa("#libSeg .seg")) {
    seg.addEventListener("click", () => {
      for (const other of qsa("#libSeg .seg")) other.setAttribute("aria-pressed", "false");
      seg.setAttribute("aria-pressed", "true");
      app.library.tab = seg.dataset.lib;
      renderLibrary();
    });
  }
  qs("#libType").addEventListener("change", (e) => {
    app.library.type = e.target.value;
    renderLibrary();
  });
  qs("#libGenre").addEventListener("change", (e) => {
    app.library.genre = e.target.value;
    renderLibrary();
  });
  qs("#libSort").addEventListener("change", (e) => {
    app.library.sort = e.target.value;
    renderLibrary();
  });
  qs("#libFilter").addEventListener(
    "input",
    debounce((e) => {
      app.library.q = e.target.value;
      renderLibrary();
    }, 200),
  );

  window.addEventListener("hashchange", () => {
    const view = location.hash.replace(/^#\//, "") || "feed";
    if (view !== app.view) setView(view);
  });
}

/* ============================ 小工具 ============================ */

function fillGenreSelects() {
  const all = [...app.genres.movie, ...app.genres.tv];
  const map = new Map(all.map((g) => [g.id, g.name]));
  const options = [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "zh-CN"));

  const lib = qs("#libGenre");
  if (lib) {
    lib.innerHTML =
      '<option value="">全部分类</option>' +
      options.map(([id, name]) => `<option value="${id}">${escapeHtmlText(name)}</option>`).join("");
  }
}

function renderGenreChips() {
  const box = qs("#genreChips");
  if (!box) return;
  const all = [...app.genres.movie, ...app.genres.tv];
  const map = new Map(all.map((g) => [g.id, g.name]));
  const list = [...map.entries()].sort((a, b) => a[1].localeCompare(b[1], "zh-CN")).slice(0, 18);
  box.innerHTML = list
    .map(
      ([id, name]) =>
        `<button class="chip" data-genre="${id}" aria-pressed="${app.search.genres.has(id)}">${escapeHtmlText(name)}</button>`,
    )
    .join("");
}

function escapeHtmlText(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

const escapeAttr = (value) => escapeHtmlText(value).replaceAll("\n", "&#10;");

/* ============================ 启动 ============================ */

init();
