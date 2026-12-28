/* TMDB 数据层：检索 / 详情 / 演员 / 分类 / 推荐
 *
 * 网络说明（重要）：
 *   api.themoviedb.org 在中国大陆通常不可直连。本项目所有 TMDB 请求都走
 *   「共享后端」转发（js/api.js 的 tmdb()），Key 存在云函数里，前端不接触。
 *   Tmdb 支持注入 transport，方便测试或换成别的转发方式。
 *   海报图片走 image.tmdb.org，国内一般能直连，无需代理。
 */

import { looksLikeBearer } from "./util.js";
import { kindLabel } from "./kind.js";
import { brandsOf, platformsOf } from "./brands.js";

export const DEFAULT_BASE = "https://api.themoviedb.org/3";

/* 国家/地区代码 → 中文名（用于口味星系的节点标签） */
export const COUNTRY_NAMES = {
  US: "美国", KR: "韩国", JP: "日本", CN: "中国", HK: "中国香港", TW: "中国台湾",
  GB: "英国", FR: "法国", DE: "德国", IT: "意大利", ES: "西班牙", IN: "印度",
  TH: "泰国", CA: "加拿大", AU: "澳大利亚", RU: "俄罗斯", BR: "巴西", MX: "墨西哥",
  SE: "瑞典", DK: "丹麦", NO: "挪威", NL: "荷兰", PL: "波兰", TR: "土耳其",
  IR: "伊朗", AR: "阿根廷", NZ: "新西兰", IE: "爱尔兰", BE: "比利时", CH: "瑞士",
  AT: "奥地利", PT: "葡萄牙", CZ: "捷克", HU: "匈牙利", GR: "希腊", IL: "以色列",
  ZA: "南非", SG: "新加坡", MY: "马来西亚", ID: "印度尼西亚", PH: "菲律宾", VN: "越南",
  UA: "乌克兰", FI: "芬兰", RO: "罗马尼亚", CL: "智利", CO: "哥伦比亚", EG: "埃及",
};
const IMAGE = "https://image.tmdb.org/t/p";

export const img = {
  // 支持直接传完整 URL（AniList 等外部数据源的封面就是绝对地址）
  poster: (path, size = "w342") => (path ? (String(path).startsWith("http") ? path : `${IMAGE}/${size}${path}`) : ""),
  backdrop: (path, size = "w780") => (path ? (String(path).startsWith("http") ? path : `${IMAGE}/${size}${path}`) : ""),
  profile: (path, size = "w185") => (path ? (String(path).startsWith("http") ? path : `${IMAGE}/${size}${path}`) : ""),
};

export class TmdbError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "TmdbError";
    this.status = status;
  }
}

const STATUS_HINT = {
  401: "TMDB 拒绝了请求：API Key / 读令牌无效，或类型填错了（v3 是 32 位 Key，v4 是 eyJ 开头）。",
  404: "TMDB 找不到这个条目，可能已下架。",
  429: "请求太频繁被限流，等十几秒再试。",
};

