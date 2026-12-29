import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { normalizeDetails, Tmdb } from "../js/tmdb.js";
import { DetailCache } from "../js/detail-cache.js";
import { Store, featuresOf, legacyFeatures, mergeFeatures } from "../js/store.js";
import { FeedEngine } from "../js/feed.js";

// 设计评审三个 TMDB 快照，不依赖外网或个人片库。
const fixtures = JSON.parse(readFileSync(new URL("./fixtures/keywords.json", import.meta.url)));
const item = (id, type = "movie") => ({ type, id, key: type + ":" + id, genreIds: [53], year: 2012, title: "测试" });
const raw = (id, kw = fixtures[2].keywords) => ({
  id, title: "测试", overview: "完整简介", genres: [{ id: 53 }], keywords: { keywords: kw },
  credits: { cast: [{ id: 12, name: "演员" }], crew: [{ id: 13, name: "主创", job: "Director" }] },
});
const detail = ({ id, type }) => normalizeDetails(raw(id), type);
test("首屏分类请求去重，主候选不等分类返回，失败后可重试",async()=>{
  const tmdb=new Tmdb("test");
  let calls=0,release,started=false;
  const wait=new Promise(resolve=>{release=resolve;});
  tmdb.get=async()=>{calls++;await wait;return {genres:[]};};
  const first=tmdb.genres();
  const engine=new FeedEngine({tmdb,store:new Store()});
  engine.collect=async()=>{started=true;return [item(2832)];};
  const filling=engine.fill(8,{quick:true});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(started,true);
  assert.equal(calls,2);
  release();
  await first;
  assert.equal((await filling)[0].item.key,"movie:2832");
  tmdb.get=async()=>{throw Error("offline");};
  await assert.rejects(tmdb.genres(),/offline/);
  tmdb.get=async()=>({genres:[{id:53,name:"惊悚"}]});
  assert.equal((await tmdb.genres()).movie[0].id,53);
});
function setup(fetchBatch, extra = {}) {
  const tmdb = { genres: async () => ({ movie: [], tv: [] }), detailsBatch: fetchBatch, ...extra };
  const store = new Store();
  store.load("test");
  const engine = new FeedEngine({ tmdb, store });
  engine.collect = async () => [item(2832)];
  return { engine, store, tmdb };
}
function deferred() {
  let resolve;
  const promise = new Promise(r => { resolve = r; });
  return { promise, resolve };
}

test("同步期间并行取候选，核实前不评分，核实后仍拦截拒绝项",async()=>{
  const {engine}=setup(async()=>[]);
  const gate=deferred(), started=deferred();
  let selected=false;
  engine.collect=async()=>{started.resolve();return [item(1),item(2),item(3)];};
  engine.policy={book:{ready:false,filters:[]},select:async rows=>{
    selected=true;
    assert.ok(engine.policy.book.ready);
    assert.deepEqual(rows.map(i=>i.id),[1,2]);
    return rows.filter(i=>i.id!==1);
  }};
  const result=engine.fill(1,{quick:true,verified:gate.promise});
  await started.promise;
  assert.equal(selected,false);
  engine.store.markWatched(item(3));
  engine.policy.book.ready=true;
  gate.resolve();
  assert.deepEqual((await result).map(c=>c.item.id),[2]);
  engine.policy.book.ready=false;
  engine.reset();
  assert.deepEqual(await engine.fill(1,{quick:true,verified:Promise.resolve()}),[]);
});

test("预取下一批不下载整批详情，实际曝光才请求",async()=>{
  const calls=[];
  const {engine}=setup(async rows=>{calls.push(rows.length);return rows.map(detail);});
  const [first]=await engine.fill(1,{quick:true,deferDetails:true});
  assert.deepEqual(calls,[]);
  await engine.expose(first);
  assert.deepEqual(calls,[1]);
});

test("三片全量 12/13/25 个关键词原序往返，旧版投影仅用于对照", () => {
  const store = new Store();
  for (const { id, keywords } of fixtures) {
    const d = normalizeDetails(raw(id, keywords), "movie");
    const f = featuresOf(d);
    store.toggle({ ...d, features: f }, "watched");
    assert.equal(legacyFeatures(f).keywords.length, 10);
    assert.deepEqual(legacyFeatures(f).keywordNames, keywords.slice(0, 10).map(k => k.name));
  }
  const restored = new Store();
  restored.importState(store.exportState());
  assert.deepEqual(restored.all().map(e => e.features.keywords.length).sort((a,b) => a-b), [12,13,25]);
  for (const { id, keywords } of fixtures) {
    const f = restored.get("movie:" + id).features;
    assert.deepEqual(f.keywords.map((id, i) => ({ id, name: f.keywordNames[i] })), keywords);
  }
});

test("剧集 results、原始大小写、空名称占位和部分失败", () => {
  const tv = normalizeDetails({ id: 4, keywords: { results: [{ id: 5 }, { id: 6, name: "Déjà Vu" }] } }, "tv");
  assert.deepEqual(featuresOf(tv).keywordNames, [null, "Déjà Vu"]);
  assert.equal(tv.keywordState, "partial");
  assert.equal(featuresOf(item(2)).keywordState, "list");
  assert.equal(normalizeDetails({ id: 1, keywords: { success: false } }, "movie").keywordState, "missing");
});

