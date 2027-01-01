/* 主逻辑：路由、刷片、片库、搜索、详情、设置、云同步 */

import { featuresOf, store, inProgress, watchState, localDay, viewingDay } from "./store.js";
import { Tmdb, img } from "./tmdb.js";
import { FeedEngine } from "./feed.js";
import * as api from "./api.js";
import {
  closeModal,
  detailHtml,
  feedCardHtml,
  feedDecision,
  gridCardHtml,
  isModalOpen,
  openModal,
  personHeadHtml,
  skeletonCards,
  statsHtml,
  toast,
} from "./ui.js";
import { debounce, qs, qsa } from "./util.js";
import { initVersionWatch } from "./version.js";
import { openPrivacy } from "./privacy.js";
import { galaxyOf, isAnimeEntry, kindLabel } from "./kind.js";
import { TAGS, tagsForScope, resolveTagKeywords } from "./tags.js";
import { mountPosterRing } from "./gate.js";
import { preview, choose, preferences, preferenceNames } from "./welcome.js";
import { storage } from "./util.js";
import { noteSeen, seenRecently, useViewer } from "./impressions.js";
const optionKey = name => "cinelog.option:" + api.getUser() + ":" + name;
const option = (name, fallback) => storage.get(optionKey(name), fallback);
import { enrichWithTmdb, queryTag, resolveToTmdb, uniqueAnime, distinctEntries } from "./anilist.js";
import { localizeOverview, localizeReasons } from "./i18n.js";
import { enhanceSelects } from "./select.js";
import { initSwipe } from "./swipe.js";
import { Preferences, FeedPolicy } from "./preferences.js";
import { syncPreferences } from "./preference-sync.js";
import { openPreferences } from "./preference-ui.js";
import { semanticCache } from "./semantic-cache.js";

const tmdb = new Tmdb("server", {
  transport: (path, params) => api.tmdb(path, params),
  batchTransport: (requests) => api.tmdbBatch(requests),
});

const engine = new FeedEngine({ tmdb, store });
let book=null;

function allowedCard(card) {
  return !engine.policy || engine.policy.allows(card.item,card.details || engine.details.peek(card.item.key),card);
}

function applyPreferences() {
  exposureObserver?.disconnect();
  feedGen++;
  app.feed.cards=[];
  app.feed.pending=[];
  app.feed.loading=false;
  engine.policy.results.clear();
  clearFeedCache();
  qs("#feedTrack").replaceChildren();
  if (app.view==="library") renderLibrary();
  if (app.view==="feed") refreshFeed(true,{force:true});
}

async function syncBook(current=book,initial=null) {
  if (!current || current!==book || current.user!==api.getUser()) return;
  const previous=current.ready;
  const before=current.rows;
  const filters=()=>JSON.stringify(current.filters.filter(r=>engine.ranker || ["exclude","excludeKnown","require","warn"].includes(r.direction))
    .map(r=>[r.key,r.direction]).sort());
  const oldFilters=filters();
  // 首次请求失败后的重试也要取回片库，防止只恢复偏好就推荐已看作品。
  let snapshot=initial;
  if (!previous && !initial) {
    if (current.syncing) return;
    snapshot=api.takeStartup().then(data=>{
      if (current!==book || current.user!==api.getUser()) throw Error("账号已切换");
      applyingRemote=true;
      try { if (data.state) store.merge(data.state); } finally { applyingRemote=false; }
      return data;
    });
    snapshot.catch(()=>{});
  }
  const ok=await syncPreferences(current,api.preferenceTransport(current.user,snapshot));
  if (current!==book || current.user!==api.getUser()) return;
  const status=qs("#intentSync");
  if (status) status.textContent=current.status;
  if (current.conflicts?.size) toast(current.status);
  if (initial) return;
  if (!ok && !previous) return showFeedEmpty();
  if (previous!==ok || oldFilters!==filters()) applyPreferences();
  else if (Object.values(current.rows).some(r=>before[r.key]?.opId!==r.opId)) {
    reconcileFeed();
    if (app.view==="library") renderLibrary();
    if (ok && !app.feed.cards.length && !app.feed.loading && app.view==="feed") refreshFeed(true);
  }
}

function managePreferences() {
  if (book) openPreferences(book,{apply:applyPreferences,sync:()=>syncBook(),ranking:Boolean(engine.ranker),
    summary:()=>engine.policy.summary(),back:openSettings});
}

function decide(item,value) {
  const data=engine.details.peek(item.key) || item;
  const profile=value && /^(movie|tv):/.test(item.key) && data.key===data.type+":"+data.id &&
    Number.isSafeInteger(data.id) && data.id>0 ? semanticCache.get(data) : null;
  book.decide(item,value,profile);
  if (value==="reject" || value==="dislike") reconcileFeed();
  if (app.view==="library") renderLibrary();
  if (app.view==="search") renderSearchGrid();
}

function gridEntry(key) {
  const entry=store.get(key);
  if (inProgress(entry)) return entry;
  const decision=book?.intent(key)?.direction;
  if (decision==="want" && entry?.status!=="watched") return {...entry,status:"wish"};
  if (decision && entry?.status==="wish") return null;
  return entry;
}

// 快速模式先出卡、详情后到：把简介补到已经渲染出来的卡片上
engine.onDetails = (key, details, card) => {
  if (!app.feed.cards.includes(card)) return;
  if (!allowedCard(card)) return reconcileFeed();
  const el = document.querySelector(`.feed-card[data-key="${key}"]`);
  if (!el) return;
  const notice=el.querySelector("[data-notice]");
  if (notice) notice.textContent=card.notice || "";
  if (!details.overview) return;
  const current = el.querySelector(".feed-card__overview");
  if (current) {
    if (current.textContent !== details.overview) current.textContent = details.overview;
    return;
  }
  const info = el.querySelector(".feed-card__info");
  if (!info) return;
  const p = document.createElement("p");
  p.className = "feed-card__overview";
  p.textContent = details.overview;
  info.appendChild(p);
};

/* 共享后端同步状态 */
let applyingRemote = false;

const app = {
  view: "feed",
  previousView: "feed",
  syncing: false,
  genres: { movie: [], tv: [] },
  genreName: {},
  index: new Map(), // key -> item，任何渲染过的卡片都登记在这里，方便按钮反查
  feed: { loading: false, exhausted: false, cards: [], pending: [], done: new Set(), observer: null },
  search: {
    mode: "discover",
    q: "",
    type: "multi",
    genre: "",
    tags: new Set(), // 细分标签（搜索用，多选）
    country: "",
    lang: "",
    year: "",
    sort: "popularity.desc",
    page: 1,
    totalPages: 0,
    items: [],
  },
  library: { tab: "overview", layout:"grid", type: "", genre: "", sort: "recent", q: "", page: 1, sig: "" },
  person: { id: 0, from: "feed" },
  syncTimer: 0,
  taste: { graph: null, genreName: {}, backfilling: false, attempted: new Set() },
};

/* 调试钩子：控制台里可以直接看引擎状态（不影响正常使用） */
window.__CINELOG_DEBUG__ = {
  get engine() {
    return engine;
  },
  get store() {
    return store;
  },
  get app() {
    return app;
  },
  fill: (n = 6) => engine.fill(n),
};

/* ============================ 启动 ============================ */

async function init() {
  bindEvents();
  bindStore();
  wireGate();
  initVersionWatch();

  const user = api.getUser();
  const token = api.getToken();
  store.load(user);
  setSyncState("none");

  if (!token || !user) {
    showGate();
    return;
  }
  await startShared();
}

/** 已登录：拉共享片库 → 进入主界面 */
async function startShared() {
  useViewer(api.getUser());
  const current=book=new Preferences(api.getUser());
  engine.policy=new FeedPolicy(current);
  engine.ranker=null;
  // 无实验标记时连评分模块也不加载。实验模块不可用时保留原排序。
  let trial;
  try {
    if (sessionStorage.getItem("cinelog.stage4:"+current.user)==="on") {
      trial=import("./ranking.js").then(m=>{
        if (book===current && m.experimentEnabled(current.user)) engine.ranker=new m.ExperimentalRanker(engine);
      }).catch(()=>{});
    }
  } catch { /* 存储禁用时不参加实验 */ }
  current.onEdit=debounce(()=>syncBook(current),650);
  const snapshot=api.takeStartup();
  const ready=syncBook(current,snapshot);
  // 公共分类和账号同步并行。个人过滤仍等偏好核实后执行。
  const genresReady = loadGenres();
  qs("#feedTrack").textContent="正在核对观影偏好…";
  engine.detailInterest = new Map();
  hideGate();
  updateRoleBadge();
  if (location.hash === "#/challenge") setView("challenge");

  // 冷启动与偏好核实共享一次读取，先合并本机片库，再显示卡片。
  const syncing = (async () => {
    setSyncState("busy");
    updateRoleBadge();
    try {
      const remote = (await snapshot).state;
      if (current!==book || current.user!==api.getUser()) return;
      updateRoleBadge();
      if (remote) {
        applyingRemote = true;
        store.merge(remote);
        applyingRemote = false;
        reconcileFeed();
        if (app.view === "library") renderLibrary();
        updateFeedHint();
      }
      setSyncState("ok");
    } catch (err) {
      applyingRemote = false;
      setSyncState("err");
      if (err.needsLogin) {
        showGate("登录已过期，请重新输入口令");
        return;
      }
      toast(err.message || "拉取云端数据失败", "err");
    }
  })();

  const user = api.getUser();
  engine.preferences = preferences(user) || [];
  if (!store.all().length) {
    qs("#feedTrack").innerHTML = '<p class="status">正在同步片库，排除已看作品…</p>';
    await syncing;
    if (!api.getToken()) return;
  }
  // 老用户无可用缓存时，主路候选可与同步并行。准入、打分和展示仍须等云端核实。
  const canPrepare = !trial && store.all().length && app.view==="feed" && !app.feed.loading &&
    ![...(readFeedCache() || []), ...readPendingCache().flat()].some(c =>
      c?.item?.key && !inLibrary(c.item.key) && !seenRecently(c.item.key));
  const prepared = canPrepare ? refreshFeed(true,{verified:ready}) : null;
  if (!store.all().length && !preferences(user) && (await snapshot.catch(()=>null))) {
    engine.preferences = await choose(user) || [];
    clearFeedCache();
  }
  await ready;
  if (trial) await trial;
  if (book!==current || !api.getToken()) return;
  await bootData(genresReady,prepared);
  syncing.catch(() => {});

  // 后台补国家字段（影谱/片库判断动漫要用），不阻塞首屏
  setTimeout(() => backfillCountries().catch(() => {}), 4000);

  // 从登录页双击某张海报进来的：登录后直接打开那部片的详情
  const pending = (() => {
    try {
      return sessionStorage.getItem("cinelog.pendingDetail") || "";
    } catch {
      return "";
    }
  })();
  if (pending) {
    try {
      sessionStorage.removeItem("cinelog.pendingDetail");
    } catch {
      /* ignore */
    }
    setTimeout(() => {
      openDetail(pending).catch(() => {});
    }, 150);
  }

}

function loadGenres() {
  return tmdb
    .genres()
    .then((g) => {
      app.genres = g;
      app.genreName = Object.fromEntries([...g.movie, ...g.tv].map((x) => [x.id, x.name]));
      fillGenreSelects();
      if (app.view === "taste" && app.taste.graph) ensureTaste();
      renderSearchFilters();
    })
    .catch((err) => toast(err.message || "加载分类失败", "err"));
}

async function bootData(genresReady,prepared) {
  genresReady.then(()=>{if(location.hash==="#/taste" && app.view!=="taste")setView("taste");});

  // 上次刷到的那一批：直接沿用，不要一进来就换成新的一批
  const hadCache = !prepared && !engine.ranker && paintCachedFeed();

  // 搜索页改成打开时再加载，启动时少发两个请求
  await Promise.all([prepared || (hadCache ? Promise.resolve() : refreshFeed(true)), renderLibrary(), genresReady]);

  // 用缓存起头时，滑到底再继续要下一批
  if (hadCache) {
    const sentinel = qs("#feedSentinel");
    if (sentinel) {
      sentinel.hidden = false;
      sentinel.innerHTML = ""; // 别常驻「正在找下一批」
    }
    observeSentinel();
  }
}

