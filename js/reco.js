/* 推荐算法：纯函数、无 DOM、可在 Node 里单测
 *
 * 口味画像 = 看过的作品按「评分 / 收藏 / 状态」加权后的
 * { 类型, 关键词, 演员, 导演, 年代 } 计数字典。
 * 候选作品与画像做余弦相似度，再和「质量」「小众度」线性混合。
 * 用户要的是"类型 + 演员 + 导演加权、偏小众"，所以：
 *   - 相似度占大头
 *   - 热度是负向的（越大众越扣分），但保留一点点质量分防止全是烂片
 */

import { galaxyOf } from "./kind.js";

export const FEATURE_WEIGHT = {
  genres: 1.0,
  keywords: 0.5,
  people: 0.45, // 演员
  director: 0.8, // 导演/主创
  decade: 0.12,
};

export const BLEND = {
  similarity: 0.84,
  quality: 0.11,
  niche: 0.05,
  dislike: 0.18, // 和「跳过」的东西越像，扣分越多
};

/* 探索机制：一直按相似度推会越推越窄（回音室）。
 * 每批留一部分名额给"和你平时不一样"的片子：
 *   - 候选来自你几乎没看过的类型
 *   - 打分不再看相似度，而是看「新鲜度 + 质量 + 小众」
 */
export const EXPLORE = {
  ratio: 1 / 6, // 一批里约六分之一是探索位（原来是 1/3，跑偏太明显）
  blend: { quality: 0.45, novelty: 0.35, niche: 0.2 },
  maxBatchVotes: 8000, // 探索位也别推超级爆款
};

/** 单条记录的权重：高评分更重，收藏加成，想看只算半个信号 */
export function entryWeight(entry) {
  const rating = Number(entry?.rating) || 0;
  if (entry?.status === "skipped") return -0.75;
  // 0 表示未评分。小数评分在相邻档位之间插值。
  const weights = [0.65,-2,-1.5,-1,-0.6,0,0.3,0.8,1.3,1.65,2];
  const r = rating > 0 ? Math.max(1, Math.min(10, rating)) : 0;
  const base = weights[Math.floor(r)] + (r % 1) * (weights[Math.ceil(r)] - weights[Math.floor(r)]);
  if (base <= 0) return base;
  const fav = entry?.favorite ? 1.3 : 1;
  const state = entry?.status === "watched" ? 1 : 0.5;
  return base * fav * state;
}

function add(map, key, delta) {
  if (key === undefined || key === null || key === "") return;
  const k = String(key);
  map.set(k, (map.get(k) || 0) + delta);
}

export function buildTaste(entries, { kind = "all", now = Date.now() } = {}) {
  const taste = {
    genres: new Map(),
    keywords: new Map(),
    people: new Map(),
    director: new Map(),
    decade: new Map(),
    dislike: new Map(), // 「跳过」的东西单独建一份负向画像
    samples: 0,
    positive: 0,
    negativeMass: 0,
    avgRating: 0,
  };
  let ratingSum = 0;
  let rated = 0;

  const signals = [];
  let mass = 0, recent = 0;
  for (const entry of entries || []) {
    const f = entry?.features;
    if (!f) continue;

    // 按刷片范围过滤：电影只看电影样本，剧集只看剧集，动漫只看动画
    if (kind !== "all" && galaxyOf(entry) !== kind) continue;

    if (entry.status !== "skipped") {
      taste.samples++;
      if (entry.rating > 0) { ratingSum += Number(entry.rating); rated++; }
    }
    const weight = entryWeight(entry);
    // 后台补全资料也会改 updatedAt，不能据此推断最近看过。
    const at = Number(entry.watchedAt || entry.addedAt);
    const decay = at > 0 ? 2 ** (-Math.max(0,now-at) / (30*86400000)) : 0;
    if (weight < 0) {
      const strength = -weight * (0.6 + 0.4*decay);
      taste.negativeMass += strength;
      for (const [key,value] of vectorOf(f)) {
        if (!key.startsWith("y:")) add(taste.dislike,key,strength*value);
      }
    } else if (weight > 0) {
      signals.push({f,weight,decay});
      mass += weight;
      recent += weight * decay;
      taste.positive++;
    }
  }
  // 近期最多占四成。近期记录不足时平滑退回长期口味。
  const mix = 0.4 * Math.min(1, recent / 4);
  for (const {f,weight,decay} of signals) {
    const w = weight * (1 - mix + mix * decay * mass / (recent || 1));

    for (const id of f.genres || []) add(taste.genres, id, w * FEATURE_WEIGHT.genres);

    // 关键词与演员按条目数量摊薄，避免长尾压过主线
    const kw = f.keywords || [];
    const kwW = (w * FEATURE_WEIGHT.keywords) / Math.max(1, Math.sqrt(kw.length || 1));
    for (const id of kw) add(taste.keywords, id, kwW);

    const people = f.people || [];
    const peopleW = (w * FEATURE_WEIGHT.people) / Math.max(1, Math.sqrt(people.length || 1));
    for (const id of people) add(taste.people, id, peopleW);

    for (const id of f.director || []) add(taste.director, id, w * FEATURE_WEIGHT.director);
    if (f.decade) add(taste.decade, f.decade, w * FEATURE_WEIGHT.decade);

  }

  taste.avgRating = rated ? Math.round((ratingSum / rated) * 10) / 10 : 0;
  return taste;
}

