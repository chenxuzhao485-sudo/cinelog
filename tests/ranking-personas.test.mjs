// 独立的构造样本，测试标签齐备时的排序行为，不作为真实影片评测答案。
import test from "node:test";
import assert from "node:assert/strict";
import {Preferences} from "../js/preferences.js";
import {buildAudience,scoreFilm} from "../js/multidimensional.js";
import {buildProfile} from "../js/semantic-profile.js";
import {chooseCards} from "../js/ranking.js";
import {replay,initial} from "./ranking-eval.mjs";

const film=(id,g)=>({key:"movie:"+id,type:"movie",id,genreIds:[g],vote:7,votes:2000});
function fixture(m,tags) {
  return buildProfile(m,{reviews:tags.map(tagId=>({tagId,workKey:m.key,scope:"default",
    state:"present",evidenceRef:"fixture:"+tagId,reviewedAt:"2026-01-01",reason:"构造数据，不对应真实电影"}))});
}

for (const [name,g,cross,tags] of [
  ["科幻到奇幻 · 宏大世界和牺牲",878,14,["experience.story.world","theme.sacrifice"]],
  ["家庭动画到剧情 · 成长和友情",16,18,["narrative.growth","theme.friendship"]],
  ["悬疑到犯罪 · 反转和信息差",9648,80,["narrative.multiple_twists","narrative.information_gap"]],
  ["爱情到喜剧 · 治愈和亲情",10749,35,["experience.emotion.healing","theme.family"]],
  ["动作到历史 · 紧凑和营救",28,36,["experience.pace.tight","plot.rescue"]],
  ["纪录到剧情 · 教育和社会阶层",99,18,["theme.education","theme.class"]],
]) test(name,()=>{
  const book=new Preferences("synthetic");
  const anchor=film(1,g), other=film(2,cross), same=film(3,g);
  book.decide(anchor,"want",fixture(anchor,tags));
  for (const tag of tags) book.set(tag,"like");
  const a=buildAudience([],{book});
  const hit=scoreFilm(other,a,{profile:fixture(other,tags)});
  const partial=scoreFilm(other,a,{profile:fixture(other,tags.slice(0,1))});
  assert.ok(hit.score>partial.score);
  assert.ok(hit.score>scoreFilm(same,a).score);
  assert.equal(hit.hits.length,2);
  assert.equal(hit.reasons.length,2);
});
test("多样化按类型、主题、导演与演员控制重复，同一作品只出现一次",()=>{
  const card=(id,score,same)=>({item:film(id,28),score,themes:[same?"theme.ai":"theme.love"],
    features:{genres:[28],director:[same?1:2],people:[same?10:20]}});
  const list=chooseCards([card(1,.8,true),card(1,.8,true),card(2,.79,true),card(3,.77,false)],5);
  assert.deepEqual(list.map(c=>c.item.id),[1,3,2]);
});
test("离线评测固定种子、24 部片，开发集与留出集无重复查询",()=>{
  const dev=replay("preferences",initial);
  assert.deepEqual(replay("preferences",initial),dev);
  assert.equal(dev.results.length,4);
  const held=replay("preferences",initial,"holdout");
  assert.equal(new Set([...dev.results,...held.results].map(q=>q.seed)).size,8);
  assert.ok(dev.results.every(q=>q.example.length===5 && !q.example.includes(q.seed)));
  assert.equal(dev.summary[10].fill,1);
});
