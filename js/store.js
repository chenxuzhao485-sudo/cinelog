/* 个人数据层：片库 / 评分 / 追剧进度 / 设置
 * 持久化：localStorage 为主，可导出/导入 JSON；共享同步见 api.js + app.js
 * 删除用 removed 里的时间戳做墓碑，多人合并时不会把删掉的条目又复活
 */

import { storage } from "./util.js";
import { isAnimeEntry } from "./kind.js";

const LS_KEY = "cinelog.state.v2";
const VERSION = 2;

export const STATUS = { watched: "watched", wish: "wish", skipped: "skipped", record: "record" };

// A manual viewing date is a calendar day, not an instant or a ranking signal.
export function localDay(time = Date.now()) {
  const d = new Date(time);
  if (!Number.isFinite(d.getTime())) return "";
  return [String(d.getFullYear()).padStart(4, "0"), ...[d.getMonth()+1, d.getDate()].map(n => String(n).padStart(2, "0"))].join("-");
}

function validDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000")) return false;
  const d = new Date(value + "T00:00:00Z");
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

export function viewingDay(entry) {
  return entry.viewedOn || localDay(entry.addedAt);
}

export function watchState(entry) {
  const p = entry?.progress;
  return p?.state || (entry?.type === "tv" && p?.episode > 0 ? "watching" : "");
}

export function inProgress(entry) {
  return ["watching", "paused"].includes(watchState(entry));
}

function normalizeProgress(p, type) {
  if (!p || typeof p !== "object") return null;
  const count = n => Number.isSafeInteger(Number(n)) ? Math.max(0, Number(n)) : 0;
  const series = {season: count(p.season), episode: count(p.episode)};
  if (!["watching","paused","completed"].includes(p.state)) return series;
  return type === "tv" ? {...series, season: series.season || 1, state:p.state}
    : {minutes:count(p.minutes), state:p.state};
}

// 旧客户端会把未知状态当作看过。单独的进度、笔记等记录使用 mediaType，
// 让旧客户端按原有缺字段规则跳过，服务端仍按 key 和 updatedAt 合并。
function forStorage(state) {
  const items = {...state.items};
  for (const [key, entry] of Object.entries(items)) {
    if (entry.status !== STATUS.record) continue;
    const {type, ...rest} = entry;
    items[key] = {...rest, mediaType:type};
  }
  return {...state, items};
}

export function emptyState() {
  return {
    version: VERSION,
    settings: {
      tmdbKey: "",
      baseUrl: "",
      proxySecret: "",
      ghToken: "",
      gistId: "",
      autoSync: false,
      lang: "zh-CN",
      onboarded: false,
    },
    items: {},
    removed: {},
    updatedAt: 0,
    lastSyncAt: 0,
  };
}

/** 把条目里已有的国家/语言补进 features（影谱判断动漫要用） */
function fillEntryGeo(entry, item) {
  if (!entry.features) return;
  const f = entry.features;
  const countries = item?.countries || item?.features?.countries || [];
  if ((!f.countries || !f.countries.length) && countries.length) {
    f.countries = countries.slice(0, 4);
  }
  const lang = item?.lang || item?.features?.originalLanguage || "";
  if (!f.originalLanguage && lang) f.originalLanguage = lang;
}

/** TMDB 详情 → 推荐用的特征（同时让片库离线也能算推荐） */
export function featuresOf(details) {
  if (!details) return null;
  return {
    genres: (details.genreIds || []).slice(0, 8),
    keywords: (details.keywords || []).map(k => k.id),
    keywordNames: (details.keywords || []).map(k => k.name ?? null),
    keywordState: details.keywordState ?? (Array.isArray(details.keywords) ? "complete" : "list"),
    ...(details.keywordsAt ? { keywordsAt: details.keywordsAt } : {}),
    people: (details.cast || []).slice(0, 10).map((p) => p.id),
    peopleNames: (details.cast || []).slice(0, 10).map((p) => p.name),
    director: [...new Set([...(details.creators || []), ...(details.crewDir || [])].map((p) => p.id))],
    directorNames: [...new Set([...(details.creators || []), ...(details.crewDir || [])].map((p) => p.name))],
    countries: (details.countries || []).slice(0, 4),
    brands: (details.brands || []).slice(0, 3),
    platforms: (details.platforms || []).slice(0, 3),
    decade: details.year ? `${Math.floor(details.year / 10) * 10}s` : "",
  };
}