export function topGenres(taste, limit = 3) {
  return [...(taste?.genres || new Map()).entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id, weight]) => ({ id: Number(id), weight }));
}

export function vectorOf(features) {
  const v = new Map();
  if (!features) return v;
  for (const id of features.genres || []) add(v, `g:${id}`, FEATURE_WEIGHT.genres);
  for (const id of features.keywords || []) add(v, `k:${id}`, FEATURE_WEIGHT.keywords);
  for (const id of features.people || []) add(v, `p:${id}`, FEATURE_WEIGHT.people);
  for (const id of features.director || []) add(v, `d:${id}`, FEATURE_WEIGHT.director);
  if (features.decade) add(v, `y:${features.decade}`, FEATURE_WEIGHT.decade);
  return v;
}

export function tasteVector(taste) {
  const v = new Map();
  if (!taste) return v;
  for (const [id, w] of taste.genres) add(v, `g:${id}`, w);
  for (const [id, w] of taste.keywords) add(v, `k:${id}`, w);
  for (const [id, w] of taste.people) add(v, `p:${id}`, w);
  for (const [id, w] of taste.director) add(v, `d:${id}`, w);
  for (const [id, w] of taste.decade) add(v, `y:${id}`, w);
  return v;
}

export function dot(a, b) {
  let sum = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const [k, v] of small) {
    const w = big.get(k);
    if (w) sum += v * w;
  }
  return sum;
}

export function norm(v) {
  let sum = 0;
  for (const x of v.values()) sum += x * x;
  return Math.sqrt(sum) || 1;
}

export function cosine(a, b) {
  if (!a.size || !b.size) return 0;
  return dot(a, b) / (norm(a) * norm(b));
}

const qualityOf = (item) => Math.min(1, Math.max(0, (Number(item?.vote) || 0) / 10));

/** 小众度：票数越少越高（30 票 ≈ 1，2 万票 ≈ 0.1） */
export function nicheOf(item) {
  const votes = Math.max(0, Number(item?.votes) || 0);
  const scaled = (Math.log10(votes + 1) - 1.5) / 2.6;
  return Math.min(1, Math.max(0, 1 - scaled));
}

function finalScore(similarity, item, dislikeSim = 0) {
  const score =
    BLEND.similarity * similarity +
    BLEND.quality * qualityOf(item) +
    BLEND.niche * nicheOf(item) -
    BLEND.dislike * dislikeSim;
  return {
    score: Math.round(score * 10000) / 10000,
    similarity: Math.round(similarity * 1000) / 1000,
    dislike: Math.round(dislikeSim * 1000) / 1000,
    niche: Math.round(nicheOf(item) * 1000) / 1000,
  };
}

/** 和「跳过过的东西」有多像（0~1），用于扣分 */
export function dislikeSimilarity(vector, taste) {
  const dislike = taste?.dislike;
  if (!dislike || !dislike.size) return 0;
  return cosine(vector, dislike) * Math.min(1, (taste.negativeMass ?? 2) / 2);
}

/** 第一阶段：只有列表页的类型信息，用来粗筛候选 */
export function lightScore(item, taste, tasteVec = tasteVector(taste)) {
  const v = new Map();
  for (const id of item?.genreIds || []) add(v, `g:${id}`, FEATURE_WEIGHT.genres);
  return finalScore(cosine(v, tasteVec), item, dislikeSimilarity(v, taste));
}

/** 第二阶段：拿到详情（关键词 / 演员 / 导演）后的完整打分 */
export function fullScore(features, item, taste, tasteVec = tasteVector(taste)) {
  const v = vectorOf(features);
  return finalScore(cosine(v, tasteVec), item, dislikeSimilarity(v, taste));
}