/* ---------- 刷片缓存（多级）：内存 → localStorage 多批 → 网络 ---------- */
const feedKey = () => (engine.ranker?"cinelog.feed.trial:":"cinelog.feed.v5:") + api.getUser() + ":" + engine.kind;
const FEED_CACHE_BATCHES = 4; // 最多记住最近 4 批，约 32 张
const FEED_CACHE_TTL = 24 * 3600 * 1000;

/** 内存里的一份，避免每次都 JSON.parse */
let feedCacheMem = null;

function readFeedCacheAll() {
  if (feedCacheMem?.scope === feedKey() && Date.now() - feedCacheMem.at < FEED_CACHE_TTL) return feedCacheMem;
  try {
    const raw = JSON.parse(localStorage.getItem(feedKey()) || "null");
    if (!raw || !Array.isArray(raw.batches)) return null;
    if (Date.now() - (raw.at || 0) > FEED_CACHE_TTL) return null;
    feedCacheMem = { ...raw, scope: feedKey() };
    return raw;
  } catch {
    return null;
  }
}

function writeFeedCache(next) {
  // 内存队列保留完整卡片，磁盘只存列表，避免把演职员和关联片反复序列化。
  next = { ...next, scope: feedKey(), pending: next.pending.map(batch => batch.map(slimCard)) };
  feedCacheMem = next;
  try {
    localStorage.setItem(feedKey(), JSON.stringify(next));
  } catch {
    /* 存不下就算了 */
  }
}

function slimCard(card) {
  const { features, ...item } = card.item;
  return { item, reasons: card.reasons || [], features: card.features || features || null, explore: card.explore };
}

function pushFeedCache(cards) {
  if (!cards?.length) return;
  const slim = cards.map(slimCard);
  const prev = readFeedCacheAll();
  const batches = [...(prev?.batches || []), slim].slice(-FEED_CACHE_BATCHES);
  writeFeedCache({ at: Date.now(), batches, pending: app.feed?.pending || prev?.pending || [] });
}

function clearFeedCache() {
  feedCacheMem = null;
  try {
    localStorage.removeItem(feedKey());
  } catch {
    /* ignore */
  }
}

/** 只更新预取队列（不追加新批次） */
function saveFeedCache(_cards, pending) {
  const prev = readFeedCacheAll();
  writeFeedCache({
    at: Date.now(),
    batches: prev?.batches || [],
    pending: pending || [],
  });
}

function readFeedCache() {
  const all = readFeedCacheAll();
  if (!all?.batches?.length) return null;
  const flat = all.batches.flat();
  return flat.length ? flat : null;
}

function readPendingCache() {
  const all = readFeedCacheAll();
  return Array.isArray(all?.pending) ? all.pending : [];
}

// 只有实际进入视野的卡片才计入曝光。后台预取只在本轮去重。
let exposureObserver;
function watchCards(track) {
  if (!window.IntersectionObserver) return;
  exposureObserver ??= new IntersectionObserver(rows => {
    for (const row of rows) {
      if (row.intersectionRatio < 0.55 || !row.isIntersecting) continue;
      const el = row.target;
      if (!el.isConnected || app.view !== "feed" || document.hidden ||
          document.body.classList.contains("is-gated") || isModalOpen()) continue;
      const key = el.dataset.key;
      engine.expose(app.feed.cards.find(c => c.item.key === key));
      noteSeen(key);
      engine.remember([{item:{key}}]);
      el.dataset.exposed = "1";
      exposureObserver.unobserve(el);
      // 真正开始刷动才预取一批。首页停留、省流模式均不增加请求。
      if (el.previousElementSibling && !app.feed.pending.length) prefetchFeed();
    }
  }, {root:qs("#feedScroller"),threshold:0.55});
  for (const el of qsa(".feed-card:not([data-exposed])",track)) exposureObserver.observe(el);
}

function inLibrary(key) {
  return store.has(key) || Boolean(store.state.removed?.[key]);
}

function freshCards(cards, used = new Set(app.feed.cards.map(c => c.item.key))) {
  return (cards || []).filter(c => {
    const key = c?.item?.key;
    if (!key || used.has(key) || inLibrary(key) || seenRecently(key) || !allowedCard(c)) return false;
    used.add(key);
    return true;
  });
}

function reconcileFeed() {
  const before = app.feed.cards.length;
  if (!before) return;
  const track = qs("#feedTrack");
  app.feed.cards = app.feed.cards.filter(c => !inLibrary(c.item.key) && allowedCard(c));
  const kept=new Map(app.feed.cards.map(c=>[c.item.key,c]));
  for (const el of qsa(".feed-card", track)) {
    const card=kept.get(el.dataset.key);
    if (card) {
      const hint=el.querySelector("[data-notice]");
      if (hint) hint.textContent=card.notice || "";
      paintCardState(el,store.get(el.dataset.key)?.status || "");
      continue;
    }
    exposureObserver?.unobserve(el);
    el.remove();
  }
  const used = new Set(app.feed.cards.map(c => c.item.key));
  app.feed.pending = app.feed.pending.map(batch => freshCards(batch,used)).filter(b => b.length);
  if (app.feed.cards.length < before && app.feed.cards.length < 4 && !app.feed.loading) {
    app.feed.exhausted = false;
    consumeFeed();
  }
}

function paintCachedFeed() {
  const used = new Set();
  const batches = [readFeedCache(), ...readPendingCache()].map(b => freshCards(b,used)).filter(b => b.length);
  if (!batches.length) return false;
  const cached = batches.shift();
  const track = qs("#feedTrack");
  if (!track) return false;
  track.innerHTML = cached
    .map((card, i) => feedCardHtml(card, { genreName: app.genreName, first:i===0 }))
    .join("");
  app.feed.cards = cached.slice();
  watchCards(track);
  // 预取队列也一起恢复（看一批、缓存两批）
  app.feed.pending = batches;
  // 恢复最多四批时，不为 32 张卡片同时请求详情；仅在真正曝光后按需补齐。
  for (const card of [...cached, ...batches.flat()]) card.restored = true;
  // 让引擎知道这批已经露过面，下一批不会重复
  engine.markShown([...used]);
  for (const el of qsa(".feed-card", track)) {
    paintCardState(el, store.get(el.dataset.key)?.status || "");
  }
  updateFeedHint();
  return true;
}

/* ============================ 视图路由 ============================ */

/** 让滑块对准当前选中的 tab（导航是居中的胶囊，滑块用绝对定位跟过去） */
function syncTabThumb() {
  const nav = document.querySelector(".tabs");
  const thumb = nav?.querySelector(".tabs__thumb");
  const active = nav?.querySelector('.tab[aria-selected="true"]');
  if (!thumb || !active) return;
  thumb.style.left = `${active.offsetLeft}px`;
  thumb.style.width = `${active.offsetWidth}px`;
}

/** 范围菜单开合；只有刷片页才可能显示 */
let feedMenuOpen = false;

function setFeedMenu(open) {
  feedMenuOpen = open;
  const menu = qs("#feedKind");
  const tab = document.querySelector('.tab[data-view="feed"]');
  const visible = open && app.view === "feed";
  if (menu) menu.hidden = !visible;
  if (tab) tab.setAttribute("aria-expanded", String(visible));
  if (visible) requestAnimationFrame(placeFeedMenu);
}

/** 让范围菜单挂在「刷片」按钮正下方 */
function placeFeedMenu() {
  const menu = qs("#feedKind");
  const btn = document.querySelector('.tab[data-view="feed"]');
  const inner = document.querySelector(".topbar__inner");
  if (!menu || !btn || !inner || menu.hidden) return;
  const base = inner.getBoundingClientRect();
  const rect = btn.getBoundingClientRect();
  menu.style.left = `${rect.left - base.left + rect.width / 2}px`;
  menu.style.top = `${rect.bottom - base.top + 8}px`;
}

let challengeModule;
function showChallenge() {
  const root = qs("#view-challenge");
  if (!challengeModule) {
    root.innerHTML = '<p class="status" role="status">正在载入历届片单…</p>';
    challengeModule = import("./oscars.js").then(({ mountChallenge }) => mountChallenge(root,store,toast));
  }
  challengeModule.then(render => {
    if (app.view === "challenge") render();
  }).catch(err => {
    console.error("闯关载入失败",err);
    challengeModule = null;
    root.innerHTML = '<button class="btn" type="button">片单载入失败，点击重试</button>';
    root.querySelector("button").onclick = showChallenge;
  });
}

function setView(name) {
  if (!["feed", "library", "search", "person", "taste", "challenge"].includes(name)) name = "feed";
  if (name === "person" && app.view !== "person") app.person.from = app.view;
  app.view = name;
  for (const el of qsa(".view")) el.hidden = el.id !== `view-${name}`;
  for (const tab of qsa(".tab")) tab.setAttribute("aria-selected", String(tab.dataset.view === name));
  syncTabThumb();

  const kindMenu = qs("#feedKind");
  if (kindMenu) setFeedMenu(name === "feed" && feedMenuOpen);

  if (name === "library") renderLibrary();
  if (name === "challenge") showChallenge();
  if (name === "taste") {
    ensureTaste();
  } else {
    clearTimeout(app.taste.rebuildTimer);
    app.taste.graph?.stop();
  }
  if (name === "search" && !app.search.items.length) runSearch({ reset: true });
  if (name === "feed") {
    // 其他页面（包括闯关）标记的作品可能仍在预加载的队列中。
    reconcileFeed();
    if (!app.feed.cards.length && !app.feed.loading) refreshFeed(true);
  }
  location.hash = `#/${name}`;
}

/* ============================ 刷片 ============================ */

let feedGen = 0;

async function refreshFeed(initial = false, { force = false, verified = null } = {}) {
  if (!book?.ready && !verified) return showFeedEmpty();
  if (app.feed.loading && !force) return;
  if (initial) app.feed.exhausted = false;
  if (app.feed.exhausted && !initial) return;

  app.feed.loading = true;
  const gen = ++feedGen; // 每次刷新递增，旧的返回结果直接丢弃
  const track = qs("#feedTrack");
  const sentinel = qs("#feedSentinel");

  if (!initial) {
    sentinel.innerHTML = '<span class="spinner" aria-hidden="true"></span><span>正在找下一批…</span>';
  }

  if (initial) {
    engine.reset();
    engine.policy.results.clear();
    qs("#feedEmpty").hidden=true;
    app.feed.pending = [];
    app.feed.cards = [];
    app.feed.done.clear();
    // 有缓存就先留着缓存卡片，别把它盖成一片空白
    if (!track.querySelector(".feed-card")) {
      track.innerHTML = `<div class="feed-loading">
        <span class="spinner"></span><span>正在按你的口味找片…</span>
      </div>`;
    }
    sentinel.innerHTML = "";
    // 换一批 = 用户主动换血，清空多批缓存
    clearFeedCache();
    // 回到顶部：否则内容替换后滚动位置会被 clamp 到最底部
    const scrollerEl = qs("#feedScroller");
    if (scrollerEl) scrollerEl.scrollTop = 0;
  }

  try {
    const batch = await engine.fill(8, { quick: true, verified });
    if (gen !== feedGen) return;
    if (!book?.ready) return showFeedEmpty();
    let cards = freshCards(batch);
    if (batch.length && !cards.length && gen === feedGen && !engine.busy) {
      cards = freshCards(await engine.fill(8, {quick:true}));
    }
    if (gen !== feedGen) return; // 期间又切了范围 / 点了换一批
    if (initial) {
      track.innerHTML = "";
      app.feed.cards = [];
    }

    if (!cards.length) {
      // 可能只是预取把引擎占住了，先重试，别急着宣布"没有更多"
      if (app.feed.cards.length && (app.feed.retries || 0) < 3) {
        app.feed.retries = (app.feed.retries || 0) + 1;
        setTimeout(() => refreshFeed(false), 500);
        return;
      }
      app.feed.exhausted = true;
      track.querySelector(".feed-loading")?.remove();
      if (!app.feed.cards.length) {
        showFeedEmpty(engine.lastError || "");
      } else {
        sentinel.hidden = false;
        sentinel.innerHTML = `<button class="feed-more" data-feed-retry type="button">没有更多了 · 换一批</button>`;
      }
      updateFeedHint();
      return;
    }
    app.feed.retries = 0;

    renderFeedBatch(cards, { reset: initial });
    sentinel.innerHTML = ""; // 空闲时不写"正在找下一批"，滑到底靠 observer 触发
    if (initial) {
      const scrollerEl = qs("#feedScroller");
      if (scrollerEl) scrollerEl.scrollTop = 0;
    }
    updateFeedHint();
  } catch (err) {
    if (gen !== feedGen) return;
    track.querySelector(".feed-loading")?.remove();
    if (initial) track.innerHTML = "";
    app.feed.exhausted = true;
    if (!app.feed.cards.length) showFeedEmpty(err.message || "找片失败");
    else {
      sentinel.hidden = false;
      sentinel.innerHTML = `<button class="feed-more" data-feed-retry type="button">加载失败 · 重试</button>`;
    }
    toast(err.message || "找片失败", "err");
  } finally {
    if (gen === feedGen) {
      app.feed.loading = false;
      if (!app.feed.exhausted && book?.ready) observeSentinel();
    }
  }
}