test("只有明确返回的新空集可以替代旧词，列表、残缺或过期数据不降级", () => {
  const full = { ...featuresOf(detail(item(1))), keywordsAt: 100, custom: 2 };
  const empty = featuresOf(normalizeDetails(raw(1, []), "movie"));
  const absent = featuresOf(normalizeDetails({ id: 1 }, "movie"));
  for (const weak of [featuresOf(item(1)), absent, { ...empty, keywordsAt: 99 }, { keywords: [8] }]) {
    const f = mergeFeatures(full, weak);
    assert.deepEqual(f.keywords, full.keywords);
    assert.equal(f.custom, 2);
    assert.deepEqual(f.people, [12]);
  }
  assert.deepEqual(mergeFeatures(full, { ...empty, keywordsAt: 101 }).keywords, []);
});

test("快速模式不等详情，预取、提前想看和打开详情共用一次批量请求", { timeout: 1500 }, async () => {
  const gate = deferred();
  let calls = 0, notified = 0;
  const { engine, store } = setup(async list => {
    calls++;
    await gate.promise;
    return list.map(detail);
  });
  store.on(() => notified++);
  const [card] = await engine.fill(8, { quick: true });
  assert.equal(card.details, null);
  const saved = store.toggle(card.item, "wish");
  const pending = engine.completeEntry(saved);
  const opened = engine.detailsOf("movie", 2832);
  const original = { ...saved };
  gate.resolve();
  await pending;
  assert.equal((await opened).keywords.length, 25);
  assert.equal(card.features.keywords.length, 25);
  assert.equal(card.item.features, card.features);
  assert.equal(card.item.overview, "完整简介");
  assert.deepEqual(card.features.director, [13]);
  assert.deepEqual(saved.features.peopleNames, ["演员"]);
  assert.equal(saved.features.keywords.length, 25);
  assert.deepEqual({ ...saved, features: original.features }, original);
  assert.equal(notified, 1);
  assert.equal(calls, 1);
});

test("探索位、主路和只有探索位的批次均能补全，空简介也保留详情", async () => {
  const calls = [];
  const { engine } = setup(async list => {
    calls.push(list.length);
    return list.map(x => ({ ...detail(x), overview: "" }));
  });
  engine.buildExploreCards = async () => [{ item: item(88), features: featuresOf(item(88)) }];
  const cards = await engine.fill(8, { quick: true });
  await engine.hydrateCards(cards.filter(c => !c.explore));
  assert.deepEqual(calls, [1]);
  await engine.expose(cards.find(c => c.explore));
  assert.deepEqual(cards.map(c => c.features.keywords.length), [25,25]);
  engine.collect = async () => [];
  const only = await engine.fill(8, { quick: true });
  await engine.expose(only[0]);
  assert.equal(only[0].details.id, 88);
  assert.deepEqual(calls, [1,1]);
});

test("同批、跨批、单片并发去重，顺序、电影/剧集和单项失败隔离", async () => {
  const calls = [];
  const { engine } = setup(async list => {
    calls.push(list.map(x => x.type + x.id));
    return list.map(x => x.id === 2 ? null : detail(x));
  });
  const a = item(1), b = item(1,"tv");
  const [first, second, one] = await Promise.all([
    engine.details.load([a,a,b,item(2)]), engine.details.load([b,item(3)]), engine.detailsOf("movie", 1),
  ]);
  assert.deepEqual(first.map(d => d?.key), ["movie:1","movie:1","tv:1",undefined]);
  assert.equal(second[0], first[2]);
  assert.equal(one, first[0]);
  assert.deepEqual(calls, [["movie1","tv1","movie2"],["movie3"]]);
  assert.equal(engine.details.pending.size, 0);
});

test("失败、错位响应、缺失字段不能污染缓存，后续可重试", async () => {
  let n = 0;
  const { engine } = setup(async () => {
    if (++n === 1) throw new Error("offline");
    if (n === 2) return [detail(item(9))];
    if (n === 3) return [normalizeDetails({ id: 2832 }, "movie")];
    return [detail(item(2832))];
  });
  const load = async () => (await engine.details.load([item(2832)]))[0];
  assert.equal(await load(), null);
  assert.equal(await load(), null);
  assert.equal((await load()).keywordState, "missing");
  assert.equal((await load()).keywords.length, 25);
  await load();
  assert.equal(n, 4);
});

test("缓存跨实例复用、语言隔离、1 小时到期、单批不超过 40", async t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  const db = new Map(), sizes = [];
  const storage = { read: keys => keys.map(k => db.get(k)), write: rows => rows.forEach(r => db.set(r.key,r)) };
  const { tmdb } = setup(async list => { sizes.push(list.length); return list.map(detail); });
  await new DetailCache(tmdb, storage).load(Array.from({length:41}, (_,i) => item(i+1)));
  const cache = new DetailCache(tmdb, storage);
  await cache.load([item(1)]);
  assert.deepEqual(sizes, [40,1]);
  tmdb.lang = "en-US";
  await cache.load([item(1)]);
  t.mock.timers.tick(3600000);
  assert.equal(cache.peek("movie:1"), null);
  await cache.load([item(1)]);
  assert.deepEqual(sizes, [40,1,1,1]);
});