// 旧版回放只投影评分输入，不修改片库和缓存里的完整数据。
export function legacyFeatures(f) {
  if (!f || !(f.keywords?.length > 10)) return f;
  return { ...f, keywords: f.keywords.slice(0, 10), keywordNames: f.keywordNames?.slice(0, 10) };
}

// 用户字段按原有时间戳合并。元数据另行比较，旧客户端或列表不能降级完整详情。
export function mergeFeatures(old, next) {
  if (!old || !next) return next || old;
  const out = { ...old, ...next };
  for (const [field, names] of [["genres"], ["people", "peopleNames"], ["director", "directorNames"],
    ["countries"], ["platforms"], ["brands"]]) {
    if (!next[field]?.length && old[field]?.length) {
      out[field] = old[field];
      if (names) out[names] = old[names];
    }
  }
  if (!next.decade && old.decade) out.decade = old.decade;
  const complete = f => f.keywordState === "complete";
  const useNext = complete(next)
    ? !complete(old) || (next.keywordsAt || 0) >= (old.keywordsAt || 0)
    : !complete(old) && (!old.keywords?.length ||
      (!next.keywordState && (next.keywords?.length || 0) > old.keywords.length));
  const source = useNext ? next : old;
  for (const key of ["keywords", "keywordNames", "keywordState", "keywordsAt"]) {
    if (key in source) out[key] = source[key];
    else delete out[key];
  }
  return out;
}

function mergeEntry(current, incoming) {
  if (!current) return incoming;
  const newer = incoming.updatedAt > current.updatedAt;
  const winner = newer ? incoming : current;
  winner.features = mergeFeatures(newer ? current.features : incoming.features, winner.features);
  return winner;
}

export class Store {
  constructor() {
    this.state = emptyState();
    this.listeners = new Set();
  }

  /** namespace：按用户名分开存，换人登录不会串数据 */
  load(namespace = "") {
    this.ns = String(namespace || "").trim();
    this.state = normalizeState(storage.get(this.lsKey(), null));
    return this.state;
  }

  lsKey() {
    return this.ns ? `${LS_KEY}:${this.ns}` : LS_KEY;
  }

  save() {
    this.state.updatedAt = Date.now();
    storage.set(this.lsKey(), forStorage(this.state));
    this.emit();
  }

  emit() {
    for (const fn of this.listeners) {
      try {
        fn(this.state);
      } catch (err) {
        console.error("[store] listener error", err);
      }
    }
  }

