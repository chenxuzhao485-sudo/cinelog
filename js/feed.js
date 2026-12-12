/* 刷片引擎：无限流的核心
 *
 * 职责：
 *   1. 根据当前口味画像（看过的片子）生成候选池
 *   2. 粗筛（只有类型）→ 精算（拉详情，算关键词/演员/导演）
 *   3. 多样化挑选，产出可直接渲染的卡片
 *   4. 记住"已经刷过的"，保证不重复
 */

import { buildTaste, dedupe, diverseSelect, explain, fullScore, lightScore, topGenres } from "./reco.js";
import { featuresOf } from "./store.js";

const DETAIL_TTL = 60 * 60 * 1000;

export class FeedEngine {
  constructor({ tmdb, store }) {
    this.tmdb = tmdb;
    this.store = store;
    this.shown = new Set();
    this.detailsCache = new Map(); // key -> {t, details}
    this.busy = false;
  }

  reset() {
    this.shown.clear();
  }

  /** 生成一批卡片；失败时不抛错，返回已拿到的部分 */
  async fill(limit = 6) {
    if (this.busy) return [];
    this.busy = true;
    this.lastError = "";
    try {
      const taste = buildTaste(this.store.tastingEntries());
      const genreIds = (await this.safe(() => this.tmdb.genres(), null)) || { movie: [], tv: [] };
      const genreName = Object.fromEntries([...genreIds.movie, ...genreIds.tv].map((g) => [g.id, g.name]));
      const names = buildNamesIndex(this.store.all(), genreName);

      const candidates = await this.collect(taste);
      if (!candidates.length) return [];

      this.taste = taste;
      this.names = names;

      // 粗筛：类型相似度 + 质量
      const coarse = candidates
        .map((item) => ({ item, ...lightScore(item, taste) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(24, limit * 3));

      // 精算：拉详情，补上关键词 / 演员 / 导演
      const refined = [];
      for (const entry of coarse) {
        const details = await this.safe(() => this.detailsOf(entry.item.type, entry.item.id), null);
        if (!details) continue;
        const features = featuresOf(details);
        const scored = fullScore(features, { ...entry.item, ...details }, taste);
        const reasons = explain(features, taste, names, 3);
        refined.push({
          item: { ...entry.item, ...details },
          details,
          features,
          reasons,
          score: scored.score,
          similarity: scored.similarity,
        });
      }

      const picked = diverseSelect(refined, { limit });
      for (const card of picked) this.shown.add(card.item.key);
      return picked;
    } finally {
      this.busy = false;
    }
  }

  async detailsOf(type, id) {
    const key = `${type}:${id}`;
    const hit = this.detailsCache.get(key);
    if (hit && Date.now() - hit.t < DETAIL_TTL) return hit.details;
    const details = await this.tmdb.details(type, id);
    this.detailsCache.set(key, { t: Date.now(), details });
    return details;
  }

  /** 候选池：冷启动走榜单；有口味则「相似推荐 + 类型发现」双管齐下 */
  async collect(taste) {
    const exclude = new Set(this.shown);
    for (const entry of this.store.all()) exclude.add(entry.key);

    const buckets = [];

    if (!taste.samples) {
      const trending = await this.safe(() => this.tmdb.quick("trending"), { items: [] });
      const topMovie = await this.safe(() => this.tmdb.discover({ type: "movie", sort: "vote_average.desc" }), {
        items: [],
      });
      const topTv = await this.safe(() => this.tmdb.discover({ type: "tv", sort: "vote_average.desc" }), {
        items: [],
      });
      buckets.push(...trending.items, ...topMovie.items, ...topTv.items);
    } else {
      // 1) 从看过的片子里随机挑 3 部当种子，拉 TMDB 的相似推荐
      const seeds = pickSeeds(this.store.tastingEntries(), 3);
      for (const [index, seed] of seeds.entries()) {
        const recs = await this.safe(() => this.tmdb.related(seed.type, seed.id, "recommendations"), { items: [] });
        buckets.push(...recs.items);
        if (index === 0) {
          const sim = await this.safe(() => this.tmdb.related(seed.type, seed.id, "similar"), { items: [] });
          buckets.push(...sim.items);
        }
      }

      // 2) 按口味前 3 的类型做发现，压低热度找小众
      const top = topGenres(taste, 3);
      for (const g of top) {
        const movie = await this.safe(
          () => this.tmdb.discover({ type: "movie", genreIds: [g.id], sort: "vote_average.desc", maxVotes: 2500 }),
          { items: [] },
        );
        buckets.push(...movie.items);
        const tv = await this.safe(
          () => this.tmdb.discover({ type: "tv", genreIds: [g.id], sort: "vote_average.desc", maxVotes: 2500 }),
          { items: [] },
        );
        buckets.push(...tv.items);
      }
    }

    return dedupe(
      buckets.filter((item) => {
        if (!item || !item.key) return false;
        if (exclude.has(item.key)) return false;
        if ((item.votes || 0) < 20) return false; // 过滤没人看过的条目
        if ((item.vote || 0) > 0 && item.vote < 5.8) return false; // 过滤烂片
        return true;
      }),
    );
  }

  async safe(fn, fallback) {
    try {
      return await fn();
    } catch (err) {
      const message = err?.message || String(err);
      this.lastError = this.lastError || message; // 保留第一个错误，通常是根因
      console.warn("[feed]", message);
      return fallback;
    }
  }
}

/** 从看过的片子里挑种子：评分高的更容易被选中 */
function pickSeeds(entries, count) {
  const pool = entries.filter((e) => e.status === "watched" && e.features);
  if (!pool.length) return [];
  const weighted = pool.map((entry) => ({ entry, w: (entry.rating || 7) + (entry.favorite ? 3 : 0) }));
  const picked = [];
  const used = new Set();
  while (picked.length < count && used.size < weighted.length) {
    const total = weighted.reduce((s, x) => (used.has(x.entry.key) ? s : s + x.w), 0);
    let r = Math.random() * total;
    for (const x of weighted) {
      if (used.has(x.entry.key)) continue;
      r -= x.w;
      if (r <= 0) {
        used.add(x.entry.key);
        picked.push(x.entry);
        break;
      }
    }
  }
  return picked;
}

/** 把片库里存下的名字拼成 id→名字 索引，供推荐理由使用 */
function buildNamesIndex(entries, genreNames = {}) {
  const names = { genres: { ...genreNames }, people: {}, keywords: {} };
  for (const entry of entries) {
    const f = entry.features;
    if (!f) continue;
    (f.people || []).forEach((id, i) => {
      const name = f.peopleNames?.[i];
      if (name) names.people[id] = name;
    });
    (f.keywords || []).forEach((id, i) => {
      const name = f.keywordNames?.[i];
      if (name) names.keywords[id] = name;
    });
    (f.director || []).forEach((id, i) => {
      const name = f.directorNames?.[i];
      if (name) names.people[id] = name;
    });
  }
  return names;
}
