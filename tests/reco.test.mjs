/* 推荐算法单测：node tests/reco.test.mjs */
import assert from "node:assert/strict";
import {
  BLEND,
  buildTaste,
  cosine,
  dedupe,
  diverseSelect,
  entryWeight,
  explain,
  exploreScore,
  fullScore,
  genreCoverage,
  lightScore,
  nicheOf,
  pickExploreGenres,
  topGenres,
  vectorOf,
} from "../js/reco.js";

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

const feats = (over = {}) => ({
  genres: [],
  keywords: [],
  people: [],
  director: [],
  decade: "",
  ...over,
});

const entry = (over = {}) => ({ status: "watched", rating: 0, favorite: false, features: feats(), ...over });

console.log("reco.js");

test("buildTaste 累加权重并统计样本", () => {
  const taste = buildTaste([
    entry({ rating: 10, features: feats({ genres: [28, 878] }) }),
    entry({ rating: 2, features: feats({ genres: [28] }) }),
  ]);
  assert.equal(taste.samples, 2);
  assert.equal(taste.avgRating, 6);
  // 低分只进入负向画像，两类共享同一条正向记录。
  assert.equal(taste.genres.get("28"), taste.genres.get("878"));
  assert.ok(taste.dislike.get("g:28") > 0);
  assert.ok(!taste.dislike.has("g:878"));
  const positive = buildTaste([10,8].map(rating => entry({rating,
    features: feats({genres:rating === 10 ? [28,878] : [28]})})));
  assert.ok(positive.genres.get("28") > positive.genres.get("878"));
  assert.ok(taste.genres.get("28") > 0);
});

test("entryWeight：高分 > 低分，收藏加成，想看打折", () => {
  assert.ok(entryWeight({ rating: 10 }) > entryWeight({ rating: 3 }));
  assert.ok(entryWeight({ rating: 7, favorite: true }) > entryWeight({ rating: 7 }));
  assert.ok(entryWeight({ rating: 7, status: "wished" }) < entryWeight({ rating: 7, status: "watched" }));
});

test("cosine：同向为 1，无交集为 0", () => {
  const a = new Map([["g:1", 1], ["g:2", 1]]);
  assert.ok(Math.abs(cosine(a, a) - 1) < 1e-9);
  assert.equal(cosine(a, new Map([["g:3", 1]])), 0);
});

test("fullScore：口味相同的候选分更高", () => {
  const taste = buildTaste([entry({ rating: 9, features: feats({ genres: [28, 878], people: [1] }) })]);
  const item = { vote: 7, votes: 500 };
  const similar = fullScore(feats({ genres: [28, 878] }), item, taste);
  const different = fullScore(feats({ genres: [10749] }), item, taste);
  assert.ok(similar.score > different.score, `${similar.score} 应大于 ${different.score}`);
  assert.ok(similar.similarity > 0.5);
});

test("nicheOf：票数越少越高，且落在 [0,1]", () => {
  assert.ok(nicheOf({ votes: 30 }) > nicheOf({ votes: 5000 }));
  assert.ok(nicheOf({ votes: 0 }) <= 1);
  assert.ok(nicheOf({ votes: 999999 }) >= 0);
});

test("lightScore：类型匹配会加分，且分数在 0~1", () => {
  const taste = buildTaste([entry({ rating: 8, features: feats({ genres: [28] }) })]);
  const hit = lightScore({ genreIds: [28], vote: 7, votes: 800 }, taste);
  const miss = lightScore({ genreIds: [16], vote: 7, votes: 800 }, taste);
  assert.ok(hit.score > miss.score);
  assert.ok(hit.score > 0 && hit.score <= 1);
});

test("explain：给出类型/演员理由，并带名字", () => {
  const taste = buildTaste([
    entry({ rating: 9, features: feats({ genres: [28], people: [10], director: [99] }) }),
  ]);
  const reasons = explain(
    feats({ genres: [28], people: [10], director: [99] }),
    taste,
    { genres: { 28: "动作" }, people: { 10: "张三", 99: "李四" } },
  );
  assert.ok(reasons.some((r) => r.includes("动作")), reasons.join("|"));
  assert.ok(reasons.some((r) => r.includes("张三")), reasons.join("|"));
  assert.ok(reasons.some((r) => r.includes("李四")), reasons.join("|"));
  assert.ok(reasons.length <= 3);
});