test("磁盘不可用时仍能出片并在内存复用", async () => {
  let n = 0;
  const { tmdb } = setup(async list => { n++; return list.map(detail); });
  const fail = () => { throw new Error("quota"); };
  const cache = new DetailCache(tmdb, { read: fail, write: fail });
  await cache.load([item(2832)]);
  assert.equal((await cache.load([item(2832)]))[0].keywords.length,25);
  assert.equal(n,1);
});

test("晚到回调不复活删除条目，不跨账号，不向未映射 AniList 发请求", async () => {
  for (const mode of ["delete","switch"]) {
    const gate = deferred();
    let n = 0;
    const { engine, store } = setup(async list => { n++; await gate.promise; return list.map(detail); });
    const saved = store.toggle(item(1), "watched");
    const pending = engine.completeEntry(saved);
    if (mode === "delete") store.remove(saved.key);
    else {
      store.load("other");
      store.toggle(item(1), "wish").addedAt = saved.addedAt;
    }
    gate.resolve();
    await pending;
    await engine.completeEntry({ ...item(5,"tv"), key:"anilist:5" });
    assert.equal(n,1);
    if (mode === "delete") {
      assert.equal(store.get(saved.key), null);
      assert.ok(store.state.removed[saved.key]);
    }
    else assert.equal(store.get(saved.key).features, null);
  }
});

test("旧片库与新版双向合并不丢原始关键词，不影响笔记、评分、收藏和进度", () => {
  const store = new Store();
  const entry = store.toggle({ ...item(2832), features: featuresOf(detail(item(2832))) }, "watched");
  const old = { ...entry, updatedAt: entry.updatedAt+10, note:"保留", rating:9,
    favorite:true, progress:{ season:1,episode:2 }, features: { keywords:[1,2] } };
  store.merge({ items:{ [entry.key]: old } });
  store.applyServer({ items:{ [entry.key]: old } });
  const result = store.get(entry.key);
  assert.deepEqual(result.features.keywords, fixtures[2].keywords.map(k=>k.id));
  assert.deepEqual({ ...result, features: old.features }, old);
});

test("批量失败后只有用户打开详情的影片回退到单片请求", async () => {
  let calls = 0;
  const { engine } = setup(async () => [null, null], {
    details: async (type, id) => { calls++; return detail(item(id, type)); },
  });
  const batch = engine.details.load([item(1), item(2)]);
  const [a, b] = await Promise.all([engine.detailsOf("movie", 1), engine.detailsOf("movie", 1)]);
  assert.deepEqual(await batch, [null, null]);
  assert.equal(a, b);
  assert.equal(a.id, 1);
  assert.equal(calls, 1);
});

test("提前标记的补充资料可在刷新后读回，不覆盖其他页面的更新", async t => {
  const data = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable:true, value:{
    getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value),
  } });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  });
  const { engine, store } = setup(async list => list.map(detail));
  const marked = store.toggle(item(2832), "wish");
  const time = marked.updatedAt;
  await engine.completeEntry(marked);
  const other = new Store();
  other.load("test");
  assert.equal(other.get(marked.key).features.keywords.length,25);
  assert.equal(other.get(marked.key).updatedAt,time);
  other.update(marked.key,{ note:"另一页面的笔记" });
  store.persistFeatures(marked);
  other.load("test");
  assert.equal(other.get(marked.key).note,"另一页面的笔记");
  other.remove(marked.key);
  store.persistFeatures(marked);
  other.load("test");
  assert.equal(other.get(marked.key), null);
});

test("真实 TMDB 适配器单片与批量兼容，快速和完整评分共用缓存，基线只读前十", async () => {
  let requests = 0;
  const tmdb = new Tmdb("server", { batchTransport:async reqs => {
    requests += reqs.length;
    assert.equal(reqs[0].path, "/3/movie/2832");
    assert.ok(reqs[0].query.append_to_response.includes("keywords"));
    return [{ ok: true, data: raw(2832) }];
  } });
  tmdb.genres = async () => ({ movie:[],tv:[] });
  const store = new Store();
  const f = featuresOf(detail(item(1)));
  store.toggle({ ...item(1), features:f }, "watched");
  const engine = new FeedEngine({ tmdb, store, baseline:true });
  engine.buildExploreCards = async () => [];
  engine.collect = async () => [item(2832)];
  const cards = await engine.fill(8, { quick:true });
  await engine.hydrateCards(cards);
  const [full] = await engine.fill(8);
  assert.equal(engine.taste.keywords.size,10);
  assert.equal(full.features.keywords.length,25);
  assert.equal(requests,1);
  assert.equal(f.keywords.length,25);
});