/** 推荐理由（给用户看的一句话几条） */
export function explain(features, taste, names = {}, limit = 3) {
  if (!features) return [];
  const out = [];
  const genreName = (id) => names.genres?.[id] ?? names.genres?.[String(id)];
  const personName = (id) => names.people?.[id] ?? names.people?.[String(id)];
  const kwName = (id) => names.keywords?.[id] ?? names.keywords?.[String(id)];

  const pickTop = (ids, weightMap, n = 2) =>
    (ids || [])
      .filter((id) => weightMap.has(String(id)))
      .sort((a, b) => (weightMap.get(String(b)) || 0) - (weightMap.get(String(a)) || 0))
      .slice(0, n);

  const genres = pickTop(features.genres, taste.genres).map(genreName).filter(Boolean);
  if (genres.length) out.push(`同类型 · ${genres.join(" / ")}`);

  const people = pickTop(features.people, taste.people).map(personName).filter(Boolean);
  if (people.length) out.push(`熟面孔 · ${people.slice(0, 2).join("、")}`);

  const directors = (features.director || [])
    .filter((id) => taste.director.has(String(id)))
    .map(personName)
    .filter(Boolean);
  if (directors.length) out.push(`同主创 · ${directors.slice(0, 2).join("、")}`);

  const keywords = pickTop(features.keywords, taste.keywords).map(kwName).filter(Boolean);
  if (keywords.length && out.length < limit) out.push(`关键词 · ${keywords.slice(0, 2).join("、")}`);

  if (out.length < limit && features.decade && taste.decade.has(features.decade)) {
    out.push(`同年代 · ${features.decade}`);
  }
  return out.slice(0, limit);
}

/** 各类型在口味画像里的占比（0~1） */
export function genreCoverage(taste) {
  const out = new Map();
  let total = 0;
  for (const w of (taste?.genres || new Map()).values()) total += w;
  if (!total) return out;
  for (const [id, w] of taste.genres) out.set(String(id), w / total);
  return out;
}

/** 挑出「最陌生」的几个类型：覆盖度越低越优先，同档里随机，避免每次都同一个 */
export function pickExploreGenres(taste, allGenres, { count = 2, exclude = [], rng = Math.random } = {}) {
  const coverage = genreCoverage(taste);
  const blocked = new Set((exclude || []).map(String));
  const pool = (allGenres || [])
    .filter((g) => g && g.id && !blocked.has(String(g.id)))
    .map((g) => ({ id: Number(g.id), name: g.name, coverage: coverage.get(String(g.id)) || 0 }));
  if (!pool.length) return [];

  const coldest = Math.min(...pool.map((g) => g.coverage));
  const firstBucket = pool.filter((g) => g.coverage <= coldest + 1e-9).sort(() => rng() - 0.5);
  const rest = pool.filter((g) => g.coverage > coldest + 1e-9).sort((a, b) => a.coverage - b.coverage);

  const picked = [];
  for (const g of [...firstBucket, ...rest]) {
    if (picked.length >= count) break;
    if (picked.some((x) => x.id === g.id)) continue;
    picked.push(g);
  }
  return picked;
}

/** 探索位打分：新鲜度（1 - 相似度）为主，再叠质量和口碑 */
export function exploreScore(item, taste, tasteVec = tasteVector(taste)) {
  const v = new Map();
  for (const id of item?.genreIds || []) add(v, `g:${id}`, FEATURE_WEIGHT.genres);
  const similarity = cosine(v, tasteVec);
  const novelty = 1 - similarity;
  const dislikeSim = dislikeSimilarity(v, taste);
  const raw =
    EXPLORE.blend.quality * qualityOf(item) +
    EXPLORE.blend.novelty * novelty +
    EXPLORE.blend.niche * nicheOf(item) -
    0.3 * dislikeSim; // 探索也别推你明确跳过过的那一类
  return {
    score: Math.round(raw * 10000) / 10000,
    similarity: Math.round(similarity * 1000) / 1000,
    novelty: Math.round(novelty * 1000) / 1000,
    dislike: Math.round(dislikeSim * 1000) / 1000,
    niche: Math.round(nicheOf(item) * 1000) / 1000,
  };
}
/* ---------------- 口味标签（方案 B：权重，不硬筛） ----------------
 * 用户多选标签后，把标签对应的类型 / 关键词加进口味画像，
 * 只影响打分，不会把别的片排除掉。
 */

