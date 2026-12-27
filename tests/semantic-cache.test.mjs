import test from "node:test";
import assert from "node:assert/strict";
import { SemanticCache, semanticCache } from "../js/semantic-cache.js";
import { DetailCache } from "../js/detail-cache.js";
import { movies } from "./semantic-samples.mjs";

test("逐片增量重算，时间、用户字段和关键词重排不影响命中", () => {
  const cache=new SemanticCache();
  const first=movies.map(d=>cache.get(d));
  const change={ ...movies[0], keywordsAt:999, note:"不应被处理", rating:9, keywords:[...movies[0].keywords].reverse() };
  assert.equal(cache.get(change),first[0]);
  assert.ok(!JSON.stringify(first[0]).includes(change.note));
  assert.throws(()=>{first[0].claims["plot.murder"].state="absent";});
  const second=movies.map((d,i)=>cache.get(i ? d : {...d,overview:d.overview+"。新增"}));
  assert.equal(first.filter((p,i)=>p!==second[i]).length,1);
  assert.notEqual(cache.get({...movies[0], keywords:[]}), second[0]);
  assert.equal(cache.rows.size,24);
});

test("词典升级按需失效，区分片源、语言与审核版本，LRU 限额", () => {
  const cache=new SemanticCache({limit:3,version:"a"});
  const [a,b]=movies;
  const first=cache.get(a), other=cache.get(b);
  cache.taxonomyVersion="b";
  const upgraded=cache.get(a);
  assert.notEqual(upgraded,first);
  assert.equal(upgraded.taxonomyVersion,"b");
  assert.ok([...cache.rows.values()].some(r=>r.profile===other));
  assert.equal(cache.get(a),upgraded);
  assert.notEqual(cache.get(a,{locale:"en-US"}),upgraded);
  assert.notEqual(cache.get(a,{scope:"director-cut"}),upgraded);
  assert.equal(cache.rows.size,3);
  assert.notEqual(cache.get(a,{reviewVersion:"2"}),upgraded);
  assert.equal(cache.get(b).taxonomyVersion,"b");
});

test("浏览器路径先返回原始详情，后台按需生成画像，不增加请求，不混入用户数据", async t => {
  const prevWindow=globalThis.window, prevIdle=globalThis.requestIdleCallback;
  t.after(()=>{
    if (prevWindow===undefined) delete globalThis.window;
    else globalThis.window=prevWindow;
    if (prevIdle===undefined) delete globalThis.requestIdleCallback;
    else globalThis.requestIdleCallback=prevIdle;
    semanticCache.rows.clear();
  });
  const idle=[];
  globalThis.window={};
  globalThis.requestIdleCallback=fn=>idle.push(fn);
  const [d]=movies;
  let calls=0;
  const cache=new DetailCache({detailsBatch:async list=>{calls+=list.length;return [d];}});
  const [hit]=await cache.load([d,d]);
  await cache.load([d]);
  assert.equal(semanticCache.rows.size,0);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(idle.length,1);
  idle.shift()({timeRemaining:()=>10});
  assert.equal(semanticCache.rows.size,1);
  assert.equal(semanticCache.get(hit),[...semanticCache.rows.values()][0].profile);
  assert.equal(calls,1);
  assert.equal(hit.claims,undefined);
  assert.equal(hit.keywords.length,12);
});