/** 把一批卡片画进 DOM（实时取到和预取取到都走这里） */
/** 滑得越快，预取越多：连续两批在 4 秒内被消费掉，就把队列加到 4 批 */
function prefetchTarget() {
  if (option("saveData", false)) return 0;
  try {
    const conn = navigator.connection || {};
    if (conn.saveData) return 0;
    const slow = /(^|-)2g$|slow-2g|3g/.test(String(conn.effectiveType || ""));
    if (slow) return 1;
  } catch {
    /* ignore */
  }
  const fast = app.feed.lastGap && app.feed.lastGap < 4000;
  return fast ? 4 : 2;
}

function renderFeedBatch(cards, { reset = false } = {}) {
  const track = qs("#feedTrack");
  if (!track || !cards?.length) return;
  track.querySelector(".feed-loading")?.remove();
  if (reset) {
    track.innerHTML = "";
    app.feed.cards = [];
  }
  track.insertAdjacentHTML(
    "beforeend",
    cards.map((card, i) => feedCardHtml(card, { genreName: app.genreName, first:!app.feed.cards.length && i===0 })).join(""),
  );
  app.feed.cards.push(...cards);
  watchCards(track);
  // 记录消费节奏：两批间隔太短说明滑得快，预取要多备一些
  const now = Date.now();
  app.feed.lastGap = app.feed.lastBatchAt ? now - app.feed.lastBatchAt : 0;
  app.feed.lastBatchAt = now;
  track.querySelector(".feed-card:not([hidden]) img")?.setAttribute("fetchpriority", "high");
  for (const el of qsa(".feed-card", track)) {
    paintCardState(el, store.get(el.dataset.key)?.status || "");
  }
  localizeReasons(track);
  cards.forEach((c) => remember(c.item));
  engine.markShown?.(cards.map((c) => c.item.key));
  pushFeedCache(cards);
  app.feed.exhausted = false;
  qs("#feedEmpty").hidden = true;
}

