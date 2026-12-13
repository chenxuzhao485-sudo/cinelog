/* AniList 数据源：细分标签浏览用
 *
 * 为什么不用 TMDB 的关键词：TMDB 的标签是网友零散打的，覆盖很差
 * （比如「亲吻姐姐」根本没有 sister 关键词）。
 * AniList 有带权重的正式标签，覆盖好得多，而且免费、无需 key。
 *
 * 注意一个坑：AniList 同时传 sort 和 tag_in 时，标签过滤会失效，
 * 所以这里不带 sort 请求，取多页后在本地排序。
 */

const ENDPOINT = "https://graphql.anilist.co";
const CACHE_KEY = "cinelog.anilist.v3"; // v3：取样页变化 + 收紧 TMDB 匹配
const TTL = 12 * 60 * 60 * 1000;
const PER_PAGE = 20;

/** 我们的标签 → AniList 标签名 */
export const ANILIST_TAGS = {
  // 题材
  romcom: ["Love Triangle"],
  youth: ["Coming of Age", "School"],
  harem: ["Female Harem", "Male Harem"],
  imouto: ["Incest", "Twins"],
  isekai: ["Isekai", "Reverse Isekai"],
  mecha: ["Real Robot", "Super Robot"],
  sports: ["Basketball", "Football", "Volleyball"],
  healing: ["Iyashikei", "Cute Girls Doing Cute Things"],
  yuri: ["Yuri"],
  idol: ["Idol"],
  battle: ["Martial Arts", "Super Power", "Battle Royale"],
  mystery: ["Detective", "Conspiracy"],
  scifi: ["Space Opera", "Cyberpunk"],
  fantasy: ["Magic", "Mythology", "Dungeon"],
  apocalypse: ["Post-Apocalyptic", "Dystopian"],
  history: ["Historical", "Ancient China"],
  tearjerker: ["Tragedy", "Revenge"],
  gore: ["Gore"],
  timeloop: ["Time Loop", "Time Manipulation"],
  // 受众
  shounen: ["Shounen"],
  seinen: ["Seinen"],
  shoujo: ["Shoujo"],
};

const QUERY = `
query ($tag: String, $page: Int, $perPage: Int, $from: FuzzyDateInt, $to: FuzzyDateInt) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { total currentPage lastPage hasNextPage }
    media(type: ANIME, tag_in: [$tag], isAdult: false, startDate_greater: $from, startDate_lesser: $to) {
      id
      title { romaji english native }
      format
      seasonYear
      averageScore
      popularity
      coverImage { extraLarge large }
      description(asHtml: false)
      genres
    }
  }
}`;

const memory = new Map();

function readDisk() {
  try {
    return JSON.parse(localStorage.getItem(CACHE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

let disk = readDisk();
let flushTimer = 0;

function flush() {
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    flushTimer = 0;
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(disk));
    } catch {
      disk = {};
    }
  }, 600);
}

export class AniListError extends Error {}

/** 排序：popularity 热度 / score 评分 / year 最新 */
export function sortPool(items, sort = "popularity") {
  const arr = items.slice();
  if (sort === "year") arr.sort((a, b) => (b.year || 0) - (a.year || 0));
  else if (sort === "score") arr.sort((a, b) => (b.vote || 0) - (a.vote || 0));
  else arr.sort((a, b) => (b.votes || 0) - (a.votes || 0));
  return arr;
}

/** 单页请求 */
async function fetchPage(tag, page, from = null, to = null) {
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({
      query: QUERY,
      variables: {
        tag,
        page,
        perPage: PER_PAGE,
        ...(from ? { from } : {}),
        ...(to ? { to } : {}),
      },
    }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    throw new AniListError(`连不上 AniList：${err.message}`);
  }
  const json = await res.json().catch(() => null);
  if (!res.ok || json?.errors) {
    throw new AniListError(json?.errors?.[0]?.message || `AniList 返回 HTTP ${res.status}`);
  }
  const data = json?.data?.Page;
  if (!data) throw new AniListError("AniList 返回了空数据");
  return data;
}

/** 标签 → 一页卡片（内部先取 3 页汇总，排序后再分页） */
export async function queryTag(tagId, page = 1, { sort = "popularity", poolPages = 3 } = {}) {
  const tags = ANILIST_TAGS[tagId] || [];
  if (!tags.length) throw new AniListError(`标签 ${tagId} 还没配置 AniList 映射`);

  const poolKey = `${tagId}:pool`;
  const now = Date.now();
  let pool = memory.get(poolKey);
  if (!pool || now - pool.t > TTL) {
    const cached = disk[poolKey];
    pool = cached && now - cached.t < TTL ? cached : null;
  }

  if (!pool) {
    const collected = [];
    let total = 0;

    // AniList 的 tag_in 一旦和其他过滤条件（排序/年份）同用就会失效，
    // 只能「只用标签」查询；而这种查询的翻页顺序不是按热度，不同页覆盖不同年代。
    // 所以跨页取样：前几页偏老番，后面的页有新番。
    // 一个中文标签可能对应多个 AniList 标签（如机战 = Real Robot + Super Robot），
    // 每个标签取 3 页，至少覆盖老番和新番两个年代。
    const samplePages = [1, 3, 5];

    // 这几个请求彼此独立，并发发出去；串行时 9 次往返要 4-5 秒
    const jobs = [];
    for (const tag of tags.slice(0, 3)) {
      for (const p of samplePages) jobs.push(fetchPage(tag, p).catch(() => null));
    }
    const pages = await Promise.all(jobs);
    for (const data of pages) {
      if (!data) continue;
      const media = data.media || [];
      for (const m of media) {
        const item = normalize(m);
        if (item) collected.push(item);
      }
      total = Math.max(total, data.pageInfo?.total || 0);
    }
    const seen = new Set();
    const items = [];
    for (const item of collected) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      items.push(item);
    }
    pool = { t: now, v: { items, total } };
    memory.set(poolKey, pool);
    disk[poolKey] = pool;
    const keys = Object.keys(disk);
    if (keys.length > 80) for (const k of keys.slice(0, keys.length - 80)) delete disk[k];
    flush();
  }

  const sorted = sortPool(pool.v.items, sort);
  const pages = Math.max(1, Math.ceil(sorted.length / PER_PAGE));
  const cur = Math.min(Math.max(1, page), pages);
  return {
    items: sorted.slice((cur - 1) * PER_PAGE, cur * PER_PAGE),
    page: cur,
    totalPages: pages,
    total: pool.v.total,
  };
}