  on(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  get settings() {
    return this.state.settings;
  }

  updateSettings(patch) {
    Object.assign(this.state.settings, patch);
    this.save();
  }

  get(key) {
    return this.state.items[key] || null;
  }

  has(key) {
    return Boolean(this.state.items[key]);
  }

  all({feedbackOnly = false} = {}) {
    const rows = Object.values(this.state.items);
    // 历史看过仍按原规则解释。新标记的观看事实本身不进入喜好样本。
    return feedbackOnly ? rows.filter(e => e.status !== STATUS.record &&
      (!e.watchOnly || e.rating > 0 || e.favorite)) : rows;
  }

  byStatus(status) {
    return this.all().filter((e) => e.status === status);
  }

  watched() {
    return this.all().filter((e) => e.status === STATUS.watched);
  }

  tastingEntries(options) {
    // 影谱保留观看事实，推荐种子另行要求反馈。
    return this.all(options).filter((e) => e.status === STATUS.watched || e.status === STATUS.wish);
  }

  saveLog(item, patch) {
    const prior = this.get(item.key);
    if (!prior || prior.status === STATUS.record) {
      const {rating, note, favorite, progress} = {...prior, ...patch};
      if (!rating && !note && !favorite && !progress) {
        if (prior) this.remove(item.key);
        return null;
      }
    }
    if (prior) return this.update(item.key, patch);
    return this.toggle(item, STATUS.record, patch);
  }

  markWatched(item) {
    const entry = this.get(item.key);
    if (inProgress(entry)) return this.setProgress(item, "completed");
    if (entry?.status === STATUS.watched) return entry;
    return this.toggle(item, STATUS.watched, {watchOnly:true});
  }

  unmarkWatched(key) {
    const entry = this.get(key);
    if (entry?.status !== STATUS.watched) return;
    // 撤销完成后保留观看位置，方便从片库继续。
    if (watchState(entry) === "completed") entry.progress = {...entry.progress, state:"paused"};
    this.clearMark(key);
  }

  setProgress(item, state, position = {}) {
    const prior = this.get(item.key);
    if (!["watching", "paused", "completed"].includes(state)) return;
    const progress = normalizeProgress({...prior?.progress, ...position, state}, item.type);
    if (state === "completed") {
      if (prior?.status === STATUS.watched) return this.update(item.key, {progress});
      return this.toggle(item, STATUS.watched, {progress, watchOnly:true});
    }
    return this.saveLog(item, {progress});
  }

  clearMark(key) {
    const entry = this.get(key);
    if (!entry) return;
    if (entry.rating || entry.favorite || entry.note || entry.progress) {
      this.update(key, {status:STATUS.record, watchedAt:0, watchOnly:undefined});
    } else this.remove(key);
  }

  /** 标记状态；重复点同一状态视为取消 */
  toggle(item, status, initial = {}) {
    const existing = this.get(item.key);
    if (existing) {
      if (existing.status === status) {
        this.clearMark(item.key);
        return null;
      }
      Object.assign(existing, initial);
      if (status !== STATUS.watched) delete existing.watchOnly;
      existing.status = status;
      existing.updatedAt = Date.now();
      if (status === STATUS.watched && !existing.watchedAt) existing.watchedAt = Date.now();
      if (status !== STATUS.watched) existing.watchedAt = 0;
      existing.features = mergeFeatures(existing.features, item.features);
      fillEntryGeo(existing, item);
      this.save();
      return existing;
    }
    const now = Date.now();
    const entry = {
      key: item.key,
      type: item.type,
      id: item.id,
      title: item.title || "未命名",
      original: item.original || "",
      year: item.year || 0,
      poster: item.poster || "",
      vote: item.vote || 0,
      status,
      rating: 0,
      note: "",
      favorite: false,
      progress: null,
      features: item.features || null,
      addedAt: now,
      watchedAt: status === STATUS.watched ? now : 0,
      updatedAt: now,
      ...initial,
    };
    fillEntryGeo(entry, item);
    this.state.items[item.key] = entry;
    delete this.state.removed[item.key];
    this.save();
    return entry;
  }

  setViewingDay(key, value) {
    const entry = this.get(key);
    if (entry?.status !== STATUS.watched) return false;
    if (value !== null && (!validDay(value) || value > localDay())) return false;
    if ((entry.viewedOn ?? null) !== value) this.update(key, {viewedOn:value});
    return true;
  }

  update(key, patch) {
    const entry = this.get(key);
    if (!entry) return null;
    Object.assign(entry, patch, { updatedAt: Date.now() });
    if (patch.status === STATUS.watched && !entry.watchedAt) entry.watchedAt = Date.now();
    this.save();
    return entry;
  }

  // 只补当前标记的公开元数据。不能让迟到的结果变成新的用户操作或触发整库上传。
  attachFeatures(key, features, expected = this.get(key)) {
    const entry = this.get(key);
    if (!entry || !features || !expected || entry.addedAt !== expected.addedAt) return entry;
    entry.features = mergeFeatures(entry.features, features);
    return entry;
  }

  // 用户已点保存但当时只有列表信息。只更新本地同一条记录的公开字段；
  // 不覆盖另一标签页的笔记、删除等操作，不触发 save/emit 或改变同步时钟。
  persistFeatures(entry) {
    if (!entry || this.get(entry.key) !== entry) return;
    const snapshot = storage.get(this.lsKey(), null);
    const saved = snapshot?.items?.[entry.key];
    if (!saved || saved.addedAt !== entry.addedAt || saved.updatedAt !== entry.updatedAt) return;
    saved.features = mergeFeatures(saved.features, entry.features);
    storage.set(this.lsKey(), snapshot);
  }

  remove(key) {
    if (!(key in this.state.items)) return false;
    delete this.state.items[key];
    this.state.removed[key] = Date.now();
    this.save();
    return true;
  }

  clearSkipped() {
    let n = 0;
    const now = Date.now();
    for (const [key, entry] of Object.entries(this.state.items)) {
      if (entry.status === STATUS.skipped) {
        delete this.state.items[key];
        this.state.removed[key] = now; // 墓碑：否则下次 pull 会把它们合并回来
        n += 1;
      }
    }
    if (n) this.save();
    return n;
  }

  clearAll() {
    const now = Date.now();
    for (const key of Object.keys(this.state.items)) this.state.removed[key] = now;
    this.state.items = {};
    this.save();
  }

  counts(all = this.all()) {
    const watched = all.filter((e) => e.status === STATUS.watched);
    const wish = all.filter((e) => e.status === STATUS.wish);
    const skipped = all.filter((e) => e.status === STATUS.skipped);
    const progressing = all.filter(inProgress);
    const rated = watched.filter((e) => e.rating > 0);
    const avg = rated.length ? rated.reduce((s, e) => s + e.rating, 0) / rated.length : 0;
    const genreCount = new Map();
    for (const e of watched) {
      // AniList 条目的 genres 是它自己的 id 体系，混进来会算出 #99 这种怪名字
      if (String(e.key || "").startsWith("anilist:")) continue;
      for (const g of e.features?.genres || []) genreCount.set(g, (genreCount.get(g) || 0) + 1);
    }

    // 看过里的构成：电影 / 剧集 / 动漫
    let movie = 0;
    let tv = 0;
    let anime = 0;
    for (const e of watched) {
      if (isAnimeEntry(e)) anime += 1;
      else if (e.type === "movie") movie += 1;
      else tv += 1;
    }
    return {
      watched: watched.length,
      wish: wish.length,
      skipped: skipped.length,
      inProgress: progressing.length,
      rated: rated.length,
      avgRating: Math.round(avg * 10) / 10,
      genres: [...genreCount.entries()].sort((a, b) => b[1] - a[1]),
      byKind: { movie, tv, anime },
    };
  }

  exportState() {
    return JSON.parse(JSON.stringify(forStorage(this.state)));
  }

  importState(data, { mode = "merge" } = {}) {
    const incoming = normalizeState(data);
    if (mode === "replace") {
      this.state = { ...incoming, settings: { ...this.state.settings } };
      this.save();
      return this.state;
    }
    this.merge(incoming);
    return this.state;
  }

  /** 合并：同一条目取 updatedAt 更新的一份；删除记录按时间戳裁决 */
  merge(remote) {
    const incoming = normalizeState(remote);
    const before = Object.keys(this.state.items).length;
    for (const [key, entry] of Object.entries(incoming.items)) {
      const mine = this.state.items[key];
      this.state.items[key] = mergeEntry(mine, entry);
    }
    for (const [key, ts] of Object.entries(incoming.removed)) {
      if ((ts || 0) > (this.state.removed[key] || 0)) this.state.removed[key] = ts;
    }
    for (const [key, ts] of Object.entries(this.state.removed)) {
      const entry = this.state.items[key];
      if (entry && (entry.updatedAt || 0) <= (ts || 0)) delete this.state.items[key];
    }
    this.state.updatedAt = Math.max(this.state.updatedAt || 0, incoming.updatedAt || 0);
    this.save();
    return Object.keys(this.state.items).length !== before;
  }

  /** 服务端返回的合并结果打底；本地在这次往返期间新改的条目要保住 */
  applyServer(remote) {
    const incoming = normalizeState(remote);
    const localItems = this.state.items;
    const localRemoved = this.state.removed;

    this.state.items = incoming.items;
    this.state.removed = incoming.removed;

    for (const [key, entry] of Object.entries(localItems)) {
      const mine = this.state.items[key];
      this.state.items[key] = mergeEntry(mine, entry);
    }
    for (const [key, ts] of Object.entries(localRemoved)) {
      if ((ts || 0) > (this.state.removed[key] || 0)) this.state.removed[key] = ts;
    }
    for (const [key, ts] of Object.entries(this.state.removed)) {
      const entry = this.state.items[key];
      if (entry && (entry.updatedAt || 0) <= (ts || 0)) delete this.state.items[key];
    }

    this.state.updatedAt = Math.max(this.state.updatedAt || 0, incoming.updatedAt || 0);
    this.save();
  }

  markSynced(at = Date.now()) {
    this.state.lastSyncAt = at;
    storage.set(this.lsKey(), forStorage(this.state));
    this.emit();
  }
}

function normalizeState(raw) {
  const base = emptyState();
  if (!raw || typeof raw !== "object") return base;

  const state = {
    version: VERSION,
    settings: { ...base.settings, ...(raw.settings || {}) },
    items: {},
    removed: {},
    updatedAt: Number(raw.updatedAt) || 0,
    lastSyncAt: Number(raw.lastSyncAt) || 0,
  };

  const removedRaw = raw.removed && typeof raw.removed === "object" ? raw.removed : {};
  for (const [key, ts] of Object.entries(removedRaw)) {
    const t = Number(ts) || 0;
    if (key && t > 0) state.removed[key] = t;
  }

  const items = raw.items && typeof raw.items === "object" ? raw.items : {};
  for (const [key, entry] of Object.entries(items)) {
    const type = entry?.type || (entry?.status === STATUS.record && entry.mediaType);
    if (!entry || typeof entry !== "object" || !entry.key || !type || !entry.id) continue;
    const status = Object.values(STATUS).includes(entry.status)
      ? entry.status
      : STATUS.watched;
    state.items[key] = {
      key: entry.key,
      type: type === "tv" ? "tv" : "movie",
      id: entry.id,
      title: String(entry.title || "未命名"),
      original: String(entry.original || ""),
      year: Number(entry.year) || 0,
      poster: String(entry.poster || ""),
      vote: Number(entry.vote) || 0,
      status,
      rating: Math.min(10, Math.max(0, Number(entry.rating) || 0)),
      note: String(entry.note || "").slice(0, 5000),
      favorite: Boolean(entry.favorite),
      progress: normalizeProgress(entry.progress, type),
      ...(entry.watchOnly === true && status === STATUS.watched ? {watchOnly:true} : {}),
      features: entry.features && typeof entry.features === "object" ? entry.features : null,
      addedAt: Number(entry.addedAt) || Date.now(),
      ...(validDay(entry.viewedOn) ? {viewedOn:entry.viewedOn} : {}),
      watchedAt: Number(entry.watchedAt) || 0,
      updatedAt: Number(entry.updatedAt) || 0,
    };
  }
  return state;
}

export const store = new Store();