function updateFeedHint() {
  const hint = qs("#feedHint");
  const counts = store.counts(libraryEntries());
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
    if (!book?.ready) {
      msg.textContent="观影偏好尚未核实，已暂停推荐。可重试同步，或前往搜索和片库。";
    } else if (!detail && book.filters.some(r=>["exclude","excludeKnown","require"].includes(r.direction))) {
      msg.textContent="当前条件下暂无匹配，请在设置中调整观影偏好。"+engine.policy.summary();
    } else if (!tmdb.configured) {
      msg.textContent = "暂时无法连接影片库，请稍后重试。";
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

  // 必须先离开视野再重新进入才触发下一次，否则加载完立刻又命中，
  // 会出现"连着刷两批"
  let armed = app.feed.cards.length > 0 && app.feed.cards.length < 5;
  app.feed.observer = new IntersectionObserver(
    (entries) => {
      const hit = entries.some((e) => e.isIntersecting);
      if (!hit) {
        armed = true;
        return;
      }
      if (armed && app.view === "feed") {
        armed = false;
        consumeFeed();
      }
    },
    { root: scroller, rootMargin: "2600px" },
  );
  app.feed.observer.observe(sentinel);
}

/** 取下一批：优先用预取的，没有再走网络 */
async function consumeFeed() {
  if (app.feed.loading || !book?.ready) return;
  if (prefetching && !app.feed.pending.length) {
    const generation = feedGen, count = app.feed.cards.length;
    await prefetching;
    if (generation !== feedGen || count !== app.feed.cards.length || app.feed.loading || !book?.ready) return;
  }
  while (app.feed.pending.length) {
    const next = freshCards(app.feed.pending.shift());
    if (!next.length) continue;
    renderFeedBatch(engine.ranker ? engine.ranker.pending(next) : next);
    prefetchFeed();
    return;
  }
  refreshFeed(false);
}

/** 后台预取：队列目标量按网络和滑动速度自适应 */
let prefetching = null;

function prefetchFeed() {
  if (prefetching || !book?.ready || app.view!=="feed") return;
  if (app.feed.loading || app.feed.exhausted) return;
  const target = prefetchTarget();
  if (target === 0) return;
  if ((app.feed.pending?.length || 0) >= target) return;
  const generation = feedGen;
  prefetching = engine
    .fill(8, { quick: true, deferDetails:true })
    .then((cards) => {
      if (generation !== feedGen) return;
      cards = freshCards(cards);
      if (!cards.length) return;
      app.feed.pending = [...(app.feed.pending || []), cards];
      saveFeedCache(null, app.feed.pending);
    })
    .catch(() => {})
    .finally(() => {
      prefetching = null;
    });
}

/** 旧片库只用于回显，未展示的意图不折算成其他状态。 */
function paintCardState(el, status) {
  if (!el) return;
  const decision = book?.intent(el.dataset.key)?.direction ?? ({ wish: "want", skipped: "dislike" })[status];
  el.dataset.state = status || "";
  for (const btn of qsa(".rail-btn", el)) {
    if (btn.dataset.act === "watched") {
      const label = status === "watched" ? "取消看过" : "看过";
      btn.setAttribute("aria-label", label);
      qs("span", btn).textContent = label;
    }
    btn.setAttribute("aria-pressed", String(btn.dataset.act === "watched" ? status === "watched" : decision === btn.dataset.act));
  }
}

function markCard(el, action) {
  if (!el || !book) return;
  const key = el.dataset.key;
  const card = app.feed.cards.find((c) => c.item.key === key);
  if (!card) return;
  const watched = action === "watched";
  if (watched && store.get(key)?.status === "watched") {
    store.unmarkWatched(key);
    paintCardState(el, store.get(key)?.status);
    return;
  }
  const value = watched ? "watched" : feedDecision(book, card.item, action);
  if (value === undefined) return;
  const next = el.nextElementSibling;
  const features = card.features || (card.details ? featuresOf(card.details) : null);
  const item = { ...(card.details || card.item), key, features };
  if (watched) {
    const entry = store.markWatched(item);
    if (entry.features?.keywordState !== "complete") engine.completeEntry(entry);
  } else decide(item, value);
  // 不想看可能同时移除前面已标想看的卡片，按原来的下一张定位，避免跨片。
  if (!el.isConnected) {
    if (next?.isConnected) next.scrollIntoView({ behavior: "instant", block: "start" });
    return;
  }
  paintCardState(el, store.get(key)?.status || "");
  if (value) scrollNext(el);
}

/** 自己控时长的滚动：浏览器的 smooth 在整屏 snap 容器里会拖得很虚 */
function animateScroll(container, to, duration = 280) {
  if (!container) return;
  const from = container.scrollTop;
  const delta = to - from;
  if (Math.abs(delta) < 1) return;

  const prevSnap = container.style.scrollSnapType;
  container.style.scrollSnapType = "none";
  const start = performance.now();
  const ease = (t) => 1 - (1 - t) ** 3;

  const step = (now) => {
    const p = Math.min(1, (now - start) / duration);
    container.scrollTop = from + delta * ease(p);
    if (p < 1) {
      requestAnimationFrame(step);
    } else {
      container.scrollTop = to;
      container.style.scrollSnapType = prevSnap || "";
    }
  };
  requestAnimationFrame(step);
}

function scrollNext(el) {
  const box = qs("#feedScroller");
  const cards = qsa(".feed-card", qs("#feedTrack"));
  const index = cards.indexOf(el);
  const next = cards[index + 1];
  if (next && box) {
    const offset = next.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    animateScroll(box, offset, 280);
  } else if (app.view === "feed") {
    consumeFeed();
  }
}

/* ============================ 片库 ============================ */

const LIB_PAGE_SIZE = 48;

function pagerHtml(cur, total) {
  const btn = (label, page, { active = false, disabled = false } = {}) =>
    `<button class="pager__btn${active ? " is-active" : ""}" data-page="${page}" type="button"${disabled ? " disabled" : ""}>${label}</button>`;

  const span = 5;
  let start = Math.max(1, cur - Math.floor(span / 2));
  const end = Math.min(total, start + span - 1);
  start = Math.max(1, end - span + 1);

  const nums = [];
  for (let p = start; p <= end; p += 1) nums.push(btn(String(p), p, { active: p === cur }));

  return [
    btn("首页", 1, { disabled: cur === 1 }),
    btn("上一页", cur - 1, { disabled: cur === 1 }),
    ...nums,
    btn("下一页", cur + 1, { disabled: cur === total }),
    btn("末页", total, { disabled: cur === total }),
  ].join("");
}

function libraryEntries() {
  const entries = store.all();
  if (!book) return entries;
  // 进度优先显示，保留已有的单片意图，不重复占用想看片单。
  return book.library(entries.map(e => {
    if (e.status === "watched") return e;
    if (inProgress(e)) return {...e, status:"record"};
    if (e.status === "record" && book.intent(e.key)?.direction === "want") return {...e, status:"wish"};
    return e;
  }));
}

function visibleLibraryEntries(entries) {
  const { tab, type, genre, sort, q } = app.library;
  let list = entries;

  if (tab === "overview") list = list.filter(e=>e.status !== "skipped");
  else if (tab === "watched") list = list.filter((e) => e.status === "watched");
  else if (tab === "wish") list = list.filter((e) => e.status === "wish");
  else if (tab === "progress") list = list.filter(inProgress);
  else if (tab === "records") list = list.filter(e=>e.status==="record" && !inProgress(e));

  if (type === "anime") list = list.filter((e) => isAnimeEntry(e));
  else if (type === "movie") list = list.filter((e) => e.type === "movie");
  else if (type === "tv") list = list.filter((e) => e.type === "tv" && !isAnimeEntry(e));
  else if (type) list = list.filter((e) => e.type === type);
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

let timeline, loadingTimeline, focusFilm;
function showTimeline(host, entries) {
  if (timeline) {
    timeline.update(entries, focusFilm);
    focusFilm = null;
    return;
  }
  if (loadingTimeline) return;
  host.textContent = "正在整理观影时间线…";
  loadingTimeline = import("./timeline.js").then(({createTimeline}) => {
    timeline = createTimeline(host, viewingDay, path => img.poster(path, "w185"), openDetail);
    renderLibrary();
  }).catch(() => {
    app.library.layout = "grid";
    renderLibrary();
    toast("时间线加载失败，请重试");
  }).finally(() => { loadingTimeline = null; });
}

function renderLibrary() {
  const entries=distinctEntries(libraryEntries());
  qs('#libSeg [data-lib="records"]').hidden = !entries.some(e=>e.status==="record" && !inProgress(e)) && app.library.tab!=="records";
  const counts = store.counts(entries);
  qs("#libSummary").textContent = `观影足迹　看过 ${counts.watched} 部 · 想看 ${counts.wish} 部`;
  qs("#libStats").innerHTML = statsHtml(counts, app.genreName);

  const list = visibleLibraryEntries(entries);
  const grid = qs("#libGrid");
  const empty = qs("#libEmpty");
  qs("#libPager").hidden = true;
  const watched = app.library.tab === "watched";
  const useTimeline = watched && app.library.layout === "timeline";
  const host = qs("#watchTimeline");
  qs("#watchLayout").hidden = !watched;
  qs("#watchTotal").textContent = `看过 ${list.length} 部`;
  for (const button of qsa("#watchLayout [data-layout]")) {
    button.setAttribute("aria-pressed", String(button.dataset.layout === app.library.layout));
  }
  (qs("#libSort").closest(".xselect-wrap") || qs("#libSort")).hidden = useTimeline;
  grid.hidden = useTimeline;
  host.hidden = !useTimeline || !list.length;
  if (!host.hidden) {
    empty.hidden = true;
    grid.replaceChildren();
    showTimeline(host, list);
    return;
  }
  grid.classList.toggle("shelves", app.library.tab === "overview");
  if (list.length && app.library.tab === "overview") {
    empty.hidden = true;
    const rows = [
      ["progress","在看",list.filter(inProgress)],
      ["wish","想看",list.filter(e => e.status === "wish")],
      ["watched","看过",list.filter(e => e.status === "watched" && !inProgress(e))],
      ["records","其他记录",list.filter(e => e.status === "record" && !inProgress(e))]
    ];
    grid.replaceChildren();
    for (const [tab,title,entries] of rows) {
      if (!entries.length) continue;
      const section = document.createElement("section");
      section.innerHTML = '<h2>'+title+'<button type="button">查看全部 ›</button></h2><div class="shelf"></div>';
      section.querySelector("button").onclick = () => qs('#libSeg [data-lib="'+tab+'"]').click();
      section.querySelector(".shelf").innerHTML = entries.slice(0,10).map(entry =>
        gridCardHtml(remember(toItem(entry)),{entry,genreName:app.genreName,library:true})).join("");
      grid.append(section);
    }
    return;
  }

  if (!list.length) {
    grid.innerHTML = "";
    empty.hidden = false;
    return;
  }
  empty.hidden = true;

  // 筛选条件一变就回到第一页（用签名比较，省得每个 handler 都写一遍）
  const sig = [app.library.tab, app.library.type, app.library.genre, app.library.sort, app.library.q].join("|");
  if (sig !== app.library.sig) {
    app.library.sig = sig;
    app.library.page = 1;
  }

  const totalPages = Math.max(1, Math.ceil(list.length / LIB_PAGE_SIZE));
  const page = Math.min(Math.max(1, app.library.page || 1), totalPages);
  app.library.page = page;
  const slice = list.slice((page - 1) * LIB_PAGE_SIZE, page * LIB_PAGE_SIZE);

  grid.innerHTML = slice
    .map((entry) => {
      const item = remember(toItem(entry));
      return gridCardHtml(item, { entry, genreName: app.genreName, library:true });
    })
    .join("");

  const pager = qs("#libPager");
  if (pager) {
    pager.hidden = totalPages <= 1;
    pager.innerHTML = pager.hidden ? "" : pagerHtml(page, totalPages);
  }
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
    mediaLabel: kindLabel(entry),
  };
}

/* ============================ 搜索 ============================ */

function currentGenreIds() {
  return app.search.genre ? [Number(app.search.genre)] : [];
}

/* 电影和剧集的分类 id 是两套：电影「动作」=28，剧集「动作冒险」=10759。
 * 拿 28 去查 /discover/tv 必然一条都没有，所以要按类型过滤。 */
function genreIdSet(type) {
  const list = type === "tv" ? app.genres.tv : app.genres.movie;
  return new Set(list.map((g) => g.id));
}

/** 切换类型后，丢掉这个类型里不存在的分类选择 */
function pruneGenres() {
  const id = Number(app.search.genre);
  if (!id) return false;
  const valid = new Set();
  if (app.search.type !== "tv") genreIdSet("movie").forEach((x) => valid.add(x));
  if (app.search.type !== "movie") genreIdSet("tv").forEach((x) => valid.add(x));
  if (valid.has(id)) return false;
  app.search.genre = "";
  return true;
}

/** 未启用：文本合并策略在动画范围内命中太少，暂时保留代码备选 */
async function buildTagPool(s) {
  const tagIds = [...s.tags];
  const isAnime = s.type === "anime";
  const types = s.type === "multi" ? ["movie", "tv"] : isAnime ? ["tv"] : [s.type];

  const keywordIds = await resolveTagKeywords(tagIds, (path, params) => tmdb.get(path, params));
  const pool = [];

  // 1) 关键词路线（精确，但 TMDB 覆盖有限），多翻一页
  if (keywordIds.length) {
    const kw = await tmdb
      .discoverBatch(
        types.flatMap((type) =>
          [1, 2].map((page) => ({
            type,
            genreIds: isAnime ? [16] : [],
            keyword: keywordIds.join("|"),
            sort: "vote_average.desc",
            page,
          })),
        ),
      )
      .catch(() => []);
    pool.push(...kw);
  }

  // 2) 文本路线：用标签的词搜片名，补上没打关键词的老番
  const terms = [];
  for (const id of tagIds) {
    const tag = TAGS.find((x) => x.id === id);
    for (const term of tag?.search || []) terms.push({ term, tag });
  }
  for (const { term } of terms.slice(0, 6)) {
    const found = await tmdb.search(term, { type: "multi", page: 1 }).catch(() => ({ items: [] }));
    for (const item of found.items || []) {
      if (isAnime && !isAnimeEntry(item)) continue;
      if (s.type === "movie" && item.type !== "movie") continue;
      if (s.type === "tv" && (item.type !== "tv" || isAnimeEntry(item))) continue;
      pool.push(item);
    }
  }

  // 3) 去重 + 按票数排序
  const seen = new Set();
  const merged = [];
  for (const item of pool) {
    if (!item?.key || seen.has(item.key)) continue;
    seen.add(item.key);
    merged.push(item);
  }
  merged.sort((a, b) => (b.votes || 0) - (a.votes || 0));
  return merged;
}

let searchSequence = 0;
async function runSearch({ reset = false, more = false, page = 0 } = {}) {
  const request = ++searchSequence;
  if (reset) {
    renderSearchFilters();
    qs("#searchPager").hidden = true;
    app.search.page = 1;
    app.search.items = [];
    app.search.animePages = new Map();
    const grid = qs("#searchGrid");
    if (grid) grid.innerHTML = skeletonCards(10);
  }
  if (more) app.search.page += 1;
  if (page > 0) {
    app.search.page = page;
    const grid = qs("#searchGrid");
    if (grid) grid.innerHTML = skeletonCards(10);
    qs("#searchGrid")?.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  const status = qs("#searchStatus");
  const grid = qs("#searchGrid");
  if (status) {
    status.classList.remove("status--err");
    status.textContent = "正在检索…";
  }

  const s = app.search;
  try {
    s.moreAnime=false;
    const text=s.q.trim();
    if (s.type==="anime" && (text||s.tags.size||s.year||s.sort==="primary_release_date.desc")) {
      const tag=text?"":[...s.tags][0]||"";
      const sort=s.sort==="vote_average.desc"?"score":s.sort==="primary_release_date.desc"?"year":"popularity";
      const options=text?{search:text}:{sort,year:s.year,country:s.country};
      if(status)status.textContent="正在检索动漫…";
      // 中文片名由 TMDB 补充；按主题浏览时只需一次 AniList 请求和一批映射。
      const [ani,zh]=await Promise.allSettled([
        queryTag(tag,s.page,options),
        text?tmdb.search(text,{type:"tv",page:s.page}):null,
      ]);
      if(request!==searchSequence)return;
      const local=(zh.value?.items||[]).filter(isAnimeEntry);
      if(ani.status==="rejected" && (tag || (text&&!local.length)))throw ani.reason;
      if(ani.status==="fulfilled" || text) {
        const data=ani.value||{items:[],totalPages:1};
        const known=store.all().filter(e=>!e.key.startsWith("anilist:") && e.features?.genres?.includes(16)).map(toItem);
        const enriched=await enrichWithTmdb(data.items,api.tmdbBatch,[...local,...known]);
        if(request!==searchSequence)return;
        // 已按 AniList 身份收藏的作品继续使用原条目，避免生成第二条进度记录。
        const aliases=new Map();
        for(const n of enriched) if(n.anilistKey&&store.has(n.anilistKey)&&!store.has(n.key))
          aliases.set(n.key,data.items.find(a=>a.key===n.anilistKey));
        const pages=(s.animePages??=new Map());
        const previous=new Set();
        for(const [page,keys] of pages)if(page<s.page)for(const key of keys)previous.add(key);
        s.items=uniqueAnime([...local,...enriched].map(n=>aliases.get(n.key)||n)).filter(n=>!previous.has(n.key));
        pages.set(s.page,s.items.map(n=>n.key));
        s.totalPages=Math.max(data.totalPages,zh.value?.totalPages||1);
        s.moreAnime=!!data.more;
        if(!s.items.length&&zh.status==="rejected")throw zh.reason;
        if(status)status.textContent=!s.items.length?"没有匹配的动漫，试试其他年份或主题":
          ani.status==="rejected"?"AniList 暂时不可用，已显示 TMDB 结果":"";
        renderSearchGrid();
        renderPager();
        return;
      }
      // AniList 不可用时，无主题的年份浏览仍可走原来的 TMDB 路径。
    }
    let res;
    if (s.q.trim()) {
      // 搜关键词时不吃类型/地区/语言/年份的筛选：搜的是"片名"，不是"筛片单"
      const type = s.type;
      res = await tmdb.search(s.q.trim(), { type: type === "anime" ? "tv" : type, page: s.page });
      if (type === "anime" || type === "tv") res.items = res.items.filter(item => galaxyOf(item) === type);
    } else {
      if (pruneGenres()) renderSearchFilters();
      const isAnime = s.type === "anime";
      const selected = currentGenreIds();
      const types = s.type === "multi" ? ["movie", "tv"] : isAnime ? ["tv"] : [s.type];
      // 细分标签 → TMDB 关键词 id（首次会查一次并缓存）
      let keywordIds = [];
      if (s.tags?.size) {
        keywordIds = await resolveTagKeywords([...s.tags], (path, params) => tmdb.get(path, params));
      }
      if (request !== searchSequence) return;
      const extraKw = s.keywordId ? String(s.keywordId) : "";
      const mergedKeywords = [...keywordIds.map(String), extraKw].filter(Boolean);
      const keywordParam = mergedKeywords.join("|");

      const failures = [];
      const results = await Promise.all(
        types.map((t) => {
          // 该类型里没有选中的分类就整条跳过，避免拿错 id 查出一片空白
          const ids = isAnime ? [16] : selected.filter((id) => genreIdSet(t).has(id));
          if (!isAnime && selected.length && !ids.length) return { items: [], totalPages: 0 };
          return tmdb
            .discover({
              type: t,
              genreIds: ids,
              yearFrom: s.year,
              yearTo: s.year,
              sort: s.sort,
              page: s.page,
              country: s.country,
              lang: isAnime ? "ja" : s.lang,
              keyword: keywordParam,
              networks: s.networkId || "",
            })
            .catch((err) => {
              failures.push(err);
              return { items: [], totalPages: 0 };
            });
        }),
      );
      // 全都失败才是真错误，别伪装成「没有找到」
      if (failures.length && failures.length === results.length) throw failures[0];
      const items = results.flatMap(r => r.items);
      if (results.length > 1) {
        const rank = s.sort === "vote_average.desc" ? "vote" : s.sort === "primary_release_date.desc" ? "year" : "popularity";
        items.sort((a,b) => (b[rank] || 0) - (a[rank] || 0));
      }
      res = {
        items,
        totalPages: Math.max(...results.map((r) => r.totalPages || 0), 1),
      };
    }

    if (request !== searchSequence) return;
    s.items = res.items;
    s.totalPages = res.totalPages || 1;
    if (status) {
      status.textContent = s.items.length
        ? (s.q ? "「" + s.q + "」的搜索结果" : "")
        : s.page < s.totalPages ? "本页没有匹配作品，可以试试下一页。" : "没有找到，换个片名或放宽筛选试试。";
    }

    renderSearchGrid();

    renderPager();
  } catch (err) {
    if (request !== searchSequence) return;
    if (status) {
      status.classList.add("status--err");
      status.textContent = err.message || "检索失败";
    }
    if (reset) grid.innerHTML = "";
  }
}

/** 渲染搜索分页条：首页 / 上一页 / 页码 / 下一页 / 尾页 */
function renderPager() {
  const box = qs("#searchPager");
  if (!box) return;

  const s = app.search;
  const total = Math.min(500, Math.max(1, s.totalPages || 1));
  const cur = Math.min(total, Math.max(1, s.page || 1));

  if (total <= 1) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }
  box.hidden = false;

  const btn = (label, page, { active = false, disabled = false } = {}) =>
    `<button class="pager__btn${active ? " is-active" : ""}" data-page="${page}" type="button"${disabled ? " disabled" : ""}>${label}</button>`;

  // 当前页附近显示 5 个页码，两端尽量贴边
  const span = 5;
  let start = Math.max(1, cur - Math.floor(span / 2));
  const end = Math.min(total, start + span - 1);
  start = Math.max(1, end - span + 1);

  const nums = [];
  for (let p = start; p <= end; p += 1) {
    nums.push(btn(String(p), p, { active: p === cur }));
  }

  box.innerHTML = [
    btn("首页", 1, { disabled: cur === 1 }),
    btn("上一页", cur - 1, { disabled: cur === 1 }),
    ...nums,
    btn("下一页", cur + 1, { disabled: cur === total }),
    s.moreAnime ? "" : btn("尾页", total, { disabled: cur === total }),
  ].join("");
}
/** 只重画结果网格（标记状态变化时用，避免重新发请求） */
function renderSearchGrid() {
  const grid = qs("#searchGrid");
  if (!grid) return;
  app.search.items.forEach(remember);
  grid.innerHTML = app.search.items
    .map((item) => gridCardHtml(item, { entry: gridEntry(item.key), genreName: app.genreName }))
    .join("");
}

/* ============================ 详情 ============================ */

/** 找到某个条目在页面上的海报图，用于共享元素转场 */
function posterFor(key) {
  const k = String(key).replace(/"/g, '\\"');
  return (
    document.querySelector(`.card[data-key="${k}"] .card__poster img`) ||
    document.querySelector(`.feed-card[data-key="${k}"] .feed-card__poster:not([hidden]) img`)
  );
}

async function openDetail(key) {
  // 未确认的外部编号绝不能直接作为 TMDB 编号查询。
  if (String(key).startsWith("anilist:")) {
    const saved=store.get(key);
    const item=app.search.items.find(x=>x.key===key)||app.index.get(key)||(saved&&toItem(saved));
    if(!item)return;
    if(!saved) {
      openModal('<div class="settings" data-matching><p class="status">正在核对动漫信息…</p></div>');
      const marker=qs("[data-matching]");
      const hit=await resolveToTmdb(item,q=>tmdb.search(q,{type:item.type}));
      if(!marker?.isConnected||!isModalOpen())return;
      if(hit) {
        app.search.items=uniqueAnime(app.search.items.map(x=>x.key===key?hit:x));
        if(app.view==="search")renderSearchGrid();
        closeModal();
        return openDetail(hit.key);
      }
    }
    const details={...item,genreIds:[16],votes:0,tagline:"AniList · 尚未确认对应的 TMDB 条目"};
    openModal(detailHtml(details,saved));
    wireDetail(details);
    return;
  }

  const [type, idRaw] = String(key).split(":");
  const id = Number(idRaw);
  if (!type || !id) return;

  // 先取数据再开弹窗：这样海报可以从卡片位置飞到弹窗里
  const source = posterFor(key);
  const sourceBox = source?.closest(".card__poster, .feed-card__poster");
  sourceBox?.classList.add("is-loading");

  let details;
  try {
    details = await engine.detailsOf(type, id);
  } catch (err) {
    sourceBox?.classList.remove("is-loading");
    toast(err.message || "加载详情失败", "err");
    return;
  }
  sourceBox?.classList.remove("is-loading");

  const entry = store.get(key);
  // 旧条目在正常打开详情时复用已取回的数据。仅投影到内存，下一次用户编辑时再保存。
  if (entry) store.attachFeatures(key, featuresOf(details), entry);
  if (!entry && app.view === "feed" && engine.detailInterest) {
    engine.detailInterest.delete(key);
    engine.detailInterest.set(key, {type, key, features:featuresOf(details)});
    if (engine.detailInterest.size > 12) engine.detailInterest.delete(engine.detailInterest.keys().next().value);
  }
  const render = () => {
    // 新旧两份 DOM 里只能各有一个同名元素，否则浏览器会直接放弃转场
    if (source) source.style.viewTransitionName = "";
    openModal(detailHtml(details, entry, { genreName: app.genreName }));
    wireDetail(details);
    const target = document.querySelector(".modal__box .detail__poster img");
    if (target) target.style.viewTransitionName = "poster-morph";

    // 简介没有中文版时，拉英文原文再机翻，失败就保持原样
    const box = qs(".modal__box");
    if (box && !/[\u3400-\u9fff]/.test(details.overview || "")) {
      localizeOverview(box, async () => {
        const en = await tmdb.get(`/${type}/${id}`, { language: "en-US" });
        return en?.overview || "";
      });
    }
  };

  if (document.startViewTransition && source && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    source.style.viewTransitionName = "poster-morph";
    const transition = document.startViewTransition(render);
    transition.finished.finally(() => {
      source.style.viewTransitionName = "";
      const target = document.querySelector(".modal__box .detail__poster img");
      if (target) target.style.viewTransitionName = "";
    });
  } else {
    render();
  }
}

function wireDetail(details) {
  // 详情节点随影片替换，外层弹窗会复用。
  const box = qs(".modal__box .detail");
  if (!box) return;

  /** 详情 → 可入库的 item（带上推荐特征） */
  const detailItem = () => ({
    ...details,
    key: details.key,
    features: featuresOf(details),
  });

  const refreshEntry = () => {
    const entry = store.get(details.key);
    const status = entry?.status || "";
    const decision=book?.intent(details.key)?.direction;
    qs(".viewing-day",box).hidden = status !== "watched";
    if (status === "watched") {
      const date = qs("[data-viewed-on]",box);
      date.max = localDay();
      date.value = viewingDay(entry);
      qs("[data-added-on]",box).textContent = entry.viewedOn ? "" : "默认用入库日";
      qs("[data-reset-day]",box).hidden = !entry.viewedOn;
    }
    for (const btn of qsa("[data-status]", box)) {
      if (btn.dataset.status === "clear") {
        btn.hidden = (!status || status==="record" || status==="watched") && !decision;
        btn.textContent=decision?"清除意图":"清除标记";
        continue;
      }
      if (btn.dataset.status==="watched") btn.textContent=status==="watched"?"取消看过":"看过";
      const active = decision && btn.dataset.status!=="watched"
        ? decision===({wish:"want",skipped:"dislike"})[btn.dataset.status] : btn.dataset.status===status;
      btn.dataset.on = active ? "1" : "0";
      btn.setAttribute("aria-pressed", String(active));
    }
    const state = watchState(entry);
    const favorite = qs("[data-favorite]", box);
    favorite.dataset.on = entry?.favorite ? "1" : "0";
    favorite.setAttribute("aria-pressed", String(!!entry?.favorite));
    favorite.textContent = entry?.favorite ? "已收藏" : "收藏";
    qs("[data-watch-label]",box).textContent = ({watching:"在看",paused:"已暂停",completed:"已完成"})[state] || "进度";
    qs("[data-watch]",box).textContent = state==="watching" ? "暂停观看" : state==="paused" ? "恢复观看" : "开始观看";
    qs("[data-complete]",box).hidden = !inProgress(entry);
    qs("[data-position]",box).hidden = !inProgress(entry);
    const rating = qs("[data-rating]", box);
    const num = qs("[data-rating-num]", box);
    if (rating) rating.value = entry?.rating || 0;
    if (num) num.textContent = entry?.rating > 0 ? `${entry.rating} 分` : "未评";
  };

  refreshEntry();
  const changeDay = value => {
    if (app.view === "library" && !qs("#watchTimeline").hidden) focusFilm = details.key;
    if (!store.setViewingDay(details.key, value)) toast("请选择不晚于今天的有效日期");
    focusFilm = null;
    refreshEntry();
  };
  qs("[data-viewed-on]",box).onchange = e => changeDay(e.target.value || null);
  qs("[data-reset-day]",box).onclick = () => changeDay(null);
  box.addEventListener("click", (event) => {
    const statusBtn = event.target.closest("[data-status]");
    if (statusBtn) {
      const status = statusBtn.dataset.status;
      const entry = store.get(details.key);
      if (status === "clear") {
        if (book?.intent(details.key)) {
          decide(detailItem(),null);
          refreshEntry();
          return;
        }
        if (entry) store.clearMark(details.key);
        refreshEntry();
        toast("已清除标记");
        return;
      }
      if (status==="wish" || status==="skipped") decide(detailItem(),status==="wish"?"want":"dislike");
      else if (status==="watched" && entry?.status==="watched") store.unmarkWatched(details.key);
      else if (status==="watched" && inProgress(entry)) return saveProgress("completed");
      else if (status==="watched") store.markWatched(detailItem());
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
      store.saveLog(detailItem(), { rating: Number(rating.value) });
      refreshEntry();
      toast("评分已保存", "ok");
    });
  }

  const note = qs("[data-note]", box);
  if (note) {
    const owner = store.ns;
    const saveNote = () => {
      if (store.ns === owner && note.value !== (store.get(details.key)?.note || ""))
        store.saveLog(detailItem(), {note:note.value});
    };
    const later = debounce(saveNote, 600);
    note.addEventListener("input", later);
    note.addEventListener("change", () => { later.cancel(); saveNote(); });
  }

  qs("[data-favorite]",box).onclick = () => {
    store.saveLog(detailItem(), {favorite:!store.get(details.key)?.favorite});
    refreshEntry();
  };
  const saveProgress = state => {
    const fields = qsa("[data-position] input",box);
    if (!fields.every(field=>field.reportValidity())) return;
    const position = details.type==="tv"
      ? {season:Number(fields[0].value)||1,episode:Number(fields[1].value)||0}
      : {minutes:Number(fields[0].value)||0};
    store.setProgress(detailItem(),state,position);
    refreshEntry();
    toast(({watching:"已保存到「在看」",paused:"已暂停，进度已保留",completed:"已标记为看过"})[state],"ok");
  };
  const current = () => watchState(store.get(details.key));
  qs("[data-watch]",box).onclick = () => saveProgress(current()==="watching" ? "paused" : "watching");
  qs("[data-complete]",box).onclick = () => saveProgress("completed");
  qs("[data-save-position]",box).onclick = () => saveProgress(current()==="paused" ? "paused" : "watching");
}

/* ============================ 口味星系 ============================ */

/** 首次进入才创建画布；之后只更新数据 */
/* ============================ 口味标签 ============================ */
/** 某个标签下、你库里评分最高的几部片（只在该标签所在星系里找） */
function tasteFilmsFor(id, limit = 4) {
  const pipe = id.indexOf("|");
  const cluster = pipe >= 0 ? id.slice(0, pipe) : "";
  const raw = pipe >= 0 ? id.slice(pipe + 1) : id;
  const sep = raw.indexOf(":");
  const kind = raw.slice(0, sep);
  const label = raw.slice(sep + 1);
  const gid =
    kind === "genre" ? Object.keys(app.genreName).find((k) => app.genreName[k] === label) : null;

  const list = store.tastingEntries().filter((entry) => {
    const f = entry.features;
    if (!f) return false;

    // 同一部片只属于一个星系，跨星系的片不该出现在这个标签下
    if (cluster && galaxyOf(entry) !== cluster) return false;

    if (kind === "tag") return (f.keywordNames || []).map((k) => String(k).toLowerCase()).includes(label);
    if (kind === "brand") return (f.brands || []).includes(label);
    if (kind === "country") return (f.countries || []).includes(label);
    if (kind === "decade") return f.decade === label;
    if (kind === "genre") return gid ? (f.genres || []).map(String).includes(String(gid)) : false;
    return false;
  });

  return list
    .sort((a, b) => (b.rating || 0) - (a.rating || 0) || (b.updatedAt || 0) - (a.updatedAt || 0))
    .slice(0, limit);
}

/** 星系解锁状态：已解锁显示部数，未解锁显示进度 */

function paintTasteLegend() {
  const box = qs("#tasteLegend");
  if (!box) return;
  const graph = app.taste.graph;
  if (!graph) return;
  const open = (graph.galaxies || []).map((g) => `${g.label} ${g.count}`);
  const locked = (graph.locked || []).map((g) => `${g.label} ${g.have}/${g.need}`);
  box.replaceChildren();
  const names = {genre:"类型",country:"地区",decade:"年代",brand:"系列",tag:"番剧标签"};
  for (const [kind,name] of Object.entries(names)) {
    if (!graph.nodes.some(n=>n.kind===kind)) continue;
    const dot = document.createElement("span");
    dot.style.color = "rgb("+graph.colors[kind]+")";
    dot.textContent = "●";
    box.append(dot, " "+name+"　");
  }
  if (locked.length) box.append(document.createElement("br"),locked.join(" · "));
  const empty = qs("#tasteEmpty");
  empty.hidden = graph.nodes.length > 0;
  if (!empty.hidden) {
    const closest = [...graph.locked].sort((a, b) => b.have - a.have)[0];
    const bar = qs("#tasteProgress");
    bar.hidden = !!open.length || !closest;
    if (!bar.hidden) {
      bar.max = closest.need;
      bar.value = closest.have;
    }
    qs("#tasteGoal").textContent = bar.hidden ? "暂时没有可展示的标签"
      : !closest.have && graph.filter === "all" ? `同一类别集齐 ${closest.need} 部，点亮影谱`
      : `再加 ${closest.need - closest.have} 部，点亮${closest.label}星系`;
  }
}

/** 右侧详情面板 */
function renderTastePanel(id) {
  const panel = qs("#tastePanel");
  const body = qs("#tastePanelBody");
  if (!panel || !body) return;

  const graph = app.taste.graph;
  if (!id || !graph) {
    panel.classList.remove("on");
    setTimeout(() => {
      if (!panel.classList.contains("on")) panel.hidden = true;
    }, 240);
    return;
  }

  const node = graph.nodes.find((n) => n.id === id);
  if (!node) return;

  const total = graph.nodes.reduce((s, n) => s + n.weight, 0) || 1;
  const pct = Math.round((node.weight / total) * 100);
  const kindLabel =
    { genre: "类型", country: "国家 / 地区", decade: "年代", tag: "番剧标签" }[node.kind] || "标签";
  const related = graph.neighborsOf ? graph.neighborsOf(id, 6) : [];
  const films = tasteFilmsFor(id, 4);

  body.innerHTML = `
    <div class="tp-kicker">${kindLabel}</div>
    <div class="tp-title">${escapeHtmlText(node.label)}</div>
    <div class="tp-meta">${node.count} 部 · 权重占比 ${pct}%</div>
    ${
      related.length
        ? `<div class="tp-sec">常一起出现</div><div class="tp-chips">${related
            .map(
              (r) =>
                `<button class="tp-chip" data-taste-id="${escapeHtmlText(r.id)}" type="button">${escapeHtmlText(r.label)}</button>`,
            )
            .join("")}</div>`
        : ""
    }
    ${
      films.length
        ? `<div class="tp-sec">你库里的这类片</div><div class="tp-films">${films
            .map(
              (e) =>
                `<div class="tp-film" data-open="${escapeHtmlText(e.key)}" role="button" tabindex="0">${
                  e.poster ? `<img src="${escapeHtmlText(img.poster(e.poster, "w185"))}" alt="" loading="lazy" />` : ""
                }<span>${escapeHtmlText(e.title || e.name || e.key || "")}</span></div>`,
            )
            .join("")}</div>`
        : ""
    }
  `;

  panel.hidden = false;
  requestAnimationFrame(() => panel.classList.add("on"));
}

async function ensureTaste() {
  const canvas = qs("#tasteCanvas");
  if (!canvas) return;

  if (!app.taste.graph) {
    // 影谱的建图和渲染有 28KB，第一次进这个页面才加载
    const { TasteGraph } = await import("./taste-graph.js");
    if (app.taste.graph || app.view !== "taste") return;
    app.taste.genreName = { ...app.genreName };
    app.taste.graph = new TasteGraph(canvas, {
      store,
      genreName: app.taste.genreName,
    });
    app.taste.graph.onSelect = (id) => {
      paintTasteHint();
    };
    app.taste.graph.filter = qs('#tasteFilter [aria-pressed="true"]').dataset.tasteKind;
  } else {
    app.taste.genreName = { ...app.genreName };
    app.taste.graph.genreName = app.taste.genreName;
  }
  app.taste.graph.autoRotate = option("rotate", true);
  app.taste.graph.resize();
  app.taste.graph.rebuild();
  paintTasteHint();
  backfillCountries();
}

// 只补旧版缺失的字段，已查询过的空系列和空地区无需反复获取。
async function backfillCountries() {
  const state=app.taste;
  if(state.backfilling||app.view!=="taste")return;
  const missing=store.tastingEntries().filter(e=>
    !state.attempted.has(e.key)&&!e.key.startsWith("anilist:")&&
    (!Array.isArray(e.features?.countries)||!Array.isArray(e.features?.brands))
  ).slice(0,40);
  if(!missing.length)return;
  const ns=store.ns;
  state.backfilling=true;
  try {
    const details=await engine.details.load(missing);
    if(ns!==store.ns)return;
    let changed=false;
    details.forEach((d,i)=>{
      const entry=store.get(missing[i].key);
      if(!d||!entry||d.key!==entry.key)return;
      state.attempted.add(entry.key);
      store.attachFeatures(entry.key, featuresOf(d), missing[i]);
      changed=true;
    });
    // 一批只持久化、通知、同步一次，重建统一交由 bindStore 调度。
    if(changed)store.save();
  } catch {
    // 暂时离线时保留已有资料
  } finally {
    state.backfilling=false;
    state.backfillRounds=(state.backfillRounds||0)+1;
    if(missing.length===40&&state.backfillRounds<6&&app.view==="taste")
      setTimeout(backfillCountries,1200);
  }
}

function paintTasteHint() {
  const hint = qs("#tasteDetail");
  const graph = app.taste.graph;
  if (!graph || app.view !== "taste") return;
  paintTasteLegend();
  if (graph.nodes.length) graph.start();
  else graph.stop();
  if (!graph.nodes.some(n => n.id === graph.selected)) graph.selected = null;
  renderTastePanel(graph.selected);
  hint.textContent = graph.nodes.length && !graph.selected ? "拖动旋转 · 点击标签查看作品" : "";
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
      .map((item) => gridCardHtml(item, { entry: gridEntry(item.key), genreName: app.genreName }))
      .join("");
    if (!credits.length) grid.innerHTML = `<p class="status">没有找到作品。</p>`;
  } catch (err) {
    head.innerHTML = "";
    grid.innerHTML = `<p class="status status--err">${err.message}</p>`;
  }
}

/* ============================ 设置 ============================ */

function settingsHtml() {
  const counts = store.counts(libraryEntries());
  const loggedIn = Boolean(api.getToken()) && Boolean(api.getUser());
  return `
<div class="settings prefs">
  <div class="pref-line"><h2>设置</h2><button class="btn btn--small" id="prefInfo">关于影迹</button></div>
  <section>
    <div class="pref-line"><strong>${loggedIn ? escapeHtmlText(api.getUser()) : "未登录"}</strong>
      <button class="btn btn--small" id="btnLogout" type="button">退出登录</button></div>
    <div class="hint">${roleLine()}</div>
    ${api.getRole() === "admin" ? '<button class="btn btn--small" id="btnUserList" type="button">注册用户</button>' : ""}
  </section>
  <section>
    <div class="pref-line"><div><strong>推荐口味</strong><div class="hint">${preferenceNames(api.getUser()) || "根据看片记录推荐"}</div></div>
    <button id="changeTaste" class="btn btn--small" type="button">重选类别</button></div>
    <div class="pref-line"><span>观影偏好<small>本次筛选、内容排除与单片意图</small></span>
    <button id="managePrefs" class="btn btn--small" type="button">管理</button></div>
    <label class="pref-line"><span>省流量模式<small>关闭下一批推荐的后台预取</small></span><input type="checkbox" role="switch" data-option="saveData" ${option("saveData",false) ? "checked" : ""}></label>
    <label class="pref-line"><span>影谱自动旋转<small>关闭后仍可拖动星系</small></span><input type="checkbox" role="switch" data-option="rotate" ${option("rotate",true) ? "checked" : ""}></label>
  </section>
  <section>
  <div class="pref-line"><strong>云端同步</strong><span class="hint" id="prefSync" role="status">${syncLabel(qs("#syncDot")?.dataset.s)}</span></div>
  <div class="row">
    <button class="btn btn--small" id="btnSyncNow" type="button">从云端合并</button>
    <button class="btn btn--small" id="btnSyncPush" type="button">上传本机片库</button>
  </div>
  </section>
  <section>
  <strong>我的片库</strong>
  <p class="hint">当前：看过 ${counts.watched} · 想看 ${counts.wish} · 跳过 ${counts.skipped}</p>
  <div class="row">
    <button class="btn btn--small" id="btnExport" type="button">导出 JSON</button>
    <button class="btn btn--small" id="btnImport" type="button">导入 JSON</button>
  </div>
  <details><summary>清理记录</summary><div class="row">
    <button class="btn btn--small" id="btnClearSkipped" type="button">清空跳过记录</button>
    <button class="btn btn--small btn--danger" id="btnClearAll" type="button">清空片库</button>
  </div></details></section>
  <input id="importFile" type="file" accept="application/json,.json" hidden />

  <p class="hint" style="margin-top:18px;text-align:center">
    影迹 v${window.__CINELOG_VERSION__ || "dev"} · 数据来自 TMDB / AniList<br />
    仅供个人使用，不提供任何片源；影片版权归各权利人所有
  </p>
</div>`;
}

/** 设置页里的一行：角色 + 配额 */
/** 管理员：谁注册了、各自收了多少 */
async function openUserList() {
  openModal(`<div class="settings"><h2>注册用户</h2><p class="status">正在读取…</p></div>`);
  let users = [];
  try {
    users = await api.listUsers();
  } catch (err) {
    openModal(`<div class="settings"><h2>注册用户</h2><p class="status status--err">${escapeHtmlText(err.message)}</p></div>`);
    return;
  }
  const rows = users
    .map(
      (u) =>
        `<tr><td>${escapeHtmlText(u.user)}</td><td>${u.role === "admin" ? "管理员" : u.role === "member" ? "正式" : "普通"}</td><td>${u.count}</td><td>${u.created ? new Date(u.created).toLocaleDateString("zh-CN") : "-"}</td></tr>`,
    )
    .join("");
  openModal(`
<div class="settings">
  <h2>注册用户（${users.length}）</h2>
  <div style="max-height:52vh;overflow:auto">
    <table style="width:100%;border-collapse:collapse;font-size:14px">
      <thead><tr style="text-align:left;color:#8b95a8"><th>用户名</th><th>角色</th><th>收藏</th><th>注册</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
  <div class="row" style="margin-top:16px">
    <button class="btn btn--primary" data-close type="button">关闭</button>
  </div>
</div>`);
}
/** 顶栏的账号级别徽章 */
function updateRoleBadge() {
  const el = qs("#roleBadge");
  if (!el) return;
  if (!api.getUser()) {
    el.hidden = true;
    return;
  }
  const role = api.getRole();
  const q = api.getQuota() || {};
  const used = q.count || 0;
  const limit = q.limit || 200;

  el.hidden = false;
  el.classList.toggle("is-admin", role === "admin");
  el.classList.toggle("is-member", role === "member");
  const text = el.querySelector(".role-badge__text");
  if (text) {
    text.textContent =
      role === "admin" ? "管理员" : role === "member" ? "正式用户" : `普通用户 ${used}/${limit}`;
  }
  el.title =
    role === "admin"
      ? "管理员：可看谁注册了，不限收藏数量"
      : role === "member"
        ? "正式用户：不限收藏数量"
        : `普通用户：最多收藏 ${limit} 部，填邀请码可升级`;
}
function roleLine() {
  const role = api.getRole();
  const q = api.getQuota() || { count: 0, limit: 0 };
  if (role === "admin") return "角色：<b>管理员</b> · 不限数量";
  if (role === "member") return "角色：<b>正式用户</b> · 不限数量";
  const used = q.count || 0;
  const limit = q.limit || 200;
  return `角色：普通用户 · 已收藏 <b>${used}</b> / ${limit} 部（填邀请码可升级为正式用户）`;
}
function openSettings() {
  openModal(settingsHtml());
  wireSettings();
}

function wireSettings() {
  const box = qs(".modal__box");
  qs("#prefInfo", box).onclick = openPrivacy;
  qs("#managePrefs",box).onclick=managePreferences;
  qs("#btnUserList", box)?.addEventListener("click", openUserList);
  for (const toggle of qsa("[data-option]", box)) toggle.onchange = () => {
    const name = toggle.dataset.option;
    if (!storage.set(optionKey(name), toggle.checked)) {
      toggle.checked = !toggle.checked;
      return toast("浏览器未能保存设置", "err");
    }
    if (name === "rotate" && app.taste.graph) app.taste.graph.autoRotate = toggle.checked;
  };
  qs("#changeTaste", box).onclick = async () => {
    closeModal();
    const picks = await choose(api.getUser());
    if (!picks) return;
    engine.preferences = picks;
    setView("feed");
    refreshFeed(true, { force: true });
  };

  qs("#btnSyncNow", box).addEventListener("click", async () => {
    closeModal();
    await pullNow();
  });

  qs("#btnSyncPush", box).addEventListener("click", async () => {
    closeModal();
    if (await pushNow()) toast("已上传", "ok");
    else toast("未完成上传，请检查同步状态后重试", "err");
  });

  qs("#btnLogout", box).addEventListener("click", () => {
    if (!confirm("退出后需要重新输入口令才能继续使用，确定吗？")) return;
    logout();
  });

  qs("#btnExport", box).addEventListener("click", exportJson);
  qs("#btnImport", box).addEventListener("click", () => qs("#importFile", box).click());
  qs("#importFile", box).addEventListener("change", (e) => importJson(e.target.files?.[0]));

  qs("#btnClearSkipped", box).addEventListener("click", () => {
    if (!confirm("清空当前账号的跳过记录？这些影片可能再次出现。")) return;
    const n = store.clearSkipped();
    toast(n ? `已清除 ${n} 条` : "没有可清除的", n ? "ok" : "info");
    closeModal();
  });

  qs("#btnClearAll", box).addEventListener("click", () => {
    if (!confirm("清空当前账号的全部片库记录？此操作会同步到其他设备，建议先导出备份。")) return;
    store.clearAll();
    engine.detailInterest?.clear();
    engine.reset();
    toast("已清空");
    closeModal();
    refreshFeed(true);
  });
}
/* ============================ 共享同步 ============================ */

const syncLabel = state => ({ok:"同步成功",busy:"同步中…",err:"同步失败",pending:"等待上传"})[state] || "尚未同步";
function setSyncState(state) {
  const label = qs("#prefSync");
  if (label) label.textContent = syncLabel(state);
  const dot = qs("#syncDot");
  if (dot) dot.dataset.s = state;
}

let pushTimer = 0;
let pushing = false;

/** 本地有改动 → 防抖 2.5 秒后上传 */
function schedulePush() {
  if (applyingRemote || pushing) return;
  if (!api.getToken()) return;
  clearTimeout(pushTimer);
  setSyncState("pending");
  pushTimer = setTimeout(pushNow, 2500);
}

/** 上传本地片库，服务端合并后回写 */
async function pushNow() {
  if (applyingRemote || pushing) return;
  if (!api.getToken()) return;
  pushing = true;
  setSyncState("busy");
  const pushedAt = store.state.updatedAt || 0;
  let editedDuringPush = false;
  try {
    // 只上传片库本体，别把本地设置（可能含旧 Key）带到共享数据里
    const snapshot = store.exportState();
    delete snapshot.settings;
    delete snapshot.lastSyncAt;
    const merged = await api.push(snapshot);
    // applyServer 自身也会刷新 updatedAt，只检查等待期间的真实编辑，避免循环上传。
    editedDuringPush = store.state.updatedAt !== pushedAt;
    applyingRemote = true;
    if (merged) store.applyServer(merged);
    applyingRemote = false;
    store.markSynced();
    setSyncState("ok");
    if (app.view === "library") renderLibrary();
    updateFeedHint();
    return true;
  } catch (err) {
    editedDuringPush = editedDuringPush || store.state.updatedAt !== pushedAt;
    applyingRemote = false;
    setSyncState("err");
    if (err.needsLogin) showGate("登录已过期，请重新输入口令");
  } finally {
    pushing = false;
    // 上传期间又标记了新片：这次改动还没上行，补一次
    if (editedDuringPush) schedulePush();
  }
}

/** 手动从云端拉取（设置里用） */
async function pullNow({ silent = false } = {}) {
  setSyncState("busy");
  try {
    const remote = await api.pull();
    applyingRemote = true;
    if (remote) store.merge(remote);
    applyingRemote = false;
    setSyncState("ok");
    if (!silent) toast("已与云端同步", "ok");
    refreshFeed(true);
    renderLibrary();
  } catch (err) {
    applyingRemote = false;
    setSyncState("err");
    if (err.needsLogin) showGate("登录已过期，请重新输入口令");
    else if (!silent) toast(err.message, "err");
  }
}

/* ============================ 登录门 ============================ */

function showGate(message = "") {
  const recent = qs("#recentQueries");
  if (recent) recent.hidden = true;
  const gate = qs("#gate");
  if (!gate) return;
  gate.hidden = false;
  mountPosterRing(qs("#gateRing"));
  document.body.classList.remove("is-booting");
  document.body.classList.add("is-gated");
  const err = qs("#gateErr");
  if (err) err.textContent = message;
  const userInput = qs("#gateUser");
  const input = qs("#gatePassword");
  if (input) input.value = "";
  setTimeout(() => (userInput?.value ? input : userInput)?.focus(), 60);
}

function hideGate() {
  const gate = qs("#gate");
  if (gate) gate.hidden = true;
  document.body.classList.remove("is-booting");
  document.body.classList.remove("is-gated");
}

function wireGate() {
  const form = qs("#gateForm");
  if (!form) return;

  qs("#tryLocal").onclick = preview;

  const switchBtn = qs("#gateSwitch");
  const inviteInput = qs("#gateInvite");
  let mode = "login";

  const applyMode = () => {
    const submit = qs("#gateSubmit");
    if (submit) submit.textContent = mode === "register" ? "创建账号" : "登录";
    if (switchBtn) switchBtn.textContent = mode === "register" ? "已有账号？去登录" : "没有账号？创建一个";
    if (inviteInput) inviteInput.hidden = mode !== "register";
    const tip = qs(".gate__tip");
    if (tip) {
      tip.textContent =
        mode === "register"
          ? "用户名用 3-20 位小写字母、数字或下划线，口令至少 6 位。数据存在云端，换设备登录同一个账号就能接着刷。"
          : "账号由站长分配，也可以自己创建。数据存在云端，换设备登录同一个账号就能接着刷。";
    }
    const err = qs("#gateErr");
    if (err) err.textContent = "";
  };

  // 落地页：中间介绍 + 底部「立即登录 / 注册」，点按钮才展开表单
  const hero = qs("#gateHero");
  const showForm = (next) => {
    if (qs("#gateSubmit").disabled) return;
    mode = next;
    applyMode();
    if (hero) hero.hidden = true;
    form.hidden = false;
    qs("#gateUser")?.focus();
  };

  qs("#backToGate").onclick = () => {
    if (qs("#gateSubmit").disabled) return;
    form.hidden = true;
    hero.hidden = false;
    qs("#gatePassword").value = "";
    qs("#gateErr").textContent = "";
    qs("#gateLoginBtn").focus();
  };
  qs("#gateLoginBtn")?.addEventListener("click", () => showForm("login"));

  switchBtn?.addEventListener("click", () => {
    mode = mode === "login" ? "register" : "login";
    applyMode();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const userInput = qs("#gateUser");
    const input = qs("#gatePassword");
    const btn = qs("#gateSubmit");
    const err = qs("#gateErr");
    const user = userInput?.value.trim() || "";
    const password = input?.value.trim() || "";
    if (!user || !password) {
      if (err) err.textContent = "用户名和口令都要填";
      return;
    }
    if (btn.disabled) return;
    const label = btn.textContent;
    btn.disabled = true;
    btn.setAttribute("aria-busy", "true");
    btn.textContent = mode === "register" ? "正在创建账号…" : "正在登录…";
    switchBtn.disabled = true;
    const slow = setTimeout(() => {
      btn.textContent = "连接较慢，请稍候…";
    }, 3000);
    if (err) err.textContent = "";
    try {
      if (mode === "register") {
        await api.register(user, password, qs("#gateInvite")?.value.trim() || "");
      } else {
        await api.login(user, password);
      }
      // 先把登录门收起来，再拉数据：即使拉取失败也不该卡在门外
      hideGate();
      try {
        store.load(api.getUser());
      } catch {
        /* 本地缓存坏了也不要挡路 */
      }
      await startShared();
      updateRoleBadge();
    } catch (e) {
      if (err) err.textContent = e.message || (mode === "register" ? "创建失败" : "登录失败");
    } finally {
      clearTimeout(slow);
      btn.textContent = label;
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
      switchBtn.disabled = false;
    }
  });
}

function logout() {
  api.clearToken();
  location.reload();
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
    for (const el of qsa("#feedTrack .feed-card")) {
      const status = store.get(el.dataset.key)?.status || "";
      if (el.dataset.state !== status) paintCardState(el, status);
    }
    if (app.view === "search") renderSearchGrid();
    if (app.view === "challenge") showChallenge();
    if (app.view === "library") renderLibrary();
    if (app.view === "taste" && app.taste.graph) {
      // 后台回填时 store 会连续变化几百次，逐次重建会把画布刷空——
      // 合并成一次延迟重建
      clearTimeout(app.taste.rebuildTimer);
      app.taste.rebuildTimer = setTimeout(() => {
        const graph = app.taste.graph;
        if (!graph) return;
        graph.genreName = { ...app.genreName };
        graph.rebuild();
        graph.draw();
        paintTasteHint();
      }, 700);
    }
    updateFeedHint();
    schedulePush();
  });
}

