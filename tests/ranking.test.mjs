import test from "node:test";
import assert from "node:assert/strict";
import {buildAudience,scoreFilm,describe,fitIdf,keywordWeight} from "../js/multidimensional.js";
import {experimentEnabled,ExperimentalRanker} from "../js/ranking.js";
import {Preferences,FeedPolicy} from "../js/preferences.js";
import {FeedEngine} from "../js/feed.js";
import {Store,featuresOf} from "../js/store.js";
import {semanticCache} from "../js/semantic-cache.js";
import {movies} from "./semantic-samples.mjs";
const makeBook=()=>Object.assign(new Preferences("test"),{ready:true});
const movie=(id,genreIds=[],keywords=[])=>({key:"movie:"+id,type:"movie",id,genreIds,keywords,keywordState:"complete",creditsComplete:true});
const key=(id,name)=>({id,name});
const family=key(10235,"family relationships");
const ai=key(310,"artificial intelligence (a.i.)");
const seed={...movie(1,[878],[family,ai]),status:"watched",rating:9,watchedAt:Date.now()};
const actor=buildAudience([seed]);
const score=(m,a=actor)=>scoreFilm(m,a);
test("跨类型独立主题证据，单项相似度收缩，缺失不造体验",()=>{
  const two=score(movie(2,[18],[key(970,"parent child relationship"),ai]));
  const one=score(movie(3,[18],[family]));
  assert.ok(two.score>one.score && one.score>score(movie(4,[18])).score);
  assert.ok(one.similarity<.5);
  assert.equal(one.channels.experience,undefined);
  assert.ok(two.reasons.some(r=>r.includes("亲情")));
  assert.deepEqual(score(movie(4)).reasons,[]);
  assert.equal(score(movie(4)).coverage,0);
});
test("去除同义词、同源牺牲、疑似剧透和预警，地点天气及罕见词有上限",()=>{
  const v=describe({...movie(2,[18],[family,key(970),key(1430),key(275311),key(156761)]),overview:"为了孩子他牺牲自己。"}).vec;
  assert.equal([...v.keys()].filter(k=>k.includes("sacrifice")).length,1);
  assert.equal([...v.keys()].filter(k=>k.includes("family")).length,1);
  assert.ok(![...v.keys()].some(k=>k.startsWith("k:") || k.startsWith("warning.")));
  const idf=fitIdf([movie(1,[],[key(2217),key(2217)]),movie(2),movie(3)]);
  assert.ok(idf.get(2217)>1);
  assert.ok(keywordWeight(key(2217,"rain"),idf)<.15);
  assert.equal(keywordWeight(key(999999,"unknown"),idf),0);
  assert.equal(keywordWeight(key(1430,"rain"),idf),0);
  assert.equal(keywordWeight(key(156761),idf),0);
});
test("强弱意图区分、评分优先、单部不形成负向偏好，观望撤回旧信号",()=>{
  const b=makeBook(),doc=semanticCache.get(seed);
  const measure=(v,entries=[])=>{
    b.decide(seed,v,doc);
    return score(movie(2,[878],[family]),buildAudience(entries,{book:b})).similarity;
  };
  assert.ok(measure("want")>measure("interested"));
  assert.equal(measure("undecided"),0);
  assert.equal(measure("dislike"),0);
  assert.equal(buildAudience([],{book:b}).negatives.size,0);
  assert.equal(measure("want",[seed,seed]),measure("interested",[seed]));
  assert.equal(measure("reject",[seed]),0);
  for (let id=1;id<=3;id++) b.decide(movie(id),"dislike",doc);
  const a=buildAudience([],{book:b});
  assert.ok(a.negatives.has("theme.family"));
  assert.ok(!a.negatives.has("genre.scifi"));
});
test("长期、临时、显式中性和负向互斥，用户记录保持不变",()=>{
  const b=makeBook();
  b.set("theme.family","like");
  b.temporary("theme.family","less");
  const before=JSON.stringify(b.exportData());
  const m=movie(2,[],[family]);
  const soft=score(m,buildAudience([seed],{book:b}));
  assert.equal(soft.similarity,0);
  assert.ok(soft.score<score(m,buildAudience([])).score);
  assert.equal(JSON.stringify(b.exportData()),before);
  b.temporary("theme.family",null);
  assert.match(score(m,buildAudience([seed],{book:b})).reasons[0],/偏好/);
  b.set("theme.family","neutral");
  assert.equal(score(m,buildAudience([seed],{book:b})).similarity,0);
});
test("人工确认强于低置信度，预警不进入普通相似度",()=>{
  const m=movie(2),b=makeBook();
  b.set("experience.pace.tight","like");
  const a=buildAudience([],{book:b});
  const reviewed=tagId=>({tagId,workKey:m.key,scope:"default",state:"present",evidenceRef:"test",reviewedAt:"2025-01-01",reason:"synthetic"});
  const p=semanticCache.get(m,{reviews:["experience.pace.tight","warning.gore"].map(reviewed)});
  const high=scoreFilm(m,a,{profile:p});
  const lower=structuredClone(p);
  Object.assign(lower.claims["experience.pace.tight"],{confidence:.4,source:"rule_inference"});
  assert.ok(high.score>scoreFilm(m,a,{profile:lower}).score);
  assert.ok(!high.channels.warning);
  assert.equal(high.hits.length,1);
  assert.deepEqual(score(m,a).hits,[]);
});
test("两个不同片种的主创 ID 不混用，演员、导演理由必须有真实得分",()=>{
  const crew={creators:[{id:7}],cast:[{id:8}]};
  const a=buildAudience([{...seed,...crew}]);
  assert.ok(score({...movie(4),...crew},a).reasons.includes("导演相同"));
  assert.deepEqual(score({...movie(4),type:"tv",key:"tv:4",...crew},a).reasons,["演员重合"]);
});
test("24 部样本缺字段仍可打分，Stage 1 紧凑数据不变",()=>{
  const saved=movies.map(m=>({...movie(m.id),features:featuresOf(m),keywords:undefined,status:"watched",rating:8}));
  const copy=structuredClone(saved);
  const a=buildAudience(saved);
  assert.ok(a.positives.has("theme.family"));
  for (const m of movies) for (const k of ["keywords","overview","cast","creators"]) {
    assert.ok(Number.isFinite(score({...m,[k]:undefined},a).score));
  }
  assert.deepEqual(saved,copy);
});
test("灰度默认关闭，快速出卡不等待详情，预取重排不得绕过排除",async()=>{
  assert.equal(experimentEnabled("test"),false);
  const b=makeBook();
  b.set("theme.family","like");
  b.set("movie:1","reject");
  const engine=new FeedEngine({tmdb:{genres:async()=>({movie:[],tv:[]})},store:new Store()});
  engine.policy=new FeedPolicy(b);
  engine.ranker=new ExperimentalRanker(engine);
  engine.collect=async()=>[movie(1),movie(2),movie(3)];
  let finish,calls=0;
  engine.details.load=items=>new Promise(resolve=>{
    calls++;
    assert.equal(items.length,2);
    finish=()=>resolve(items.map(i=>movie(i.id,[],i.id===3?[family]:[])));
  });
  const cards=await engine.fill(2,{quick:true});
  assert.equal(cards.length,2);
  assert.ok(cards.every(c=>!c.details && c.item.id!==1));
  const order=cards.map(c=>c.item.id);
  finish();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(engine.ranker.pending(cards)[0].item.id,3);
  assert.equal(calls,1);
  assert.deepEqual(cards.map(c=>c.item.id),order);
});