export const TAG_GROUPS = {
  anime: [
    { id: "romcom", label: "恋爱喜剧", genres: [16, 10749], keywords: ["romantic comedy", "love triangle", "romance"] },
    { id: "youth", label: "青春", genres: [16, 18], keywords: ["coming of age", "high school", "school", "teenager"] },
    { id: "harem", label: "后宫", genres: [16], keywords: ["harem"] },
    { id: "imouto", label: "妹妹", genres: [16], keywords: ["imouto", "sister", "siblings"] },
    { id: "isekai", label: "异世界", genres: [16, 14], keywords: ["isekai", "another world", "parallel world"] },
    { id: "mecha", label: "机战", genres: [16, 878], keywords: ["mecha", "robot", "giant robot"] },
    { id: "sports", label: "运动", genres: [16], keywords: ["sports", "basketball", "baseball", "football", "volleyball"] },
    { id: "healing", label: "治愈日常", genres: [16], keywords: ["slice of life", "iyashikei", "everyday life"] },
    { id: "yuri", label: "百合", genres: [16], keywords: ["yuri", "girls love"] },
    { id: "idol", label: "偶像", genres: [16], keywords: ["idol", "band", "music"] },
  ],
  movie: [
    { id: "mystery", label: "悬疑", genres: [9648, 53], keywords: ["mystery", "twist", "detective"] },
    { id: "crime", label: "犯罪", genres: [80], keywords: ["crime", "mafia", "heist"] },
    { id: "scifi", label: "科幻", genres: [878], keywords: ["space", "future", "artificial intelligence", "time travel"] },
    { id: "war", label: "战争", genres: [10752], keywords: ["war", "world war"] },
    { id: "biography", label: "传记", genres: [36], keywords: ["biography", "based on true story"] },
    { id: "music", label: "音乐", genres: [10402], keywords: ["music", "musician", "concert"] },
  ],
  tv: [
    { id: "workplace", label: "职场", genres: [18], keywords: ["office", "workplace", "business"] },
    { id: "family", label: "家庭", genres: [10751], keywords: ["family", "parenthood"] },
    { id: "medical", label: "医疗", genres: [18], keywords: ["hospital", "doctor", "medical"] },
    { id: "legal", label: "法律", genres: [18], keywords: ["lawyer", "court", "trial"] },
    { id: "history", label: "历史", genres: [36, 10768], keywords: ["history", "historical", "period drama"] },
  ],
};

/** 当前范围可用的标签；「全部」时给动漫 + 电影的常用组合 */
export function tagsForKind(kind) {
  if (kind === "anime") return TAG_GROUPS.anime;
  if (kind === "movie") return TAG_GROUPS.movie;
  if (kind === "tv") return TAG_GROUPS.tv;
  return [...TAG_GROUPS.anime.slice(0, 6), ...TAG_GROUPS.movie.slice(0, 4)];
}

/** 把选中的标签折算成画像权重（只加分，不排除） */
export function applyTagBoost(taste, tagIds, entries) {
  if (!taste || !tagIds?.length) return taste;
  const all = [...TAG_GROUPS.anime, ...TAG_GROUPS.movie, ...TAG_GROUPS.tv];
  const chosen = all.filter((t) => tagIds.includes(t.id));
  if (!chosen.length) return taste;

  // 用自己片库里的关键词名建 名字→id 索引，避免依赖 TMDB 关键词表
  const nameToId = new Map();
  for (const entry of entries || []) {
    const f = entry?.features;
    if (!f) continue;
    (f.keywords || []).forEach((id, i) => {
      const name = f.keywordNames?.[i];
      if (name) nameToId.set(String(name).toLowerCase(), id);
    });
  }

  for (const tag of chosen) {
    for (const gid of tag.genres || []) add(taste.genres, gid, 6);
    for (const kw of tag.keywords || []) {
      for (const [name, id] of nameToId) {
        if (name.includes(kw)) add(taste.keywords, id, 3);
      }
    }
  }
  return taste;
}

/** 贪心多样化：同类型重复扣分，让一批推荐别全是同一个味道 */
export function diverseSelect(scored, { limit = 8, penalty = 0.25 } = {}) {
  const pool = scored.slice().sort((a, b) => b.score - a.score);
  const picked = [];
  const chosen = new Map();

  while (picked.length < limit && pool.length) {
    let bestIndex = 0;
    let bestValue = -Infinity;
    for (let i = 0; i < pool.length; i += 1) {
      const cand = pool[i];
      const genres = cand.features?.genres || cand.genreIds || [];
      const overlap = genres.reduce((s, g) => s + (chosen.get(String(g)) || 0), 0);
      const value = cand.score - penalty * (overlap / Math.max(1, genres.length));
      if (value > bestValue) {
        bestValue = value;
        bestIndex = i;
      }
    }
    const [winner] = pool.splice(bestIndex, 1);
    picked.push(winner);
    for (const g of winner.features?.genres || winner.genreIds || []) {
      chosen.set(String(g), (chosen.get(String(g)) || 0) + 1);
    }
  }
  return picked;
}

export function dedupe(candidates) {
  const seen = new Set();
  const out = [];
  for (const c of candidates) {
    const key = c?.key || (c?.id ? `${c.type}:${c.id}` : "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push({ ...c, key });
  }
  return out;
}