function bindEvents() {
  for (const tab of qsa(".tab")) {
    tab.addEventListener("click", () => {
      // 已经在刷片页时，再点一次就是收起/展开范围菜单
      if (tab.dataset.view === "feed" && app.view === "feed") {
        setFeedMenu(!feedMenuOpen);
        return;
      }
      setView(tab.dataset.view);
    });
  }
  qs("#btnSettings").addEventListener("click", () => openSettings());
  qs("#roleBadge")?.addEventListener("click", () => openSettings());
  qs("#btnPrivacy")?.addEventListener("click", openPrivacy);

  qs("#tasteSearch")?.addEventListener("click", () => setView("search"));
  qs("#tasteFilter")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-taste-kind]");
    if (!btn) return;
    for (const other of qsa("#tasteFilter .seg")) other.setAttribute("aria-pressed", "false");
    btn.setAttribute("aria-pressed", "true");
    const graph = app.taste.graph;
    if (graph) {
      graph.filter = btn.dataset.tasteKind;
      graph.selected = null;
      graph.hovered = null;
      graph.rebuild();
      graph.draw();
    }
    paintTasteHint();
  });

  qs("#tastePanelClose")?.addEventListener("click", () => {
    const graph = app.taste.graph;
    if (graph) {
      graph.selected = null;
      graph.draw();
    }
    paintTasteHint();
  });

  qs("#tastePanelBody")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-taste-id]");
    if (!chip) return;
    const id = chip.dataset.tasteId;
    const graph = app.taste.graph;
    if (graph) {
      graph.selected = id;
      graph.draw();
    }
    renderTastePanel(id);
  });
  qs("#btnOpenSettings2")?.addEventListener("click", () => openSettings());
  qs("#btnFeedRetry")?.addEventListener("click", () => book?.ready ? refreshFeed(true) : syncBook());
  const resume=debounce(()=>{ if (book && !document.hidden) syncBook(); },350);
  window.addEventListener("online",resume);
  document.addEventListener("visibilitychange",resume);
  const fab = qs("#btnFeedRefresh");
  fab?.addEventListener("click", () => {
    if (app.feed.loading) return;
    fab.classList.add("is-loading");
    refreshFeed(true).finally(() => fab.classList.remove("is-loading"));
  });

  for (const seg of qsa("#feedKind .kind-opt")) {
    seg.addEventListener("click", () => {
      for (const other of qsa("#feedKind .kind-opt")) other.setAttribute("aria-pressed", "false");
      seg.setAttribute("aria-pressed", "true");
      engine.setKind(seg.dataset.kind);
      app.feed.exhausted = false;
      setFeedMenu(false);
      refreshFeed(true, { force: true });
    });
  }
  qs("#btnPersonBack").addEventListener("click", () => setView(app.previousView || "feed"));

  // 手机手势：左滑不感兴趣 / 右滑想看 / 长按详情
  initSwipe(qs("#feedScroller"), {
    onSkip: (card) => markCard(card, "dislike"),
    onWish: (card) => markCard(card, "want"),
    onDetail: (card) => openDetail(card.dataset.key),
  });

  // Esc 关闭弹窗（桌面端顺手）
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && isModalOpen()) closeModal();
  });

  // 导航滑块要跟着字号/宽度变化重新对齐
  window.addEventListener("resize", syncTabThumb);
  window.addEventListener("resize", placeFeedMenu);
  window.addEventListener("load", syncTabThumb);
  window.addEventListener("load", placeFeedMenu);
  document.fonts?.ready?.then(() => {
    syncTabThumb();
    placeFeedMenu();
  }).catch(() => {});

  // 首屏：默认就在刷片页，范围菜单要直接挂出来
  setTimeout(() => {
    const menu = qs("#feedKind");
    if (menu) setFeedMenu(app.view === "feed" && feedMenuOpen);
    syncTabThumb();
    placeFeedMenu();
  }, 60);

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
      markCard(card, act);
      return;
    }

    const card = event.target.closest(".card[data-act='open']");
    if (card && !event.target.closest(".mini-btn")) {
      openDetail(card.dataset.key);
      return;
    }

    // 弹窗内部由 wireDetail 自己处理；这里接住弹窗之外的（比如影谱侧栏里的影片行）
    if (!event.target.closest(".modal__box")) {
      const opener = event.target.closest("[data-open]");
      if (opener) {
        openDetail(opener.dataset.open);
        return;
      }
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
      if (mini.dataset.act === "progress") {
        const previous = watchState(entry);
        const pause = previous === "watching";
        store.setProgress(item, pause ? "paused" : "watching");
        toast(pause ? "已暂停，进度已保留" : previous === "paused" ? "已恢复观看" : "已加入「在看」", "ok");
        return;
      }
      if (status==="wish" && (entry?.status!=="wish" || book.intent(key))) {
        return decide(item,book.intent(key)?.direction==="want"?null:"want");
      }
      if(key.startsWith("anilist:")&&!item.features)item.features=featuresOf({...item,genreIds:[16]});
      const result = status === "watched"
        ? (entry?.status === "watched" ? store.unmarkWatched(key) : store.markWatched(item))
        : store.toggle(item, status);

      // 列表特征也可能是残缺的；复用刷片和详情弹窗的缓存与在途请求。
      if (result && result.features?.keywordState !== "complete") engine.completeEntry(result);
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
    if (app.view !== "feed" || isModalOpen() || document.querySelector("dialog[open]")) return;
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
    } else if (["1", "2", "3", "4"].includes(event.key) && !event.repeat) {
      const map = { 1: "want", 2: "dislike", 3: "watched", 4: "undecided" };
      markCard(current, map[event.key]);
    }
  });

  // 搜索
  // 只保留当前页面会话的搜索词。
  const recent = qs("#recentQueries");
  let historyUser, queries = [];
  const showQueries = () => {
    if (historyUser !== api.getUser()) { historyUser = api.getUser(); queries = []; }
    recent.hidden = !queries.length || !!qs("#searchInput").value.trim();
    recent.replaceChildren("最近搜索");
    for (const q of queries) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = q;
      button.onclick = () => { qs("#searchInput").value = q; qs("#searchForm").requestSubmit(); };
      recent.append(button);
    }
  };
  qs("#searchInput").addEventListener("input",showQueries);
  qs("#searchInput").addEventListener("focus",showQueries);
  qs("#searchForm").addEventListener("submit", (event) => {
    event.preventDefault();
    app.search.q = qs("#searchInput").value.trim();
    showQueries();
    if (app.search.q) queries = [app.search.q,...queries.filter(q=>q!==app.search.q)].slice(0,5);
    app.search.items = [];
    setView("search");
  });

  const toggle = qs("#filterToggle");
  const panel = qs("#searchFilters");
  function expandFilters(open) {
    toggle.setAttribute("aria-expanded",String(open));
    panel.hidden = !open;
  }
  toggle.onclick = () => expandFilters(panel.hidden);
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape") { expandFilters(false); toggle.focus(); }
  });
  qs("#exitQuery").onclick = () => {
    qs("#searchInput").value = "";
    app.search.q = "";
    recent.hidden = true;
    runSearch({reset:true});
    qs("#filterToggle").focus();
  };
  qs("#searchInput").addEventListener("input", event => {
    if (!event.target.value && app.search.q) {
      app.search.q = "";
      runSearch({reset:true});
    }
  });
  panel.addEventListener("change", event => {
    const field = event.target;
    const key = field.dataset.fkey;
    if (!key) return;
    const s = app.search;
    if (key === "tag") {
      if (s.type === "anime") {
        s.tags.clear();
      }
      if (field.value) s.tags.add(field.value);
    } else s[key] = field.value;
    runSearch({reset:true});
    panel.querySelector('[data-fkey="'+key+'"]')?.focus({preventScroll:true});
  });
  qs("#activeFilters").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (!button) return;
    const s = app.search;
    const key = button.dataset.remove;
    if (key === "all") clearSearchFilters();
    else if (key === "tag") s.tags.delete(button.dataset.tag);
    else if (key === "networkId" || key === "keywordId") {
      s[key] = "";
      s[key.replace("Id","Label")] = "";
    } else s[key] = key === "sort" ? FILTER_SORTS[0][0] : "";
    runSearch({reset:true});
    toggle.focus({preventScroll:true});
  });
  for (const seg of qsa("#searchSeg .seg")) {
    seg.addEventListener("click", () => {
      const s = app.search;
      if (s.type === seg.dataset.stype) return;
      s.type = seg.dataset.stype;
      if (s.type === "anime") {
        s.genre = s.lang = s.keywordId = s.keywordLabel = "";
      }
      if (s.type !== "tv") s.networkId = s.networkLabel = "";
      pruneGenres();
      for (const id of s.tags) {
        if (!tagsForScope(s.type).some(t => t.id === id)) s.tags.delete(id);
      }
      runSearch({reset:true});
    });
  }
  renderSearchFilters();

  // 详情页的「平台 / 系列」徽章：点了直接搜，并记成刷片偏好
  qs("#modal")?.addEventListener("click", (event) => {
    const chip = event.target.closest("[data-net-id], [data-kw-id]");
    if (!chip) return;
    event.preventDefault();
    const label = chip.dataset.netLabel || chip.dataset.kwLabel || "";
    const keywordId = chip.dataset.kwId || "";
    const networkId = chip.dataset.netId || "";

    closeModal();
    app.search.q = "";
    clearSearchFilters();
    app.search.keywordId = keywordId;
    app.search.keywordLabel = keywordId ? label : "";
    app.search.networkId = networkId;
    app.search.networkLabel = networkId ? label : "";
    app.search.type = networkId ? "tv" : "multi";
    app.search.page = 1;
    const input = qs("#searchInput");
    if (input) input.value = "";
    app.search.items = [];
    recent.hidden = true;
    setView("search");

    // 系列（有关键词 id）同时作为刷片偏好，推荐会照顾这个系列
    if (keywordId) {
      engine.brandKeyword = keywordId;
      engine.brandLabel = label;
      toast(`已按「${label}」筛选，刷片也会优先这个系列`);
    } else {
      toast(`已按「${label}」筛选剧集`);
    }
  });

  qs("#searchPager")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-page]");
    if (!btn || btn.disabled || btn.classList.contains("is-active")) return;
    const page = Number(btn.dataset.page);
    if (page) runSearch({ page });
  });

  qs("#feedSentinel")?.addEventListener("click", (event) => {
    if (event.target.closest("[data-feed-retry]")) refreshFeed(true);
  });

  qs("#libPager")?.addEventListener("click", (event) => {
    const btn = event.target.closest("[data-page]");
    if (!btn || btn.disabled || btn.classList.contains("is-active")) return;
    const page = Number(btn.dataset.page);
    if (!page) return;
    app.library.page = page;
    renderLibrary();
    qs("#view-library")?.scrollIntoView({ block: "start", behavior: "smooth" });
  });

  // 片库
  // 原生下拉在深色页里太方正，换成玻璃浮层
  enhanceSelects("#libType, #libGenre, #libSort");
  for (const button of qsa("#watchLayout [data-layout]")) {
    button.onclick = () => {
      app.library.layout = button.dataset.layout;
      renderLibrary();
    };
  }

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

