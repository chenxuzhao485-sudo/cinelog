/* 推荐算法：纯函数、无 DOM、可在 Node 里单测
 *
 * 口味画像 = 看过的作品按「评分 / 收藏 / 状态」加权后的
 * { 类型, 关键词, 演员, 导演, 年代 } 计数字典。
 * 候选作品与画像做余弦相似度，再和「质量」「小众度」线性混合。
 * 用户要的是"类型 + 演员 + 导演加权、偏小众"，所以：
 *   - 相似度占大头
 *   - 热度是负向的（越大众越扣分），但保留一点点质量分防止全是烂片
 */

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
};

/** 单条记录的权重：高评分更重，收藏加成，想看只算半个信号 */
export function entryWeight(entry) {
  const rating = Number(entry?.rating) || 0;
  const base = rating > 0 ? 0.4 + rating / 12 : 1.0; // 10 分 → 1.23
  const fav = entry?.favorite ? 1.3 : 1;
  const state = entry?.status === "watched" ? 1 : 0.5;
  return base * fav * state;
}

function add(map, key, delta) {
  if (key === undefined || key === null || key === "") return;
  const k = String(key);
  map.set(k, (map.get(k) || 0) + delta);
}

export function buildTaste(entries) {
  const taste = {
    genres: new Map(),
    keywords: new Map(),
    people: new Map(),
    director: new Map(),
    decade: new Map(),
    samples: 0,
    avgRating: 0,
  };
  let ratingSum = 0;
  let rated = 0;

  for (const entry of entries || []) {
    const f = entry?.features;
    if (!f) continue;
    const w = entryWeight(entry);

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

    taste.samples += 1;
    if (entry.rating > 0) {
      ratingSum += entry.rating;
      rated += 1;
    }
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

function finalScore(similarity, item) {
  const score =
    BLEND.similarity * similarity + BLEND.quality * qualityOf(item) + BLEND.niche * nicheOf(item);
  return {
    score: Math.round(score * 10000) / 10000,
    similarity: Math.round(similarity * 1000) / 1000,
    niche: Math.round(nicheOf(item) * 1000) / 1000,
  };
}

/** 第一阶段：只有列表页的类型信息，用来粗筛候选 */
export function lightScore(item, taste, tasteVec = tasteVector(taste)) {
  const v = new Map();
  for (const id of item?.genreIds || []) add(v, `g:${id}`, FEATURE_WEIGHT.genres);
  return finalScore(cosine(v, tasteVec), item);
}

/** 第二阶段：拿到详情（关键词 / 演员 / 导演）后的完整打分 */
export function fullScore(features, item, taste, tasteVec = tasteVector(taste)) {
  return finalScore(cosine(vectorOf(features), tasteVec), item);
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
