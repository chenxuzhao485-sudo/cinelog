/* AniList 数据源：细分标签浏览用
 *
 * 为什么不用 TMDB 的关键词：TMDB 的标签是网友零散打的，覆盖很差
 * （比如「亲吻姐姐」根本没有 sister 关键词）。
 * AniList 有带权重的正式标签，覆盖好得多，而且免费、无需 key。
 *
 * 这里的条目是「AniList 原生数据」，不依赖 TMDB：
 * 卡片直接用它们的封面和评分；点进详情时再按片名去 TMDB 找。
 */

const ENDPOINT = "https://graphql.anilist.co";
const CACHE_KEY = "cinelog.anilist.v1";
const TTL = 12 * 60 * 60 * 1000;

/** 我们的标签 → AniList 标签名（AniList 更细，一个中文标签可能对应多个） */
export const ANILIST_TAGS = {
  romcom: ["Romantic Comedy", "Love Triangle"],
  youth: ["Coming of Age", "School"],
  harem: ["Female Harem", "Male Harem"],
  imouto: ["Incest", "Twins"],
  isekai: ["Isekai"],
  mecha: ["Mecha", "Real Robot"],
  sports: ["Sports"],
  healing: ["Iyashikei", "Slice of Life"],
  yuri: ["Yuri"],
  idol: ["Idol"],
  mystery: ["Mystery", "Detective"],
  crime: ["Crime", "Mafia"],
  scifi: ["Space", "Artificial Intelligence"],
  war: ["War"],
  biography: ["Biography"],
  workplace: ["Work"],
  medical: ["Medicine"],
  legal: ["Law"],
  history: ["Historical"],
};

const QUERY = `
query ($tag: String, $page: Int, $perPage: Int) {
  Page(page: $page, perPage: $perPage) {
    pageInfo { total currentPage lastPage hasNextPage }
    media(type: ANIME, tag_in: [$tag], isAdult: false) {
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
const inflight = new Map();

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

/** 标签 → 原始 AniList 结果（带缓存） */
export async function queryTag(tagId, page = 1) {
  const tags = ANILIST_TAGS[tagId];
  if (!tags?.length) throw new AniListError(`标签 ${tagId} 还没配置 AniList 映射`);

  const key = `${tagId}:${page}`;
  const now = Date.now();

  const mem = memory.get(key);
  if (mem && now - mem.t < TTL) return mem.v;
  const cached = disk[key];
  if (cached && now - cached.t < TTL) {
    memory.set(key, cached);
    return cached.v;
  }
  if (inflight.has(key)) return inflight.get(key);

  const task = (async () => {
    let res;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ query: QUERY, variables: { tag: tags[0], page, perPage: 20 } }),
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

    const items = (data.media || [])
      .map(normalize)
      .filter(Boolean)
      .sort((a, b) => (b.votes || 0) - (a.votes || 0));
    const value = {
      items,
      page: data.pageInfo?.currentPage || page,
      totalPages: Math.min(100, data.pageInfo?.lastPage || 1),
      total: data.pageInfo?.total || items.length,
    };

    const entry = { t: Date.now(), v: value };
    memory.set(key, entry);
    disk[key] = entry;
    const keys = Object.keys(disk);
    if (keys.length > 120) for (const k of keys.slice(0, keys.length - 120)) delete disk[k];
    flush();
    return value;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    inflight.delete(key);
  }
}

/** AniList media → 我们的卡片形状 */
function normalize(m) {
  if (!m?.id) return null;
  const title = m.title?.romaji || m.title?.native || m.title?.english || "未命名";
  const original = m.title?.native || m.title?.english || "";
  return {
    key: `anilist:${m.id}`,
    source: "anilist",
    type: "tv", // 统一按剧集展示，避免卡片标签混乱
    id: m.id,
    anilistId: m.id,
    title,
    original: original !== title ? original : "",
    year: Number(m.seasonYear) || 0,
    poster: m.coverImage?.extraLarge || m.coverImage?.large || "",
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

/** 按片名去 TMDB 找对应条目（详情页用） */
export async function resolveToTmdb(item, search) {
  if (!item?.title) return null;
  const tries = [item.title, item.original].filter(Boolean);
  for (const term of tries) {
    try {
      const res = await search(term);
      const list = (res?.items || []).filter((x) => x.type === "tv" || x.type === "movie");
      if (!list.length) continue;
      // 优先年份接近的
      const ranked = list
        .map((x) => ({ x, score: (item.year && Math.abs((x.year || 0) - item.year) <= 1 ? 1 : 0) }))
        .sort((a, b) => b.score - a.score);
      return ranked[0].x;
    } catch {
      /* 换下一个标题 */
    }
  }
  return null;
}