function normalizeBase(base) {
  const raw = String(base || "").trim().replace(/\/+$/, "");
  if (!raw) return DEFAULT_BASE;
  if (!/^https?:\/\//i.test(raw)) return `https://${raw}`;
  return raw;
}

function yearFrom(raw) {
  const y = Number(String(raw?.release_date || raw?.first_air_date || "").slice(0, 4));
  return Number.isFinite(y) && y > 1800 ? y : 0;
}

export function normalizeItem(raw, type) {
  if (!raw || !raw.id) return null;
  const isTv = type === "tv";
  const item = {
    key: `${type}:${raw.id}`,
    type,
    id: raw.id,
    title: raw.title || raw.name || raw.original_title || raw.original_name || "未命名",
    original: raw.original_title || raw.original_name || "",
    year: yearFrom(raw),
    poster: raw.poster_path || "",
    backdrop: raw.backdrop_path || "",
    overview: raw.overview || "",
    vote: Math.round((Number(raw.vote_average) || 0) * 10) / 10,
    votes: Number(raw.vote_count) || 0,
    popularity: Number(raw.popularity) || 0,
    genreIds: Array.isArray(raw.genre_ids) ? raw.genre_ids.slice() : (raw.genres || []).map((g) => g.id),
    lang: raw.original_language || "",
    countries: Array.isArray(raw.origin_country) ? raw.origin_country.slice() : [],
  };
  item.mediaLabel = kindLabel(item);
  return item;
}

export function normalizeDetails(raw, type) {
  const isTv = type === "tv";
  const credits = raw.aggregate_credits || raw.credits || {};
  const cast = (credits.cast || []).slice(0, 30).map((p) => ({
    id: p.id,
    name: p.name,
    character: (p.roles && p.roles[0] && p.roles[0].character) || p.character || "",
    profile: p.profile_path || "",
  }));

  const crew = (raw.credits && raw.credits.crew) || [];
  const creators = isTv
    ? (raw.created_by || []).map((p) => ({ id: p.id, name: p.name, job: "Creator", profile: p.profile_path || "" }))
    : crew
        .filter((p) => p.job === "Director")
        .map((p) => ({ id: p.id, name: p.name, job: "Director", profile: p.profile_path || "" }));

  const rows = raw.keywords?.keywords ?? raw.keywords?.results;
  const keywords = (Array.isArray(rows) ? rows : [])
    .filter(k => Number.isInteger(k?.id) && k.id > 0)
    .map(k => ({ id: k.id, name: k.name ?? null }));
  // 缺失或出错的附加响应不能用空数组覆盖已知数据。
  const keywordState = !Array.isArray(rows) || raw.keywords.success === false ? "missing"
    : keywords.length !== rows.length || keywords.some(k => !k.name) ? "partial" : "complete";

  const videos = ((raw.videos && raw.videos.results) || []).filter((v) => v.site === "YouTube");
  const trailer =
    videos.find((v) => v.type === "Trailer" && v.official) ||
    videos.find((v) => v.type === "Trailer") ||
    videos.find((v) => v.type === "Teaser") ||
    null;

  const genres = (raw.genres || []).map((g) => ({ id: g.id, name: g.name }));

  const details = {
    key: `${type}:${raw.id}`,
    type,
    id: raw.id,
    title: raw.title || raw.name || "未命名",
    original: raw.original_title || raw.original_name || "",
    year: yearFrom(raw),
    countries: (raw.origin_country || raw.production_countries?.map((c) => c.iso_3166_1) || [])
      .map((code) => COUNTRY_NAMES[code] || code)
      .filter(Boolean)
      .slice(0, 4),
    date: raw.release_date || raw.first_air_date || "",
    poster: raw.poster_path || "",
    backdrop: raw.backdrop_path || "",
    overview: raw.overview || "",
    tagline: raw.tagline || "",
    vote: Math.round((Number(raw.vote_average) || 0) * 10) / 10,
    votes: Number(raw.vote_count) || 0,
    popularity: Number(raw.popularity) || 0,
    genres,
    genreIds: genres.map((g) => g.id),
    keywords,
    keywordState,
    creditsComplete: Array.isArray(credits.cast) && Array.isArray(raw.credits?.crew),
    cast,
    creators,
    crewDir: crew
      .filter((p) => ["Director", "Writer", "Screenplay", "Creator"].includes(p.job))
      .slice(0, 10)
      .map((p) => ({ id: p.id, name: p.name, job: p.job, profile: p.profile_path || "" })),
    runtime: Number(raw.runtime) || 0,
    seasons: Number(raw.number_of_seasons) || 0,
    episodes: Number(raw.number_of_episodes) || 0,
    status: raw.status || "",
    imdb: raw.imdb_id || (raw.external_ids && raw.external_ids.imdb_id) || "",
    trailer: trailer ? { key: trailer.key, name: trailer.name || "预告片" } : null,
    networks: (raw.networks || []).map((n) => n.name),
    networkIds: (raw.networks || []).map((n) => n.id).filter(Boolean),
    companies: (raw.production_companies || []).map((c) => c.name),
    recommendations: ((raw.recommendations && raw.recommendations.results) || [])
      .map((r) => normalizeItem(r, type))
      .filter(Boolean),
    similar: ((raw.similar && raw.similar.results) || []).map((r) => normalizeItem(r, type)).filter(Boolean),
  };
  details.mediaLabel = kindLabel(details);
  details.brands = brandsOf(details).map((b) => b.label);
  details.platforms = platformsOf(details).map((p) => p.label);
  return details;
}

export class Tmdb {
  constructor(key = "", { base = DEFAULT_BASE, secret = "", lang = "zh-CN", transport = null, batchTransport = null } = {}) {
    this.transport = transport;
    this.batchTransport = batchTransport;
    this.key = String(key || "").trim();
    this.base = normalizeBase(base);
    this.secret = String(secret || "").trim();
    this.lang = lang || "zh-CN";
    this.cache = new Map();
    this.active = 0;
    this.maxParallel = 5;
    this.waiters = [];
  }

  get configured() {
    return this.key.length > 0;
  }

  configure({ key, base, secret, lang, transport, batchTransport } = {}) {
    if (transport !== undefined) this.transport = transport;
    if (batchTransport !== undefined) this.batchTransport = batchTransport;
    if (key !== undefined) this.key = String(key || "").trim();
    if (base !== undefined) this.base = normalizeBase(base);
    if (secret !== undefined) this.secret = String(secret || "").trim();
    if (lang !== undefined) this.lang = lang || "zh-CN";
    this.cache.clear();
  }

  async _limited(task) {
    while (this.active >= this.maxParallel) await new Promise((r) => this.waiters.push(r));
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active -= 1;
      const next = this.waiters.shift();
      if (next) next();
    }
  }

  async get(path, params = {}, { ttl = 10 * 60 * 1000, force = false } = {}) {
    if (!this.configured) throw new TmdbError("还没填 TMDB 凭据，点右上角 ⚙️ 配置。", 0);

    const search = new URLSearchParams({ language: this.lang });
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0)) continue;
      search.set(k, Array.isArray(v) ? v.join(",") : String(v));
    }
    const bearer = looksLikeBearer(this.key);
    if (!bearer) search.set("api_key", this.key);

    const url = `${this.base}${path}?${search.toString()}`;
    const hit = this.cache.get(url);
    if (!force && hit && Date.now() - hit.t < ttl) return hit.v;

    const data = await this._limited(async () => {
      if (this.transport) {
        const query = Object.fromEntries(search.entries());
        delete query.api_key;
        return await this.transport(path, query);
      }
      let res;
      try {
        res = await fetch(url, {
          headers: {
            Accept: "application/json",
            ...(bearer ? { Authorization: `Bearer ${this.key}` } : {}),
            ...(this.secret ? { "x-proxy-secret": this.secret } : {}),
          },
        });
      } catch (err) {
        throw new TmdbError(
          `连不上接口地址 ${this.base}：可能被墙、离线，或代理地址填错了。（${err.message}）`,
          0,
        );
      }
      if (!res.ok) {
        let detail = "";
        try {
          detail = (await res.json())?.status_message || "";
        } catch {
          /* ignore */
        }
        const hint = STATUS_HINT[res.status] || `接口返回 HTTP ${res.status}。`;
        // 404 时 TMDB 的原文是英文且没信息量，只用我们自己的中文提示
        const showDetail = detail && res.status !== 404;
        throw new TmdbError(showDetail ? `${hint}（${detail}）` : hint, res.status);
      }
      try {
        return await res.json();
      } catch {
        throw new TmdbError("接口返回了无法解析的内容（可能被网关拦截成 HTML）。", res.status);
      }
    });

    this.cache.set(url, { t: Date.now(), v: data });
    if (this.cache.size > 600) this.cache.delete(this.cache.keys().next().value);
    return data;
  }

  /** 测试连接：能拿到 /configuration 即可 */
  async ping() {
    const t0 = performance.now();
    const data = await this.get("/configuration", {}, { ttl: 0, force: true });
    const ms = Math.round(performance.now() - t0);
    return { ok: Boolean(data?.images), ms };
  }

  async genres() {
    const cached = readGenreCache();
    if (cached) return cached;
    if (!this.pendingGenres) {
      this.pendingGenres = this.fetchGenres().finally(() => { this.pendingGenres = null; });
    }
    return this.pendingGenres;
  }

  async fetchGenres() {
    const [movie, tv] = await Promise.all([
      this.get("/genre/movie/list", {}, { ttl: 7 * 24 * 3600 * 1000 }),
      this.get("/genre/tv/list", {}, { ttl: 7 * 24 * 3600 * 1000 }),
    ]);
    const next = {
      movie: (movie.genres || []).map((g) => ({ id: g.id, name: g.name })),
      tv: (tv.genres || []).map((g) => ({ id: g.id, name: g.name })),
    };
    writeGenreCache(next);
    return next;
  }

  async search(query, { type = "multi", page = 1 } = {}) {
    const q = String(query || "").trim();
    if (!q) return { items: [], page: 1, totalPages: 0, total: 0 };
    // 关键词搜索只支持 multi / movie / tv；anime 之类没有对应接口，退回 multi
    const mode = type === "movie" || type === "tv" ? type : "multi";
    const path = mode === "multi" ? "/search/multi" : `/search/${mode}`;
    const data = await this.get(path, { query: q, page, include_adult: false }, { ttl: 5 * 60 * 1000 });
    const items = (data.results || [])
      .map((r) => {
        const t = r.media_type === "tv" ? "tv" : r.media_type === "movie" ? "movie" : mode;
        if (t !== "movie" && t !== "tv") return null;
        return normalizeItem(r, t);
      })
      .filter(Boolean);
    return { items, page: data.page || page, totalPages: data.total_pages || 0, total: data.total_results || 0 };
  }

  async discover({ type = "movie", genreIds = [], yearFrom = "", yearTo = "", sort = "popularity.desc", page = 1, maxVotes = 0, country = "", lang = "", keyword = "", networks = "" } = {}) {
    const params = { page, include_adult: false, with_genres: genreIds };
    const dateField = type === "tv" ? "first_air_date" : "primary_release_date";
    if (yearFrom) params[`${dateField}.gte`] = `${yearFrom}-01-01`;
    if (yearTo) params[`${dateField}.lte`] = `${yearTo}-12-31`;
    if (country) params.with_origin_country = country;
    if (lang) params.with_original_language = lang;
    if (keyword) params.with_keywords = keyword;
  if (networks) params.with_networks = networks;
    params.sort_by = type === "tv" && sort === "primary_release_date.desc" ? "first_air_date.desc" : sort;
    if (sort === "vote_average.desc") params["vote_count.gte"] = type === "tv" ? 80 : 150;
    if (maxVotes) params["vote_count.lte"] = maxVotes;
    const data = await this.get(`/discover/${type}`, params, { ttl: 5 * 60 * 1000 });
    return {
      items: (data.results || []).map((r) => normalizeItem(r, type)).filter(Boolean),
      page: data.page || page,
      totalPages: data.total_pages || 0,
    };
  }

  async quick(kind, { page = 1 } = {}) {
    if (kind === "trending") {
      const data = await this.get("/trending/all/week", { page });
      return {
        items: (data.results || [])
          .map((r) => normalizeItem(r, r.media_type === "tv" ? "tv" : "movie"))
          .filter(Boolean),
        page: data.page || 1,
        totalPages: data.total_pages || 0,
      };
    }
    if (kind === "top-movie") return this.discover({ type: "movie", sort: "vote_average.desc", page });
    if (kind === "top-tv") return this.discover({ type: "tv", sort: "vote_average.desc", page });
    if (kind === "now-playing") {
      const data = await this.get("/movie/now_playing", { page });
      return {
        items: (data.results || []).map((r) => normalizeItem(r, "movie")).filter(Boolean),
        page: data.page || 1,
        totalPages: data.total_pages || 0,
      };
    }
    throw new TmdbError(`未知快捷入口 ${kind}`);
  }

  async details(type, id) {
    // aggregate_credits 只有剧集支持；混进电影请求里可能被 TMDB 拒绝，所以按类型分开写
    const append =
      type === "tv"
        ? "credits,keywords,recommendations,similar,videos,external_ids,aggregate_credits"
        : "credits,keywords,recommendations,similar,videos,external_ids";

    const load = (extra) =>
      this.get(`/${type}/${id}`, { append_to_response: extra }, { ttl: 60 * 60 * 1000, force: true });

    try {
      return normalizeDetails(await load(append), type);
    } catch (err) {
      // 附加参数被拒时，退化成只取基础信息，至少让详情页和推荐还能用
      if (err.status === 400 || err.status === 422) {
        return normalizeDetails(await load("credits,keywords"), type);
      }
      throw err;
    }
  }