/* 搜索页的筛选：一行一组，组内单选，跟片库网站的习惯一致 */
const FILTER_REGIONS = [
  ["", "全部"], ["CN", "大陆"], ["HK", "香港"], ["TW", "台湾"], ["US", "美国"],
  ["JP", "日本"], ["KR", "韩国"], ["GB", "英国"], ["FR", "法国"], ["DE", "德国"],
  ["IN", "印度"], ["TH", "泰国"], ["ES", "西班牙"], ["IT", "意大利"], ["CA", "加拿大"], ["AU", "澳大利亚"],
];

const FILTER_LANGS = [
  ["", "全部"], ["zh", "中文"], ["en", "英语"], ["ja", "日语"], ["ko", "韩语"],
  ["fr", "法语"], ["de", "德语"], ["es", "西班牙语"], ["it", "意大利语"], ["ru", "俄语"], ["th", "泰语"], ["hi", "印地语"],
];

const FILTER_SORTS = [["popularity.desc", "热度"], ["vote_average.desc", "评分"], ["primary_release_date.desc", "最新"]];

function clearSearchFilters() {
  Object.assign(app.search, {genre:"",country:"",lang:"",year:"",sort:FILTER_SORTS[0][0],
    keywordId:"",keywordLabel:"",networkId:"",networkLabel:"",tags:new Set()});
}

