import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildProfile } from "../js/semantic-profile.js";
import { movies } from "./semantic-samples.mjs";

const sample = (keywords=[], overview="") => ({
  key:"movie:1", id:1, type:"movie", keywords, overview,
});
const review = (tagId, state="present") => ({
  workKey:"movie:1", tagId, state, scope:"default", reviewedAt:"2026-12-01",
  evidenceRef:"fixture:full-cut-review", reason:"测试审核记录",
});

test("24 部真实快照逐片核对类型、标签字段、六维分离和原始输入", () => {
  assert.equal(new Set(movies.map(d=>d.key)).size,24);
  const before = structuredClone(movies);
  for (const d of movies) {
    const p=buildProfile(d);
    const all=[...Object.values(p.claims),...Object.values(p.warnings)];
    assert.equal(all.length,122); // 自定义模板不作为影片事实
    assert.deepEqual(new Set(all.map(c=>c.dimension)),new Set(["genre","theme","narrative","plot","experience","warning"]));
    assert.ok(Object.values(p.warnings).every(c=>c.dimension==="warning" && c.state==="unknown"));
    assert.ok(Object.values(p.claims).every(c=>c.dimension!=="warning"));
    for (const c of all) {
      assert.ok(c.tagId.startsWith(c.dimension+"."));
      assert.ok("source" in c && c.verificationStatus);
      if (c.state==="present") assert.ok(c.evidenceRefs.length && c.confidence>0 && c.source!=="manual_verified");
      else assert.equal(c.confidence,null);
    }
    assert.equal(all.filter(c=>c.source==="tmdb_genre").length,d.genreIds.length);
    assert.equal(p.metadata.runtimeMinutes,d.runtime);
  }
  assert.deepEqual(movies,before);
});

test("三部回归片原词无丢失，密室、凶手之谜和人格相关词只作线索", () => {
  const original=JSON.parse(readFileSync(new URL("./fixtures/keywords.json",import.meta.url)));
  for (const row of original) assert.deepEqual(movies.find(d=>d.id===row.id).keywords,row.keywords);
  const [body,guest,identity]=movies.slice(0,3).map(d=>buildProfile(d));
  assert.equal(body.claims["plot.disappearance"].state,"present");
  assert.equal(guest.claims["plot.alibi"].state,"present");
  assert.equal(guest.claims["narrative.locked_room"].state,"unknown");
  assert.equal(identity.claims["plot.murder_mystery"].state,"present");
  assert.equal(identity.warnings["warning.split_personality"].verificationStatus,"pending");
  assert.equal(identity.claims["narrative.whodunit"].state,"unknown");
  for (const p of [body,guest,identity]) assert.equal(p.claims["narrative.multiple_twists"].state,"unknown");
});

test("同义 ID 合并、歧义保留，行为不自动升级为主题", () => {
  const d=sample([{id:10084,name:"rescue"},{id:11107,name:"rescue mission"},{id:1430,name:"self sacrifice"},
    {id:900000,name:"Unknown Original"},{id:9758,name:"déception"}]);
  const p=buildProfile(d);
  assert.equal(p.claims["plot.rescue"].evidenceRefs.length,2);
  assert.equal(p.claims["plot.rescue"].confidence,0.85);
  assert.equal(p.claims["plot.sacrifice"].state,"present");
  assert.equal(p.claims["theme.sacrifice"].state,"unknown");
  assert.deepEqual(p.unmappedKeywords.map(k=>k.name),["Unknown Original","déception"]);
});

test("复杂标签必须有独立佐证，简介中的否定、疑问、假设不参与", () => {
  const kw=[{id:236429,name:"locked room mystery"}];
  for (const text of ["","如果从内反锁的房里发生了谋杀","这并非从内反锁的房里发生的谋杀","从内反锁的房间发生了谋杀？"]) {
    assert.equal(buildProfile(sample(kw,text)).claims["narrative.locked_room"].state,"unknown");
  }
  const c=buildProfile(sample(kw,"从内反锁的房里发生了谋杀。")).claims["narrative.locked_room"];
  assert.equal(c.source,"rule_inference");
  assert.equal(c.state,"present");
  assert.equal(c.verificationStatus,"inferred");
  const e=buildProfile(sample([{id:320420,name:"hilarious"}],"这场演出令人捧腹。"));
  assert.equal(e.claims["experience.story.humor"].state,"present");
});

test("预警只接收独立、同片同版本且有依据的人工审核，冲突回到未知", () => {
  const key="warning.nudity";
  const d={...sample([],"简介写有裸露和性场景。"),reviews:[review(key)]};
  const get=reviews=>buildProfile(d,{reviews}).warnings[key];
  for (const reviews of [[],[{...review(key),reason:""}],[{...review(key),workKey:"movie:2"}],[{...review(key),scope:"season:1"}]]) {
    assert.equal(get(reviews).state,"unknown");
  }
  for (const state of ["present","absent","not_applicable"]) {
    assert.equal(get([review(key,state)]).state,state);
    assert.equal(get([review(key,state)]).source,"manual_verified");
  }
  assert.equal(get([review(key),review(key,"absent")]).state,"unknown");
  const p=buildProfile(d,{reviews:[review("experience.pace.rapid"),review("experience.pace.slow")]});
  assert.equal(p.claims["experience.pace.rapid"].verificationStatus,"conflict");
});

test("片长、演员数量和缺失字段不会推出节奏、群像或否定事实", () => {
  const p=buildProfile({...sample(), runtime:210, cast:movies[3].cast});
  assert.ok(Object.values(p.claims).every(c=>c.state==="unknown"));
  assert.throws(()=>buildProfile({...sample(),key:"anilist:1"}));
});
