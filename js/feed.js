/* 刷片引擎：无限流的核心
 *
 * 职责：
 *   1. 根据当前口味画像（看过的片子）生成候选池
 *   2. 粗筛（只有类型）→ 精算（拉详情，算关键词/演员/导演）
 *   3. 多样化挑选，产出可直接渲染的卡片
 *   4. 记住"已经刷过的"，保证不重复
 *
 * 性能要点：
 *   - 候选池的多次请求全部并发（原来是一个个 await，一批要十几秒）
 *   - 详情也并发拉，并发数由 Tmdb 的信号量（5）兜住
 *   - 只对粗筛后的前 N 个拉详情，够一批用就行
 */

import {
  EXPLORE,
  buildTaste,
  dedupe,
  diverseSelect,
  explain,
  exploreScore,
  fullScore,
  lightScore,
  pickExploreGenres,
  topGenres,
} from "./reco.js";
import { featuresOf } from "./store.js";

const DETAIL_TTL = 60 * 60 * 1000;

export class FeedEngine {
  constructor({ tmdb, store }) {
    this.tmdb = tmdb;
    this.store = store;
    this.shown = new Set();
    this.detailsCache = new Map(); // key -> {t, details}
    this.exploredGenres = new Set(); // 最近探索过的类型，避免连着推同一个
    this.allGenres = []; // 全量类型表，供探索选型
    this.onDetails = null; // (key, details) => void，详情到手后通知外部回填
    this.tags = []; // 口味标签（权重方式，不做硬筛选）
    this.busy = false;
    this.kind = "all"; // all | movie | tv | anime
  }

  reset() {
    this.shown.clear();
  }

  /** 设置口味标签（多选），下一批开始生效 */
  setTags(ids) {
    this.tags = Array.isArray(ids) ? ids.slice() : [];
  }

  /** 切换刷片范围；换了范围就当新的一轮，已刷记录清空 */
  setKind(kind) {
    this.kind = ["all", "movie", "tv", "anime"].includes(kind) ? kind : "all";
    this.shown.clear();
  }