/* ---------------- 批量接口（把多次往返压成一次） ---------------- */

  async _batch(requests) {
    if (!this.batchTransport) throw new TmdbError("没有配置批量通道", 0);
    // 服务端要求路径带 /3 前缀（跟单条转发保持一致）
    // 批量请求原本漏了 language，导致刷片卡片的片名/简介一直是英文
    return this.batchTransport(
      requests.map((r) => ({
        ...r,
        path: `/3${r.path}`,
        query: { language: this.lang, ...(r.query || {}) },
      })),
    );
  }

  /** 批量拉「推荐 / 相似」 */
  async relatedBatch(list) {
    const requests = list.map((x) => ({ path: `/${x.type}/${x.id}/${x.mode || "recommendations"}`, query: { page: 1 } }));
    const results = await this._batch(requests);
    const items = [];
    results.forEach((r, i) => {
      if (!r?.ok) return;
      for (const raw of r.data?.results || []) {
        const item = normalizeItem(raw, list[i].type);
        if (item) items.push(item);
      }
    });
    return items;
  }

  /** 批量做 discover */
  async discoverBatch(list) {
    const requests = list.map(({ type = "movie", genreIds = [], sort = "popularity.desc", page = 1, maxVotes = 0, keyword = "", country = "", lang = "" }) => {
      const query = { page, include_adult: false };
      if (genreIds.length) query.with_genres = genreIds.join(",");
      if (keyword) query.with_keywords = keyword;
      if (country) query.with_origin_country = country;
      if (lang) query.with_original_language = lang;
      query.sort_by = sort;
      if (sort === "vote_average.desc") query["vote_count.gte"] = type === "tv" ? 80 : 150;
      if (maxVotes) query["vote_count.lte"] = maxVotes;
      return { path: `/discover/${type}`, query };
    });

    const results = await this._batch(requests);
    const items = [];
    results.forEach((r, i) => {
      if (!r?.ok) return;
      for (const raw of r.data?.results || []) {
        const item = normalizeItem(raw, list[i].type);
        if (item) items.push(item);
      }
    });
    return items;
  }

  /** 批量拉详情（推荐精算用），返回与入参同序的数组，失败位置是 null */
  async detailsBatch(list) {
    const requests = list.map(({ type, id }) => ({
      path: `/${type}/${id}`,
      query: {
        append_to_response:
          type === "tv"
            ? "credits,keywords,recommendations,similar,videos,external_ids,aggregate_credits"
            : "credits,keywords,recommendations,similar,videos,external_ids",
      },
    }));

    const results = await this._batch(requests);
    return results.map((r, i) => {
      if (!r?.ok || !r.data) return null;
      try {
        return normalizeDetails(r.data, list[i].type);
      } catch {
        return null;
      }
    });
  }

  async related(type, id, mode = "recommendations", page = 1) {
    const data = await this.get(`/${type}/${id}/${mode}`, { page }, { ttl: 30 * 60 * 1000 });
    return {
      items: (data.results || []).map((r) => normalizeItem(r, type)).filter(Boolean),
      page: data.page || page,
      totalPages: data.total_pages || 0,
    };
  }

  async searchPerson(query) {
    const q = String(query || "").trim();
    if (!q) return [];
    const data = await this.get("/search/person", { query: q, include_adult: false });
    return (data.results || []).slice(0, 6).map((p) => ({
      id: p.id,
      name: p.name,
      profile: p.profile_path || "",
      dept: p.known_for_department || "",
      knownFor: (p.known_for || []).map((k) => k.title || k.name).filter(Boolean).slice(0, 3),
    }));
  }

  async person(id) {
    const data = await this.get(`/person/${id}`, {}, { ttl: 60 * 60 * 1000 });
    return {
      id: data.id,
      name: data.name || "",
      profile: data.profile_path || "",
      dept: data.known_for_department || "",
      birthday: data.birthday || "",
      place: data.place_of_birth || "",
      bio: data.biography || "",
    };
  }

  async personCredits(personId) {
    const data = await this.get(`/person/${personId}/combined_credits`, {}, { ttl: 30 * 60 * 1000 });
    const all = (data.cast || [])
      .map((r) => normalizeItem(r, r.media_type === "tv" ? "tv" : "movie"))
      .filter(Boolean)
      .sort((a, b) => b.popularity - a.popularity);
    const seen = new Set();
    const items = [];
    for (const item of all) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      items.push(item);
      if (items.length >= 60) break;
    }
    return items;
  }
}

function readGenreCache() {
  try {
    const raw = JSON.parse(localStorage.getItem("cinelog.genres.v2") || "null");
    if (!raw || Date.now() - (raw.t || 0) > 7 * 24 * 3600 * 1000) return null;
    if (!Array.isArray(raw.movie) || !Array.isArray(raw.tv)) return null;
    return raw;
  } catch {
    return null;
  }
}

function writeGenreCache(next) {
  try {
    localStorage.setItem("cinelog.genres.v2", JSON.stringify({ t: Date.now(), ...next }));
  } catch {
    /* ignore */
  }
}