test("冷启动只替换两张发现页的查询参数，保持原请求预算",async()=>{
  const b=makeBook(),requests=[];
  b.set("genre.action","like");
  b.set("theme.family","like");
  const tmdb={genres:async()=>({movie:[],tv:[]}),quick:async()=>({items:[]}),
    discover:async params=>{requests.push(params);return {items:[movie(2,[28])]};}};
  const engine=new FeedEngine({tmdb,store:new Store()});
  engine.ranker=new ExperimentalRanker(engine);
  engine.policy=new FeedPolicy(b);
  engine.details.load=async items=>items.map(()=>null);
  const cards=await engine.fillOnce(4,{quick:true});
  assert.equal(requests.length,2);
  assert.equal(requests[0].keyword,"970");
  assert.deepEqual(requests[1].genreIds,[10759]);
  assert.equal(cards.length,1);
  assert.ok(cards[0].reasons.some(r=>r.includes("动作")));
});

test("灰度完整路径、精排失败和探索都不放回被拒绝的作品",async()=>{
  const b=makeBook(),store=new Store();
  b.set("movie:4","reject");
  b.set("genre.action","excludeKnown");
  store.toggle({...seed,features:featuresOf(seed)},"watched");
  const available=[movie(2,[35]),movie(3,[28]),movie(4,[18])].map(m=>({...m,vote:8,votes:400}));
  const engine=new FeedEngine({tmdb:{genres:async()=>({movie:[{id:35,name:"喜剧"}],tv:[]}),
    discoverBatch:async()=>available},store});
  engine.ranker=new ExperimentalRanker(engine);
  engine.policy=new FeedPolicy(b);
  engine.collect=async()=>available;
  engine.details.load=async items=>items.map(m=>({...m,keywords:[family]}));
  const refined=await engine.fillOnce(3);
  assert.deepEqual(refined.map(c=>c.item.id),[2]);
  assert.ok(refined[0].details);
  engine.reset();
  engine.details.load=async items=>items.map(()=>null);
  assert.deepEqual((await engine.fillOnce(3)).map(c=>c.item.id),[2]);
  engine.reset();
  engine.collect=async()=>[];
  engine.exploredGenres.clear();
  const explore=await engine.fillOnce(3);
  assert.equal(explore.length,1);
  assert.ok(explore.every(c=>c.explore && c.item.id===2));
});
