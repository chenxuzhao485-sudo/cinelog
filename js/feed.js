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
  entryWeight,
  tasteVector,
  dedupe,
  diverseSelect,
  explain,
  exploreScore,
  fullScore,
  lightScore,
  pickExploreGenres,
  topGenres,
} from "./reco.js";
import { featuresOf, mergeFeatures, legacyFeatures } from "./store.js";
import { DetailCache } from "./detail-cache.js";
import { galaxyOf, isAnimeEntry } from "./kind.js";
import { seenCount, seenRecently } from "./impressions.js";

/* 「最近刷到过的」要跨会话记住，否则每次刷新都从同一批高分开始，
 * 用户会反复看到同样那几部。软降权（池子不够时仍然能用），3 天后失效。 */
const RECENT_KEY = "cinelog.recentShown.v1";
const RECENT_TTL = 3 * 24 * 60 * 60 * 1000;
const RECENT_MAX = 400;

function loadRecent(ns) {
  try {
    const raw = JSON.parse(localStorage.getItem(`${RECENT_KEY}:${ns}`) || "{}");
    const now = Date.now();
    const out = {};
    for (const [k, t] of Object.entries(raw)) {
      if (now - t < RECENT_TTL) out[k] = t;
    }
    return out;
  } catch {
    return {};
  }
}