test("diverseSelect：限制数量，并压制同类型重复", () => {
  const scored = [
    { key: "a", score: 0.9, features: feats({ genres: [28] }) },
    { key: "b", score: 0.89, features: feats({ genres: [28] }) },
    { key: "c", score: 0.7, features: feats({ genres: [16] }) },
  ];
  const picked = diverseSelect(scored, { limit: 2 });
  assert.equal(picked.length, 2);
  assert.deepEqual(
    picked.map((p) => p.key).sort(),
    ["a", "c"],
  );
});

test("dedupe：按 key 去重", () => {
  const out = dedupe([
    { key: "movie:1", id: 1 },
    { key: "movie:1", id: 1 },
    { key: "tv:1", id: 1 },
  ]);
  assert.equal(out.length, 2);
});

test("topGenres：按权重取前 N", () => {
  const taste = buildTaste([
    entry({ rating: 10, features: feats({ genres: [28] }) }),
    entry({ rating: 10, features: feats({ genres: [28] }) }),
    entry({ rating: 5, features: feats({ genres: [16] }) }),
  ]);
  const top = topGenres(taste, 1);
  assert.equal(top[0].id, 28);
});

test("vectorOf：维度前缀正确", () => {
  const v = vectorOf(feats({ genres: [1], keywords: [2], people: [3], director: [4], decade: "1990s" }));
  for (const key of ["g:1", "k:2", "p:3", "d:4", "y:1990s"]) assert.ok(v.has(key), `缺少 ${key}`);
});

test("BLEND 权重和为 1", () => {
  const sum = BLEND.similarity + BLEND.quality + BLEND.niche;
  assert.ok(Math.abs(sum - 1) < 1e-9, `权重和为 ${sum}`);
});


/* ---------------- 探索机制 ---------------- */

test("genreCoverage 归一化到 1", () => {
  const taste = buildTaste([
    { status: "watched", rating: 9, features: { genres: [28, 12] } },
    { status: "watched", rating: 8, features: { genres: [28] } },
  ]);
  const cov = genreCoverage(taste);
  const total = [...cov.values()].reduce((s, x) => s + x, 0);
  assert.ok(Math.abs(total - 1) < 1e-9, `总和应为 1，实际 ${total}`);
  assert.ok((cov.get("28") || 0) > (cov.get("12") || 0), "出现多的类型占比更高");
});

test("pickExploreGenres 优先挑没看过的类型", () => {
  const taste = buildTaste([{ status: "watched", rating: 9, features: { genres: [28] } }]);
  const all = [
    { id: 28, name: "动作" },
    { id: 18, name: "剧情" },
    { id: 10749, name: "爱情" },
  ];
  const picked = pickExploreGenres(taste, all, { count: 2, rng: () => 0.5 });
  assert.equal(picked.length, 2);
  assert.ok(!picked.some((g) => g.id === 28), "不该推已经看过的类型");
});

test("pickExploreGenres 会避开 exclude 里的类型", () => {
  const taste = buildTaste([{ status: "watched", rating: 8, features: { genres: [28] } }]);
  const all = [{ id: 18, name: "剧情" }, { id: 10749, name: "爱情" }, { id: 35, name: "喜剧" }];
  const picked = pickExploreGenres(taste, all, { count: 2, exclude: [18] });
  assert.ok(!picked.some((g) => g.id === 18), "被排除的类型不应出现");
});

test("exploreScore 对陌生类型的分数更高", () => {
  const taste = buildTaste([
    { status: "watched", rating: 9, features: { genres: [28, 12], keywords: [], people: [], director: [] } },
  ]);
  const same = exploreScore({ genreIds: [28], vote: 7.5, votes: 500 }, taste);
  const fresh = exploreScore({ genreIds: [10749], vote: 7.5, votes: 500 }, taste);
  assert.ok(fresh.novelty > same.novelty, "陌生类型的新鲜度更高");
  assert.ok(fresh.score > same.score, "同质量下陌生类型的探索分更高");
});

console.log(`\n${passed} 通过, ${failed} 失败`);
if (failed) process.exitCode = 1;