  /** 生成一批卡片；失败时不抛错，返回已拿到的部分 */
  /** quick=true：跳过详情，用类型特征直接打分，先把卡片秒出来 */
  async fill(limit = 6, { quick = false } = {}) {
    // 上一次若因请求悬挂没结束，超过 20 秒就强制解锁，否则会永远刷不出东西
    if (this.busy) {
      if (Date.now() - (this.busyAt || 0) < 20000) return [];
      console.warn("[feed] 上一次加载卡住了，强制重来");
      this.busy = false;
    }
    this.busy = true;
    this.busyAt = Date.now();
    this.lastError = "";
    try {
      // 分范围建画像：电影/剧集/动漫各用各的样本；样本太少就退回全部
      let taste = buildTaste(this.store.tastingEntries(), { kind: this.kind });
      if (taste.samples < 3 && this.kind !== "all") {
        taste = buildTaste(this.store.tastingEntries(), { kind: "all" });
      }
      const genreIds = (await this.safe(() => this.tmdb.genres(), null)) || { movie: [], tv: [] };
      const genreName = Object.fromEntries([...genreIds.movie, ...genreIds.tv].map((g) => [g.id, g.name]));
      const names = buildNamesIndex(this.store.all(), genreName);

      // 主候选和探索候选并发拉，别串行等两次往返
      const [candidates, exploreCards] = await Promise.all([
        this.collect(taste),
        this.buildExploreCards(taste, names, limit),
      ]);
      if (!candidates.length) return [];

      this.taste = taste;
      this.names = names;

      // 粗筛：类型相似度 + 质量
      const coarse = candidates
        .map((item) => ({ item, ...lightScore(item, taste) }))
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(12, limit * 2));

      // 探索位：挑几个你几乎没看过的类型，和主推荐抢名额
      const exploreCount = exploreCards.length
        ? Math.min(exploreCards.length, Math.max(1, Math.round(limit * EXPLORE.ratio)))
        : 0;
      const mainCount = Math.max(1, limit - exploreCount);
      const explorePicked = exploreCards.slice(0, exploreCount).map((c) => ({ ...c, explore: true }));

      if (quick) {
        // 快速模式：只用类型特征打分，不拉详情（详情在后台补）
        const fast = this.cardsFromCoarse(coarse, taste, names);
        const quickPicked = diverseSelect(fast, { limit: mainCount, penalty: 0.35 });
        const merged = interleave(quickPicked, explorePicked);
        for (const card of merged) this.shown.add(card.item.key);
        this.prefetchDetails(quickPicked.map((c) => ({ type: c.item.type, id: c.item.id })));
        return merged;
      }

      // 精算：一次批量把详情全拿回来（原来逐个请求，十几个往返）
      const missing = coarse.filter((entry) => !this.detailsCache.has(`${entry.item.type}:${entry.item.id}`));
      if (missing.length) {
        const fetched = await this.safe(
          () => this.tmdb.detailsBatch(missing.map((e) => ({ type: e.item.type, id: e.item.id }))),
          [],
        );
        const now = Date.now();
        fetched.forEach((details, i) => {
          if (!details) return;
          this.detailsCache.set(`${missing[i].item.type}:${missing[i].item.id}`, { t: now, details });
        });
      }

      const refined = coarse
        .map((entry) => {
          const hit = this.detailsCache.get(`${entry.item.type}:${entry.item.id}`);
          if (!hit) return null;
          const details = hit.details;
          const features = featuresOf(details);
          const scored = fullScore(features, { ...entry.item, ...details }, taste);
          const reasons = explain(features, taste, names, 3);
          return {
            item: { ...entry.item, ...details },
            details,
            features,
            reasons,
            score: scored.score,
            similarity: scored.similarity,
          };
        })
        .filter(Boolean);

      // 详情全挂了也不能给用户一个空页面：退回按类型打分
      const pool = refined.length ? refined : this.cardsFromCoarse(coarse, taste, names);
      const mainPicked = diverseSelect(pool, { limit: mainCount, penalty: 0.35 });
      const picked = interleave(mainPicked, explorePicked);
      for (const card of picked) this.shown.add(card.item.key);
      return picked;
    } finally {
      this.busy = false;
    }
  }

  /** 后台把详情补齐，下一批就能用上演员/关键词等特征 */
  async prefetchDetails(list) {
    const missing = list.filter((x) => !this.detailsCache.has(`${x.type}:${x.id}`));
    if (!missing.length) return;
    const fetched = await this.safe(() => this.tmdb.detailsBatch(missing), []);
    const now = Date.now();
    fetched.forEach((details, i) => {
      if (!details) return;
      const key = `${missing[i].type}:${missing[i].id}`;
      this.detailsCache.set(key, { t: now, details });
      this.onDetails?.(key, details);
    });
  }

  /** 探索位：挑几个你几乎没看过的类型，按质量+新鲜度挑片 */
  async buildExploreCards(taste, names, limit) {
    if (!taste?.samples) return [];
    if (!this.allGenres.length) {
      const g = await this.safe(() => this.tmdb.genres(), null);
      if (g) this.allGenres = [...(g.movie || []), ...(g.tv || [])];
    }
    if (!this.allGenres.length) return [];

    const genres = pickExploreGenres(taste, this.allGenres, {
      count: Math.max(2, Math.ceil(limit / 3)),
      exclude: [...this.exploredGenres],
    });
    if (!genres.length) return [];

    const excludeShown = new Set(this.shown);
    const library = new Set();
    for (const entry of this.store.all()) library.add(entry.key);
    const exclude = new Set([...excludeShown, ...library]);

    // 探索位也要遵守当前的刷片范围，否则选了「电影」还是会冒出剧集
    const kind = this.kind || "all";
    const types = kind === "movie" ? ["movie"] : kind === "tv" ? ["tv"] : ["movie", "tv"];

    const discovered = await this.safe(
      () =>
        this.tmdb.discoverBatch(
          genres.flatMap((g) =>
            types.map((type) => ({
              type,
              genreIds: kind === "anime" ? [16] : [g.id],
              sort: "vote_average.desc",
              maxVotes: EXPLORE.maxBatchVotes,
              keyword: kind === "anime" ? 210024 : "",
            })),
          ),
        ),
      [],
    );

    const pool = dedupe(
      discovered.filter((item) => {
        if (!item || !item.key) return false;
        if (exclude.has(item.key)) return false;
        if ((item.votes || 0) < 50) return false;
        if ((item.vote || 0) < 6.3) return false; // 探索位也别推烂片
        if (kind === "movie" && item.type !== "movie") return false;
        if (kind === "tv" && item.type !== "tv") return false;
        if (kind === "anime" && !(item.genreIds || []).includes(16)) return false;
        return true;
      }),
    );

    for (const g of genres) this.exploredGenres.add(String(g.id));
    if (this.exploredGenres.size > 12) {
      const first = this.exploredGenres.values().next().value;
      this.exploredGenres.delete(first);
    }

    const ranked = pool
      .map((item) => {
        const features = featuresOf({ genreIds: item.genreIds || [] });
        const scored = exploreScore(item, taste);
        const genreName = genres.find((g) => (item.genreIds || []).includes(g.id))?.name;
        return {
          item: { ...item, features },
          details: null,
          features,
          score: scored.score,
          similarity: scored.similarity,
          novelty: scored.novelty,
          reasons: [genreName ? `全新口味 · ${genreName}` : "全新口味"],
          exploreGenre: genreName || "",
        };
      })
      .sort((a, b) => b.score - a.score);

    // 每个新类型最多出一张，保证一批里的"新鲜感"是分散的
    const picked = [];
    const usedGenres = new Set();
    for (const card of ranked) {
      if (picked.length >= limit) break;
      const g = card.exploreGenre;
      if (g && usedGenres.has(g)) continue;
      if (g) usedGenres.add(g);
      picked.push(card);
    }
    for (const card of ranked) {
      if (picked.length >= limit) break;
      if (!picked.includes(card)) picked.push(card);
    }
    return picked;
  }

  /** 只用列表信息（类型/年份/评分）出卡：快速模式用，详情失败时兜底也用 */
  cardsFromCoarse(coarse, taste, names) {
    return coarse.map((entry) => {
      const item = entry.item;
      const features = featuresOf({ genreIds: item.genreIds || [] });
      const scored = fullScore(features, item, taste);
      return {
        item: { ...item, features },
        details: null,
        features,
        reasons: explain(features, taste, names, 3),
        score: scored.score,
        similarity: scored.similarity,
      };
    });
  }

  async detailsOf(type, id) {
    const key = `${type}:${id}`;
    const hit = this.detailsCache.get(key);
    if (hit && Date.now() - hit.t < DETAIL_TTL) return hit.details;
    const details = await this.tmdb.details(type, id);
    this.detailsCache.set(key, { t: Date.now(), details });
    return details;
  }

  /** 候选池：冷启动走榜单；有口味则「相似推荐 + 类型发现」并发拉 */
  async collect(taste) {
    const excludeShown = new Set(this.shown);
    const library = new Set();
    for (const entry of this.store.all()) library.add(entry.key);
    const exclude = new Set([...excludeShown, ...library]);

    const buckets = [];

    if (!taste.samples) {
      const [trending, topMovie, topTv] = await Promise.all([
        this.safe(() => this.tmdb.quick("trending"), { items: [] }),
        this.safe(() => this.tmdb.discover({ type: "movie", sort: "vote_average.desc" }), { items: [] }),
        this.safe(() => this.tmdb.discover({ type: "tv", sort: "vote_average.desc" }), { items: [] }),
      ]);
      buckets.push(...trending.items, ...topMovie.items, ...topTv.items);
    } else {
      // 种子：随机挑 3 部看过的拉「推荐」，第一个再补一份「相似」
      const seeds = pickSeeds(this.store.tastingEntries(), 3);
      const relatedList = seeds.map((s) => ({ type: s.type, id: s.id, mode: "recommendations" }));
      if (seeds[0]) relatedList.push({ type: seeds[0].type, id: seeds[0].id, mode: "similar" });

      // 类型发现：口味前 3 的类型，电影 + 剧集各一份，压低热度找小众
      const top = topGenres(taste, 3);
      const discoverList = top.flatMap((g) => [
        { type: "movie", genreIds: [g.id], sort: "vote_average.desc", maxVotes: 2500, page: pickPage() },
        { type: "tv", genreIds: [g.id], sort: "vote_average.desc", maxVotes: 2500, page: pickPage() },
      ]);

      // 一次往返全拿回来
      const [related, discovered] = await Promise.all([
        this.safe(() => this.tmdb.relatedBatch(relatedList), []),
        this.safe(() => this.tmdb.discoverBatch(discoverList), []),
      ]);
      buckets.push(...related, ...discovered);
    }

    const kind = this.kind || "all";

    // 动漫：TMDB 没有「动漫」分类，用「动画 genre 16 + anime 关键词 210024」圈定
    if (kind === "anime") {
      const [tvAnime, mvAnime] = await Promise.all([
        this.safe(() => this.tmdb.discover({ type: "tv", genreIds: [16], keyword: 210024 }), { items: [] }),
        this.safe(() => this.tmdb.discover({ type: "movie", genreIds: [16], keyword: 210024 }), { items: [] }),
      ]);
      buckets.push(...tvAnime.items, ...mvAnime.items);
    }

    let list = dedupe(
      buckets.filter((item) => {
        if (!item || !item.key) return false;
        if (exclude.has(item.key)) return false;
        if ((item.votes || 0) < 20) return false; // 过滤没人看过的条目
        if ((item.vote || 0) > 0 && item.vote < 5.8) return false; // 过滤烂片
        return true;
      }),
    );

    const byKind = (arr) => {
      if (kind === "movie") return arr.filter((x) => x.type === "movie");
      if (kind === "tv") return arr.filter((x) => x.type === "tv");
      if (kind === "anime") return arr.filter((x) => (x.genreIds || []).includes(16));
      return arr;
    };

    let out = byKind(list);

    // 这个范围刷完了（候选全被 shown 排除）→ 允许重复，但绝不推片库里已有的
    if (!out.length) {
      const again = dedupe(
        buckets.filter((item) => {
          if (!item || !item.key) return false;
          if (library.has(item.key)) return false;
          if ((item.votes || 0) < 20) return false;
          if ((item.vote || 0) > 0 && item.vote < 5.8) return false;
          return true;
        }),
      );
      out = byKind(again);
      if (out.length) this.shown.clear(); // 新一轮，从头标记
    }

    // 还是空（这个范围的候选本来就不多）→ 直接按范围拉一批热门，保证有片可刷
    if (!out.length) {
      const types = kind === "movie" ? ["movie"] : kind === "tv" ? ["tv"] : ["movie", "tv"];
      const generic = await Promise.all(
        types.map((type) =>
          this.safe(
            () =>
              this.tmdb.discover({
                type,
                genreIds: kind === "anime" ? [16] : [],
                keyword: kind === "anime" ? 210024 : "",
                sort: "popularity.desc",
                page: pickPage(),
              }),
            { items: [] },
          ),
        ),
      );
      out = byKind(dedupe(generic.flatMap((r) => r.items).filter((x) => x && x.key && !library.has(x.key))));
      this.shown.clear();
    }

    return out;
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

/** 把探索卡均匀插进主推荐里，别一股脑堆在最后 */
function pickPage() {
  return 1 + Math.floor(Math.random() * 3);
}

function interleave(main, explore) {
  if (!explore.length) return main;
  const out = main.slice();
  const step = Math.max(1, Math.round(out.length / (explore.length + 1)) || 1);
  explore.forEach((card, i) => {
    const pos = Math.min(out.length, (i + 1) * step);
    out.splice(pos, 0, card);
  });
  return out;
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