/** AniList media → 卡片形状 */
function normalize(m) {
  if (!m?.id) return null;
  const title = m.title?.romaji || m.title?.native || m.title?.english || "未命名";
  const original = m.title?.native || m.title?.english || "";
  return {
    key: `anilist:${m.id}`,
    source: "anilist",
    type: "tv",
    id: m.id,
    anilistId: m.id,
    title,
    original: original !== title ? original : "",
    year: Number(m.seasonYear) || 0,
    poster: m.coverImage?.large || m.coverImage?.extraLarge || "",
    backdrop: "",
    overview: stripHtml(m.description || ""),
    vote: m.averageScore ? Math.round((m.averageScore / 10) * 10) / 10 : 0,
    votes: Number(m.popularity) || 0,
    genreIds: [],
    genres: (m.genres || []).map((g) => ({ id: g, name: g })),
    mediaLabel: "动画",
    format: m.format || "",
  };
}

function stripHtml(html) {
  return String(html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&")
    .replace(/&#039;/g, "'")
    .trim();
}

/** 用 TMDB 补中文标题和海报（按片名搜，命中且年份接近才替换） */
const ZH_CACHE_KEY = "cinelog.zh.v1";

function readZhCache() {
  try {
    return JSON.parse(localStorage.getItem(ZH_CACHE_KEY) || "{}") || {};
  } catch {
    return {};
  }
}

function writeZhCache(map) {
  try {
    const keys = Object.keys(map);
    if (keys.length > 1500) {
      for (const k of keys.slice(0, keys.length - 1500)) delete map[k];
    }
    localStorage.setItem(ZH_CACHE_KEY, JSON.stringify(map));
  } catch {
    /* 存不下就算了 */
  }
}

export async function enrichWithTmdb(items, batch) {
  if (!items?.length) return items;

  // 译名缓存：同一部片只查一次 TMDB，翻页/切换标签都不用重查
  const cache = readZhCache();
  const apply = (item) => {
    const hit = cache[item.key];
    if (!hit) return item;
    return { ...item, title: hit.t || item.title, zhTitle: hit.z || "", tmdbKey: hit.k || item.tmdbKey };
  };

  const pending = items.filter((item) => !cache[item.key]);
  if (pending.length) {
    const requests = pending.map((item) => ({
      path: "/3/search/multi",
      query: { query: item.title, page: 1, language: "zh-CN" },
    }));

    let results = [];
    try {
      results = await batch(requests);
    } catch {
      results = [];
    }

    const norm = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");

    pending.forEach((item, i) => {
      const list = results[i]?.data?.results || [];
      const hit = list.find((r) => r.media_type === "tv" || r.media_type === "movie");
      if (!hit) return;

      const zhTitle = hit.title || hit.name || "";
      const hitYear = Number(String(hit.release_date || hit.first_air_date || "").slice(0, 4)) || 0;
      // 原名一致，或年份相差 ≤2 年，都算可信
      const sameName =
        norm(hit.original_title) === norm(item.title) || norm(hit.original_name) === norm(item.title);
      const nearYear = Boolean(item.year && hitYear && Math.abs(hitYear - item.year) <= 2);
      if (!sameName && !nearYear) return;

      cache[item.key] = {
        t: zhTitle || item.title,
        z: zhTitle && zhTitle !== item.title ? zhTitle : "",
        k: `${hit.media_type === "tv" ? "tv" : "movie"}:${hit.id}`,
      };
    });
    writeZhCache(cache);
  }

  return items.map((item) => {
    const base = apply(item);
    if (base === item) return item;
    return { ...base, poster: base.poster || item.poster };
  });
}

/** 按片名去 TMDB 找对应条目（点卡片看详情时用） */
export async function resolveToTmdb(item, search) {
  if (!item?.title) return null;
  const terms = [item.zhTitle, item.title, item.original].filter(Boolean);
  for (const term of terms) {
    try {
      const res = await search(term);
      const list = (res?.items || []).filter((x) => x.type === "tv" || x.type === "movie");
      if (!list.length) continue;
      const ranked = list
        .map((x) => ({ x, score: item.year && Math.abs((x.year || 0) - item.year) <= 1 ? 1 : 0 }))
        .sort((a, b) => b.score - a.score);
      return ranked[0].x;
    } catch {
      /* 换下一个标题 */
    }
  }
  return null;
}