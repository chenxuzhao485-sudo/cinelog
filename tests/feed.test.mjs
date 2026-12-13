/* 刷片引擎单测（用假 TMDB，不联网）：node tests/feed.test.mjs */
import assert from "node:assert/strict";
import { FeedEngine } from "../js/feed.js";
import { Store } from "../js/store.js";
import { buildTaste } from "../js/reco.js";

const GENRES = {
  movie: [
    { id: 28, name: "动作" },
    { id: 878, name: "科幻" },
    { id: 16, name: "动画" },
  ],
  tv: [{ id: 18, name: "剧情" }],
};

function makeItem(id, type, over = {}) {
  return {
    key: `${type}:${id}`,
    type,
    id,
    title: `作品 ${id}`,
    original: "",
    year: 2015,
    poster: "",
    backdrop: "",
    overview: "简介",
    vote: 7.5,
    votes: 300,
    popularity: 20,
    genreIds: [28],
    mediaLabel: type === "tv" ? "剧集" : "电影",
    ...over,
  };
}

const pool = [
  makeItem(101, "movie", { genreIds: [28] }),
  makeItem(102, "movie", { genreIds: [28, 878] }),
  makeItem(103, "movie", { genreIds: [16] }),
  makeItem(104, "tv", { genreIds: [18] }),
  makeItem(105, "movie", { genreIds: [878] }),
  makeItem(106, "movie", { genreIds: [28] }),
];

const fakeTmdb = {
  async genres() {
    return GENRES;
  },
  async related() {
    return { items: pool.slice(0, 4), totalPages: 2 };
  },
  async discover() {
    return { items: pool.slice(2), totalPages: 1 };
  },
  async relatedBatch(list) {
    // 批量接口：直接复用单条的假数据
    const out = [];
    for (const x of list) {
      const res = await this.related(x.type, x.id, x.mode);
      out.push(...res.items);
    }
    return out;
  },
  async discoverBatch(list) {
    const out = [];
    for (const req of list) {
      const res = await this.discover(req);
      out.push(...res.items);
    }
    return out;
  },
  async detailsBatch(list) {
    return Promise.all(list.map((x) => this.details(x.type, x.id).catch(() => null)));
  },
  async quick() {
    return { items: pool.slice(0, 5), totalPages: 1 };
  },
  async details(type, id) {
    const found = pool.find((p) => p.type === type && p.id === id) || makeItem(id, type);
    return {
      ...found,
      genres: (found.genreIds || []).map((gid) => ({ id: gid, name: `类型${gid}` })),
      keywords: [{ id: 900, name: "时间旅行" }],
      cast: [{ id: 77, name: "张三", character: "主角", profile: "" }],
      creators: [{ id: 88, name: "李四", job: "Director", profile: "" }],
      crewDir: [],
      runtime: 120,
      seasons: 0,
      episodes: 0,
      recommendations: [],
      similar: [],
      trailer: null,
    };
  },
};

function makeStore() {
  const store = new Store();
  store.state.items["movie:1"] = {
    key: "movie:1",
    type: "movie",
    id: 1,
    title: "已看过",
    status: "watched",
    rating: 9,
    favorite: false,
    features: { genres: [28], keywords: [900], people: [77], director: [88], decade: "2010s" },
    addedAt: 1,
    watchedAt: 1,
    updatedAt: 1,
  };
  store.state.items["movie:2"] = {
    key: "movie:2",
    type: "movie",
    id: 2,
    title: "也想看",
    status: "wish",
    rating: 0,
    favorite: false,
    features: { genres: [878], keywords: [], people: [], director: [], decade: "2010s" },
    addedAt: 1,
    watchedAt: 0,
    updatedAt: 1,
  };
  return store;
}

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
};

console.log("feed.js");

await test("fill() 返回带理由与分数的卡片", async () => {
  const engine = new FeedEngine({ tmdb: fakeTmdb, store: makeStore() });
  const cards = await engine.fill(4);
  assert.ok(cards.length > 0, "应当有推荐");
  assert.ok(cards.length <= 4, "不应超过 limit");
  for (const c of cards) {
    assert.ok(c.item.key, "卡片要有 key");
    assert.ok(typeof c.score === "number" && c.score > 0, "要有分数");
    assert.ok(Array.isArray(c.reasons), "要有理由数组");
    assert.ok(c.features, "要有特征");
  }
});

await test("不会推荐片库里已有的条目", async () => {
  const engine = new FeedEngine({ tmdb: fakeTmdb, store: makeStore() });
  const cards = await engine.fill(6);
  const keys = cards.map((c) => c.item.key);
  assert.ok(!keys.includes("movie:1"), "不应推荐已看过的");
  assert.ok(!keys.includes("movie:2"), "不应推荐想看的");
});

await test("连续抽样不重复", async () => {
  const engine = new FeedEngine({ tmdb: fakeTmdb, store: makeStore() });
  const first = await engine.fill(3);
  const second = await engine.fill(3);
  const keys = new Set([...first, ...second].map((c) => c.item.key));
  assert.equal(keys.size, first.length + second.length, "两批之间不应重复");
});

await test("冷启动（空片库）也能出片", async () => {
  const engine = new FeedEngine({ tmdb: fakeTmdb, store: new Store() });
  const cards = await engine.fill(3);
  assert.ok(cards.length > 0, "空片库应走热门/榜单");
});

await test("理由里会出现类型名", async () => {
  const engine = new FeedEngine({ tmdb: fakeTmdb, store: makeStore() });
  const cards = await engine.fill(4);
  const all = cards.flatMap((c) => c.reasons).join("|");
  assert.ok(all.includes("同类型") || all.includes("熟面孔") || all.includes("同主创"), all);
});

await test("taste 能读到片库特征", async () => {
  const taste = buildTaste(makeStore().tastingEntries());
  assert.equal(taste.samples, 2);
  assert.ok(taste.genres.get("28") > 0);
});

console.log(`\n${passed} 通过, ${failed} 失败`);
if (failed) process.exitCode = 1;