function renderSearchFilters() {
  const box = qs("#searchFilters");
  if (!box) return;

  const s = app.search;
  const pool =
    s.type === "anime"
      ? []
      : s.type === "tv"
        ? app.genres.tv
        : s.type === "movie"
          ? app.genres.movie
          : [...app.genres.movie, ...app.genres.tv];

  const seen = new Set();
  const genres = [["", "全部"]];
  for (const g of pool) {
    if (!g?.id || seen.has(g.id)) continue;
    seen.add(g.id);
    genres.push([String(g.id), g.name]);
  }

  const thisYear = new Date().getFullYear();
  const years = [["", "全部"], ...Array.from({ length: 28 }, (_, i) => String(thisYear - i)).map((y) => [y, y])];

  const byName = !!s.q.trim();
  const toggle = qs("#filterToggle");
  const active = qs("#activeFilters");
  for (const seg of qsa("#searchSeg .seg")) {
    seg.setAttribute("aria-pressed", String(seg.dataset.stype === s.type));
  }
  toggle.hidden = byName;
  qs("#exitQuery").hidden = !byName;
  if (byName) {
    toggle.setAttribute("aria-expanded","false");
    box.hidden = active.hidden = true;
    return;
  }
  active.replaceChildren();
  box.replaceChildren();
  function chip(key, label, tag) {
    const b = document.createElement("button");
    b.type = "button";
    b.dataset.remove = key;
    if (tag) b.dataset.tag = tag;
    b.textContent = label;
    if (key !== "all") b.setAttribute("aria-label","移除" + label);
    active.append(b);
  }
  function field(name,key,opts,value=s[key]) {
    const label = document.createElement("label");
    label.textContent = name;
    const select = document.createElement("select");
    select.dataset.fkey = key;
    for (const [id,text] of opts) {
      const chosen = id === value;
      const zh = ({"Sci-Fi & Fantasy":"科幻奇幻","War & Politics":"战争政治"})[text] || text;
      select.add(new Option(zh,id,false,chosen));
      if (chosen && id !== opts[0][0] && key !== "tag") chip(key,key === "sort" ? "按"+zh : zh);
    }
    label.append(select);
    box.append(label);
  }
  const anime = s.type === "anime";
  if (!anime && genres.length > 1) field("类型","genre",genres);
  const tags = tagsForScope(s.type);
  if (tags.length) field(anime ? "主题" : "主题 · 可多选","tag",
    [["",anime ? "全部" : "添加主题"],...tags.filter(t=>anime || !s.tags.has(t.id)).map(t=>[t.id,t.label])],
    anime ? [...s.tags][0] || "" : "");
  for (const t of tags) if (s.tags.has(t.id)) chip("tag",t.label,t.id);
  field("地区","country",FILTER_REGIONS);
  if (!anime) field("语言","lang",FILTER_LANGS);
  field("年份","year",years);
  field("排序","sort",FILTER_SORTS);
  if (s.networkId) chip("networkId",s.networkLabel);
  if (s.keywordId) chip("keywordId",s.keywordLabel);
  active.hidden = !active.childElementCount;
  if (active.childElementCount > 1) chip("all","清空筛选");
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

/* 调试钩子：控制台里可以直接看引擎状态（不影响正常使用） */
window.__CINELOG_DEBUG__ = {
  get engine() {
    return engine;
  },
  get store() {
    return store;
  },
  get app() {
    return app;
  },
  fill: (n = 6) => engine.fill(n),
};

/* ============================ 启动 ============================ */

init()
  .catch((err) => {
    console.error("[boot]", err);
    showGate("启动失败，请刷新重试");
  })
  .finally(() => {
    // 兜底：无论走到哪条分支，首帧的遮罩都要撤掉
    document.body.classList.remove("is-booting");
  });