function saveRecent(ns, map) {
  try {
    const entries = Object.entries(map)
      .sort((a, b) => b[1] - a[1])
      .slice(0, RECENT_MAX);
    localStorage.setItem(`${RECENT_KEY}:${ns}`, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    /* 存不下就算了 */
  }
}

/** 给分数加一点抖动，避免每次都按完全相同的顺序 */
function jitter(score) {
  return score * (0.97 + Math.random() * 0.06);
}

export class FeedEngine {
  constructor({ tmdb, store, baseline = false }) {
    this.tmdb = tmdb;
    this.store = store;
    this.shown = new Set();
    this.details = new DetailCache(tmdb);
    this.scoreFeatures = baseline ? legacyFeatures : f => f;
    this.baseline = baseline;
    this.exploredGenres = new Set(); // 最近探索过的类型，避免连着推同一个
    this.allGenres = []; // 全量类型表，供探索选型
    this.onDetails = null; // (key, details, card) => void，详情到手后通知外部回填
    this.tags = []; // 口味标签（权重方式，不做硬筛选）
    this.busy = false;
    this.kind = "all"; // all | movie | tv | anime
    this.brandKeyword = ""; // 从详情页点「系列」徽章带过来的关键词 id
    this.brandLabel = "";
  }

  reset() {
    this.shown.clear();
    this.relax = 0; // 换一批 / 切范围时回到严格模式
  }

  // 候选请求发出后，跨设备同步可能新增了已看记录或删除记录。
  inLibrary(key) {
    return this.store.has(key) || Boolean(this.store.state?.removed?.[key]);
  }

  /** 把已经展示过的 key 记进 shown，后续批次不会重复 */
  markShown(keys) {
    for (const key of keys || []) if (key) this.shown.add(key);
  }

  /** 最近刷到过的（跨会话），用来避免每次进站都看到同样几部 */
  recentNs() {
    return this.store?.ns || "local";
  }

  /** 记住这一批已经给用户看过了 */
  remember(cards) {
    const ns = this.recentNs();
    const map = loadRecent(ns);
    const now = Date.now();
    for (const card of cards) {
      const key = card?.item?.key;
      if (key) map[key] = now;
    }
    saveRecent(ns, map);
  }

  /** 把最近出现过的排到后面（软降权：池子不够时仍然可用） */
  demoteRecent(list) {
    const map = loadRecent(this.recentNs());
    const now = Date.now();
    const fresh = [];
    const old = [];
    for (const x of list) {
      const key = x?.item?.key || x?.key;
      const t = map[key];
      if (t && now - t < RECENT_TTL) old.push(x);
      else fresh.push(x);
    }
    // 新的够一批就只用新的；不够时把旧的接在后面凑数
    // 新鲜的多于两批时才把旧的彻底排到后面，避免池子太小刷不出片
    return fresh.length >= 12 ? [...fresh, ...old] : list;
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
  /** 抽空时逐级放宽条件，保证"源源不断"，不会一句"没有更多了"就结束 */
  async fill(limit = 6, opts = {}) {
    // 预取正在跑的时候别直接返回空——等它收尾再取，
    // 否则前端会把"被打断"误判成"没有更多了"
    for (let i = 0; i < 12 && this.busy && Date.now() - (this.busyAt || 0) < 20000; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }

    for (let attempt = 0; attempt < 4; attempt += 1) {
      const cards = await this.fillOnce(limit, opts);
      if (cards.length) return cards;
      if (opts.verified && !this.policy?.book.ready) break;
      // 放宽原曝光规则无法补出缺失的语义资料，避免连续请求四批。
      if (this.policy?.book.filters.some(r=>["exclude","excludeKnown","require"].includes(r.direction))) break;
      if (this.busy) break; // 又被另一路占用了，交给上层重试
      this.relax = Math.min(3, (this.relax || 0) + 1);
    }
    return [];
  }

  /** quick=true：跳过详情，用类型特征直接打分，先把卡片秒出来 */
  async fillOnce(limit = 6, { quick = false, verified = null, deferDetails = false } = {}) {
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
      // 分类完全没有正向记录时，借用全库偏好。
      // 负向画像需要跳过记录；影谱和种子片仍只用看过、想看。
      const entries = this.baseline
        ? this.store.all({feedbackOnly:true}).map(e => ({ ...e, features: this.scoreFeatures(e.features) }))
        : this.store.all({feedbackOnly:true});
      const ranker=this.baseline ? null : this.ranker;
      if (ranker) ranker.prepare(entries);
      let taste = buildTaste(entries, { kind: this.kind });
      if (!taste.positive && this.kind !== "all") {
        const scopedDislike = taste.dislike;
        const negativeMass = taste.negativeMass;
        taste = buildTaste(entries, { kind: "all" });
        taste.dislike = scopedDislike;
        taste.negativeMass = negativeMass;
      }
      for (const id of this.preferences || []) {
        const tvId = {878:10765,14:10765,28:10759}[id];
        const key = String(this.kind === "tv" && tvId ? tvId : id);
        taste.genres.set(key, (taste.genres.get(key) || 0) + 3);
      }
      if (ranker) {
        // 旧版负向向量含类型；试验只允许多片支持的具体负向语义。
        taste.dislike.clear();
        taste.negativeMass=0;
        taste.semanticKeywords=ranker.recall(taste);
      }
      // 详情浏览只做本次会话的轻微加分，已有明确标记时以标记为准。
      const curiosity = new Set();
      for (const e of this.detailInterest?.values() || []) {
        if (this.store.get(e.key) || (this.kind !== "all" && galaxyOf(e) !== this.kind)) continue;
        for (const id of e.features?.genres || []) curiosity.add(String(id));
      }
      const profile = tasteVector(taste);
      // 主候选只依赖已有口味，无需等分类名称。探索和推荐理由仍使用同一份分类。
      const genres = this.safe(() => this.tmdb.genres(), null);
      const [rawCandidates, genreData, exploreCards] = await Promise.all([
        this.collect(taste),
        genres,
        genres.then(g => this.buildExploreCards(taste, g, limit, verified)),
        verified,
      ]);
      if (verified && !this.policy?.book.ready) return [];
      const genreIds = genreData || { movie: [], tv: [] };
      const genreName = Object.fromEntries([...genreIds.movie, ...genreIds.tv].map((g) => [g.id, g.name]));
      const names = buildNamesIndex(entries, genreName);

      const unseen = rawCandidates.filter(item => !seenRecently(item.key) && (!verified || !this.inLibrary(item.key)));
      const candidates = this.policy ? await this.policy.select(unseen,this.details,limit) : unseen;
      const audience=ranker?.audience();
      if (ranker) {
        for (const c of exploreCards) {
          const scored=ranker.score(c.item,audience);
          c.reasons=scored.reasons;
          c.score=.65*c.score+.35*scored.score;
        }
        exploreCards.sort((a,b)=>b.score-a.score);
      }
      if (!candidates.length) return exploreCards.slice(0,limit).map(c => {
        this.shown.add(c.item.key);
        return {...c, explore:true};
      });

      this.taste = taste;
      this.names = names;

      // 粗筛：类型相似度 + 质量，刷到过但没动作的扣分
      const coarse = candidates
        .map((item) => {
          const base = ranker ? ranker.score(item,audience) : lightScore(item, taste, profile);
          const adjustment = ((item.genreIds || []).some(id => curiosity.has(String(id))) ? 0.035 : 0)
            - Math.min(0.25, seenCount(item.key) * 0.08);
          return { item, ...base, adjustment, score: base.score + adjustment };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.max(12, limit * 2));

      // 探索位：挑几个你几乎没看过的类型，和主推荐抢名额
      const mainKeys = new Set(coarse.map(c => c.item.key));
      const uniqueExplore = exploreCards.filter(c => !mainKeys.has(c.item.key));
      const exploreCount = uniqueExplore.length
        ? Math.min(limit-1, uniqueExplore.length, Math.max(1, Math.round(limit * EXPLORE.ratio)))
        : 0;
      const mainCount = Math.max(1, limit - exploreCount);
      const explorePicked = uniqueExplore.slice(0, exploreCount).map((c) => ({ ...c, explore: true }));

      if (quick) {
        // 快速模式：只用类型特征打分，不拉详情（详情在后台补）
        // 先降权「最近刷到过的」，再加一点抖动，避免每次进站都是同样几部
        const fast = this.demoteRecent(ranker ? coarse : this.cardsFromCoarse(coarse, taste, names)).map((c) => ({
          ...c,
          score: jitter(c.score ?? 0),
        }));
        const quickPicked = ranker ? ranker.choose(fast,mainCount) : diverseSelect(fast, { limit: mainCount, penalty: 0.2 });
        const merged = interleave(quickPicked, explorePicked);
        for (const card of merged) {
          this.shown.add(card.item.key);
        }
        if (typeof window !== "undefined") {
          window.__feedBatch = merged.map((c) => ({
            t: c.item?.title,
            ex: Boolean(c.explore),
            g: (c.item?.genreIds || []).join(","),
          }));
        }
        // 沿用原主路预取预算。探索位只在实际进入视野、打开详情或标记时补。
        if (deferDetails) {
          for (const card of quickPicked) card.restored = true;
        } else this.hydrateCards(quickPicked);
        return merged;
      }

      // 精算：一次批量把详情全拿回来（原来逐个请求，十几个往返）
      const fetched = await this.details.load(coarse.map(e => e.item));

      const refined = coarse
        .map((entry, i) => {
          const details = fetched[i];
          if (!details || (this.policy && !this.policy.allows(entry.item,details))) return null;
          if (ranker) return ranker.score(entry.item,audience,entry.adjustment,details);
          const features = featuresOf(details);
          const input = this.scoreFeatures(features);
          const scored = fullScore(input, { ...entry.item, ...details }, taste, profile);
          const reasons = explain(input, taste, names, 3);
          return {
            item: { ...entry.item, ...details },
            details,
            features,
            reasons,
            score: scored.score + entry.adjustment,
            similarity: scored.similarity,
          };
        })
        .filter(Boolean);

      // 详情全挂了也不能给用户一个空页面：退回按类型打分
      const basePool = refined.length ? refined : ranker ? coarse : this.cardsFromCoarse(coarse, taste, names);
      const eligible = this.policy ? basePool.filter(c=>this.policy.allows(c.item,c.details || this.details.peek(c.item.key))) : basePool;
      const pool = this.demoteRecent(eligible).map((c) => ({ ...c, score: jitter(c.score ?? 0) }));
      const mainPicked = ranker ? ranker.choose(pool,mainCount) : diverseSelect(pool, { limit: mainCount, penalty: 0.2 });
      const picked = interleave(mainPicked, explorePicked);
      for (const card of picked) {
        this.shown.add(card.item.key);
      }
      return picked;
    } finally {
      this.busy = false;
    }
  }

  /** 后台把详情补齐，下一批就能用上演员/关键词等特征 */
  // 恢复的历史批次和探索位按实际曝光补全，避免一次拉取多批未读详情。
  expose(card) {
    if (card && (card.explore || card.restored) && !card.details) return this.hydrateCards([card]);
  }

  // 更新原卡片对象，覆盖尚未进 DOM 的预取队列，不改排序和曝光记录。
  async hydrateCards(cards) {
    const ns = this.store.ns;
    const fetched = await this.details.load(cards.map(c => c.item));
    if (this.store.ns !== ns) return;
    fetched.forEach((details, i) => {
      const card = cards[i];
      if (!details || details.key !== card.item.key) return;
      card.details = details;
      card.features = mergeFeatures(card.features, featuresOf(details));
      card.item.features = card.features;
      if (details.overview) card.item.overview = details.overview;
      if (details.runtime) card.item.runtime = details.runtime;
      this.onDetails?.(card.item.key, details, card);
    });
  }

  // 提前标记复用预取请求。账号切换或删除条目后不回写。
  async completeEntry(entry) {
    if (!entry || entry.key !== entry.type + ":" + entry.id) return;
    const ns = this.store.ns;
    const [details] = await this.details.load([entry]);
    if (details && ns === this.store.ns) {
      const saved = this.store.attachFeatures(entry.key, featuresOf(details), entry);
      if (saved?.addedAt === entry.addedAt) this.store.persistFeatures(saved);
    }
  }

  /** 探索位：挑几个你几乎没看过的类型，按质量+新鲜度挑片 */
  async buildExploreCards(taste, g, limit, verified) {
    if (!taste?.samples) return [];
    if (!this.allGenres.length) {
      if (g) this.allGenres = [...(g.movie || []), ...(g.tv || [])];
    }
    if (!this.allGenres.length) return [];

    const genres = pickExploreGenres(taste, this.allGenres, {
      count: Math.max(2, Math.ceil(limit / 3)),
      exclude: [...this.exploredGenres],
    });
    if (!genres.length) return [];

    const excludeShown = new Set(this.shown);
    // 片库里的（含「不想看」）+ 墓碑（被移除的）都不该再出现
    const library = new Set();
    for (const entry of this.store.all()) library.add(entry.key);
    for (const key of Object.keys(this.store.state?.removed || {})) library.add(key);
    const exclude = new Set([...excludeShown, ...library]);

    // 探索位也要遵守当前的刷片范围，否则选了「电影」还是会冒出剧集
    const kind = this.kind || "all";
    const types = kind === "movie" ? ["movie"] : kind === "all" ? ["movie", "tv"] : ["tv"];

    const discovered = await this.safe(
      () =>
        this.tmdb.discoverBatch(
          genres.flatMap((g) =>
            types.map((type) => ({
              type,
              genreIds: kind === "anime" ? [...new Set([16,g.id])] : [g.id],
              sort: "vote_average.desc",
              maxVotes: EXPLORE.maxBatchVotes,
              keyword: "",
            })),
          ),
        ),
      [],
    );

    if (verified) {
      await verified;
      if (!this.policy?.book.ready) return [];
    }
    const pool = dedupe(
      discovered.filter((item) => {
        if (!item || !item.key) return false;
        if (exclude.has(item.key) || (verified && this.inLibrary(item.key))) return false;
        if ((item.votes || 0) < 50) return false;
        if ((item.vote || 0) < 6.3) return false; // 探索位也别推烂片
        if (seenRecently(item.key)) return false;
        if (kind === "movie" && item.type !== "movie") return false;
        if (kind === "tv" && item.type !== "tv") return false;
        // 电影 / 剧集里排除「日式动画」；非日式动画（小黄人、迪士尼）留在电影里
        if (kind === "movie" || kind === "tv") return !isAnimeEntry(item);
        if (kind === "anime" && !isAnimeEntry(item)) return false;
        return true;
      }),
    );

    for (const g of genres) this.exploredGenres.add(String(g.id));
    if (this.exploredGenres.size > 12) {
      const first = this.exploredGenres.values().next().value;
      this.exploredGenres.delete(first);
    }

    const profile = tasteVector(taste);
    const ranked = pool
      .filter(item=>!this.policy || this.policy.allows(item,this.details.peek(item.key)))
      .map((item) => {
        const features = featuresOf({ genreIds: item.genreIds || [] });
        const scored = exploreScore(item, taste, profile);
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
      const details = this.details.peek(item.key);
      const features = featuresOf(details || item);
      const input = this.scoreFeatures(features);
      const scored = details ? fullScore(input, item, taste) : entry;
      return {
        item: { ...item, features },
        details,
        features,
        reasons: explain(input, taste, names, 3),
        score: scored.score + (details ? entry.adjustment : 0),
        similarity: scored.similarity,
      };
    });
  }

  async detailsOf(type, id) {
    const [details] = await this.details.load([{ type, id }], true);
    if (!details) throw new Error("详情暂时不可用，请稍后重试");
    return details;
  }

  /** 候选池：冷启动走榜单；有口味则「相似推荐 + 类型发现」并发拉 */
  async collect(taste) {
    const topGenresList = topGenres(taste, 3);
    const excludeShown = new Set(this.shown);
    // 片库里的（含「不想看」）+ 墓碑（被移除的）都不该再出现
    const library = new Set();
    for (const entry of this.store.all()) library.add(entry.key);
    for (const key of Object.keys(this.store.state?.removed || {})) library.add(key);
    const exclude = new Set([...excludeShown, ...library]);

    const buckets = [];

    if (!taste.genres.size) {
      // 新用户沿用趋势和两张发现页的预算，只替换查询条件。
      const coldQuery=type=>{
        if (!taste.semanticKeywords || (this.kind!=="all" && (this.kind==="anime"?"tv":this.kind)!==type)) return {};
        const g=taste.coldGenre;
        const genre=type==="tv" ? ({878:10765,14:10765,28:10759}[g]||g) : g;
        if (taste.semanticKeywords.length && (type==="movie" || this.kind!=="all")) {
          return {keyword:String(taste.semanticKeywords[0])};
        }
        return genre?{genreIds:[genre]}:{};
      };
      const [trending, topMovie, topTv] = await Promise.all([
        this.safe(() => this.tmdb.quick("trending"), { items: [] }),
        this.safe(() => this.tmdb.discover({ type: "movie", sort: "vote_average.desc", ...coldQuery("movie") }), { items: [] }),
        this.safe(() => this.tmdb.discover({ type: "tv", sort: "vote_average.desc", ...coldQuery("tv") }), { items: [] }),
      ]);
      buckets.push(...trending.items, ...topMovie.items, ...topTv.items);
    } else {
      // 主路线：轮换口味类型 + 页号前进，保证候选池一直在补新片
      // 轮流查每一个偏好类型，单个类型即一条召回路径。
      const allGenres = topGenres(taste, taste.genres.size);
      const cursorKey = "cinelog.cursor.v1:" + this.recentNs() + ":" + this.kind;
      let cursor = {};
      try { cursor = JSON.parse(localStorage.getItem(cursorKey)) || {}; } catch {}
      const offset = (Number(cursor.offset) || 0) % allGenres.length;
      const top = allGenres.concat(allGenres).slice(offset, offset + Math.min(2, allGenres.length));
      cursor.offset = (offset + top.length) % allGenres.length;
      const discoverList = top.flatMap((g) => {
        const k = String(g.id);
        let p1 = Number(cursor[k]) || 1;
        const pages = [p1, p1 + 1];
        p1 += 2;
        cursor[k] = p1 > 100 ? 1 : p1;
        const tvGenre = {878:10765,14:10765,28:10759}[g.id] || g.id;
        return pages.flatMap((page) => [
          { type: "movie", genreIds: [g.id], sort: "popularity.desc", page },
          { type: "tv", genreIds: this.kind === "anime" ? [...new Set([16,tvGenre])] : [tvGenre], sort: "popularity.desc", page },
        ].filter(r => this.kind === "all" || r.type === (this.kind === "anime" ? "tv" : this.kind)));
      });

      // 成熟片库只选择高分或收藏作品作为相关推荐的种子。
      const seeds = pickSeeds(this.store.tastingEntries({feedbackOnly:true}).filter(e =>
        (this.kind === "all" || galaxyOf(e) === this.kind) &&
        !String(e.key).startsWith("anilist:") && entryWeight(e) > 0 &&
        (taste.positive < 15 || e.rating >= 8 || e.favorite)
      ), taste.positive >= 15 ? 1 : 2);
      // 用一个单关键词查询替换一页，不额外增加 discover 调用。
      const keywords = taste.semanticKeywords ? taste.semanticKeywords.map(id=>[String(id),1])
        : [...taste.keywords].filter(([id]) => /^\d+$/.test(id))
          .sort((a,b) => b[1]-a[1]).slice(0,24);
      if (keywords.length && discoverList.length > 1) {
        const turn = Number(cursor.keywordTurn) || 0;
        const keyword = keywords[turn % keywords.length][0];
        const type = this.kind === "movie" || (this.kind === "all" && turn%2===0) ? "movie" : "tv";
        discoverList[discoverList.length-1] = { type, keyword, page:1,
          genreIds:this.kind === "anime" ? [16] : [] };
        cursor.keywordTurn = turn+1;
      }
      const relatedList = seeds.map((s) => ({ type: s.type, id: s.id, mode: "recommendations" }));

      // 详情页点过「系列」徽章：额外按关键词捞这个系列的电影和剧集
      if (this.brandKeyword) {
        for (const type of ["movie", "tv"]) {
          discoverList.push({ type, genreIds: [], keyword: this.brandKeyword, sort: "popularity.desc", page: 1 });
        }
      }

      const [related, discovered] = await Promise.all([
        relatedList.length ? this.safe(() => this.tmdb.relatedBatch(relatedList), []) : Promise.resolve([]),
        this.safe(() => this.tmdb.discoverBatch(discoverList), []),
      ]);
      if (!discovered.length) for (const g of top) cursor[g.id] = 1;
      if (!this.lastError) {
        try { localStorage.setItem(cursorKey, JSON.stringify(cursor)); } catch {}
      }
      buckets.push(...related, ...discovered);
    }

    const kind = this.kind || "all";
    const relax = this.relax || 0;

    // 动漫独立翻页，避免重新登录后回到同几页。
    if (kind === "anime") {
      const key = "cinelog.animePage:" + this.recentNs();
      let p = this.animeCursor || 1;
      try { p = Number(localStorage.getItem(key)) || p; } catch {}
      const pages = [p, p + 1, p + 2];
      this.animeCursor = p + 3 > 60 ? 1 : p + 3;

      const jobs = pages.map((page) =>
        this.safe(() => this.tmdb.discover({ type: "tv", genreIds: [16], page }), { items: [] }),
      );
      if (relax >= 1) {
        jobs.push(
          this.safe(
            () => this.tmdb.discover({ type: "tv", genreIds: [16], sort: "vote_average.desc", page: pages[0] }),
            { items: [] },
          ),
        );
      }

      const found = await Promise.all(jobs);
      if (found.some(r => r.items.length)) {
        try { localStorage.setItem(key,String(this.animeCursor)); } catch {}
      }
      for (const r of found) buckets.push(...r.items);
    }
    // 热度和评分只影响排名，允许低票数、新上映作品入选。
    const byKind = arr => arr.filter(item => kind === "all" || galaxyOf(item) === kind);
    const list = dedupe(buckets.filter(item => item?.key && !exclude.has(item.key) && !seenRecently(item.key)));
    let out = byKind(list);

    if (typeof window !== "undefined") {
      window.__feedDiag = {
        top: topGenresList.map((g) => `${g.id}:${g.name || ""}`),
        raw: list.length,
        afterKind: byKind(list).length,
        afterFav: out.length,
      };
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
                genreIds:
                  kind === "anime" ? [16] : topGenresList.length ? [topGenresList[0].id] : [],
                keyword: "",
                sort: "popularity.desc",
                page: pickPage(),
              }),
            { items: [] },
          ),
        ),
      );
      out = byKind(dedupe(generic.flatMap((r) => r.items).filter(x =>
        x?.key && !exclude.has(x.key) && !seenRecently(x.key))));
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
  // 1–3 页全是同一个类型的热门头部，翻远了才有新片
  return 1 + Math.floor(Math.random() * 12);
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
